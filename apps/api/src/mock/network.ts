import type { AndamanNotification, CarrierCode, KestrelTrackResponse } from "@tracksmith/core";
import { signAndaman } from "@tracksmith/core/signing";
import type { ISql } from "../db/index.ts";
import { andamanEvent, kestrelCheckpoint, meridianLine, type RenderedStep } from "./render.ts";
import { isScenario, placeFor, SCENARIOS, type ScenarioName } from "./scenarios.ts";

/**
 * MOCK CARRIERS. An in-process stand-in for three carrier APIs. Polling
 * carriers are exposed as fetch-compatible handlers, so adapters talk to them
 * exactly as they would talk to a real HTTP endpoint; the push carrier
 * POSTs signed notifications to our own webhook endpoint over real HTTP.
 *
 * Parcels and their scenario live in the `mock_parcels` table.
 */
export interface MockParcel {
  carrier: CarrierCode;
  trackingNumber: string;
  scenario: ScenarioName;
  originCity: string;
  destCountry: string;
  startedAt: Date;
}

/** Deterministic minute jitter so scans do not land on round hours. */
function jitterMinutes(seed: string, i: number): number {
  let h = 2166136261;
  for (const c of `${seed}:${i}`) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return ((h >>> 0) % 50) + 3;
}

export function stepsFor(parcel: MockParcel): RenderedStep[] {
  return SCENARIOS[parcel.scenario].map((step, i) => {
    const place = placeFor(
      step.place,
      { city: parcel.originCity, country: "TH" },
      parcel.destCountry,
    );
    const ms = (step.hours * 60 + jitterMinutes(parcel.trackingNumber, i)) * 60_000;
    return {
      kind: step.kind,
      key: `${parcel.trackingNumber.toLowerCase()}_${i}`,
      at: new Date(parcel.startedAt.getTime() + ms),
      city: place.city,
      country: place.country,
    };
  });
}

export function revealed(parcel: MockParcel, now: Date): RenderedStep[] {
  return stepsFor(parcel).filter((s) => s.at.getTime() <= now.getTime());
}

export interface MockNetworkOptions {
  sql: ISql;
  now?: () => Date;
  failureRate?: number;
  random?: () => number;
}

interface ParcelRow {
  carrier: CarrierCode;
  tracking_number: string;
  scenario: string;
  origin_city: string;
  dest_country: string;
  started_at: Date;
  pushed_keys: string[];
}

function toParcel(r: ParcelRow): MockParcel {
  if (!isScenario(r.scenario)) throw new Error(`unknown scenario ${r.scenario}`);
  return {
    carrier: r.carrier,
    trackingNumber: r.tracking_number,
    scenario: r.scenario,
    originCity: r.origin_city,
    destCountry: r.dest_country,
    startedAt: r.started_at,
  };
}

export class MockCarrierNetwork {
  private readonly sql: ISql;
  private readonly now: () => Date;
  private readonly failureRate: number;
  private readonly random: () => number;

  constructor(opts: MockNetworkOptions) {
    this.sql = opts.sql;
    this.now = opts.now ?? (() => new Date());
    this.failureRate = opts.failureRate ?? 0;
    this.random = opts.random ?? Math.random;
  }

  static async register(sql: ISql, p: MockParcel): Promise<void> {
    await sql`
      insert into mock_parcels (carrier, tracking_number, scenario, origin_city, dest_country, started_at)
      values (${p.carrier}, ${p.trackingNumber}, ${p.scenario}, ${p.originCity}, ${p.destCountry},
              ${p.startedAt.toISOString()}::timestamptz)
      on conflict (carrier, tracking_number) do nothing`;
  }

  private async parcels(carrier: CarrierCode, ids: string[]): Promise<Map<string, ParcelRow>> {
    const rows = await this.sql<ParcelRow[]>`
      select * from mock_parcels where carrier = ${carrier} and tracking_number = any(${ids}::text[])`;
    return new Map(rows.map((r) => [r.tracking_number, r]));
  }

  /** Simulated rate limiting and outages. */
  private injectedFailure(): Response | null {
    if (this.random() >= this.failureRate) return null;
    return this.random() < 0.5
      ? new Response("rate limited", { status: 429, headers: { "retry-after": "2" } })
      : new Response("upstream unavailable", { status: 503 });
  }

  /** Kestrel Freight: GET /v2/track?ids=A,B,C (max 20). */
  kestrel = async (input: Request | string | URL): Promise<Response> => {
    const req = input instanceof Request ? input : new Request(input.toString());
    const failure = this.injectedFailure();
    if (failure) return failure;
    const url = new URL(req.url);
    if (url.pathname !== "/v2/track") return new Response("not found", { status: 404 });
    const ids = (url.searchParams.get("ids") ?? "").split(",").filter(Boolean);
    if (ids.length > 20) return Response.json({ error: "too many ids" }, { status: 400 });
    const found = await this.parcels("kestrel", ids);
    const body: KestrelTrackResponse = { data: [], errors: [] };
    for (const id of ids) {
      const row = found.get(id);
      if (!row) {
        body.errors.push({ tracking_id: id, code: "NOT_FOUND", message: "No such shipment" });
        continue;
      }
      body.data.push({
        tracking_id: id,
        checkpoints: revealed(toParcel(row), this.now()).map(kestrelCheckpoint),
      });
    }
    return Response.json(body);
  };

  /** Meridian Post: GET /trace/{item} -> text/plain, newest first. */
  meridian = async (input: Request | string | URL): Promise<Response> => {
    const req = input instanceof Request ? input : new Request(input.toString());
    const failure = this.injectedFailure();
    if (failure) return failure;
    const m = /^\/trace\/([A-Z0-9]+)$/.exec(new URL(req.url).pathname);
    if (!m?.[1]) return new Response("bad request", { status: 400 });
    const row = (await this.parcels("meridian", [m[1]])).get(m[1]);
    if (!row) return new Response("# MERIDIAN TRACE v1\n# NOT FOUND\n", { status: 404 });
    const lines = revealed(toParcel(row), this.now()).map(meridianLine).reverse();
    const text = ["# MERIDIAN TRACE v1", `# ITEM ${row.tracking_number}`, ...lines].join("\n");
    return new Response(`${text}\n`, { headers: { "content-type": "text/plain" } });
  };

  /**
   * Andaman Parcel: push newly revealed events for every parcel. Like the
   * real thing it batches, shuffles, and re-sends the previous event, so
   * the receiver has to cope with duplicates and out-of-order delivery.
   */
  async pushAndaman(webhookUrl: string, secret: string, fetchImpl: typeof fetch = fetch) {
    const now = this.now();
    const rows = await this.sql<ParcelRow[]>`select * from mock_parcels where carrier = 'andaman'`;
    let pushed = 0;
    for (const row of rows) {
      const steps = revealed(toParcel(row), now);
      const fresh = steps.filter((s) => !row.pushed_keys.includes(s.key));
      if (fresh.length === 0) continue;
      const resend = steps.filter((s) => row.pushed_keys.includes(s.key)).slice(-1);
      const events = [...fresh, ...resend]
        .map((s) => ({ s, r: this.random() }))
        .sort((a, b) => a.r - b.r)
        .map(({ s }) => andamanEvent(s));
      const payload: AndamanNotification = {
        notification_id: `ntf_${row.tracking_number.toLowerCase()}_${now.getTime()}`,
        sent_at: now.toISOString(),
        parcels: [{ awb: row.tracking_number, events }],
      };
      const body = JSON.stringify(payload);
      const res = await fetchImpl(webhookUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-andaman-signature": signAndaman(secret, body),
        },
        body,
      }).catch(() => null);
      if (res?.ok) {
        await this.sql`
          update mock_parcels set pushed_keys = pushed_keys || ${fresh.map((s) => s.key)}::text[]
          where carrier = 'andaman' and tracking_number = ${row.tracking_number}`;
        pushed++;
      }
    }
    return pushed;
  }
}
