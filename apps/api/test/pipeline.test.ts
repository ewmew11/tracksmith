import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { SIGNATURE_HEADER, verifySignature } from "@tracksmith/core/signing";
import { KestrelAdapter } from "../src/carriers/kestrel.ts";
import { MeridianAdapter } from "../src/carriers/meridian.ts";
import type { Sql } from "../src/db/index.ts";
import { MockCarrierNetwork } from "../src/mock/network.ts";
import type { StatusChangedPayload } from "../src/services/deliveries.ts";
import { deliverDue } from "../src/workers/delivery.ts";
import { Poller } from "../src/workers/poller.ts";
import {
  Clock,
  createMerchant,
  freshDb,
  HOUR,
  registerShipment,
  subscribe,
  testApp,
  truncateAll,
} from "./helpers.ts";

const SECRET = "whsec_pipeline";

/**
 * A merchant's receiver: fails the first `failFirst` requests for each event
 * id with 500, then verifies the signature against the (fake) clock.
 */
function startReceiver(clock: Clock, failFirst: number) {
  const seen = new Map<string, number>();
  const accepted: StatusChangedPayload[] = [];
  const rejectedSignatures: string[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const body = await req.text();
      const check = verifySignature(SECRET, req.headers.get(SIGNATURE_HEADER), body, {
        nowSec: Math.floor(clock.t / 1000),
      });
      if (!check.ok) {
        rejectedSignatures.push(check.reason);
        return new Response("bad signature", { status: 400 });
      }
      const payload = JSON.parse(body) as StatusChangedPayload;
      const n = (seen.get(payload.id) ?? 0) + 1;
      seen.set(payload.id, n);
      if (n <= failFirst) return new Response("receiver down", { status: 500 });
      accepted.push(payload);
      return new Response("ok");
    },
  });
  return { server, accepted, rejectedSignatures, url: `http://localhost:${server.port}/hooks` };
}

let sql: Sql;
beforeAll(async () => {
  sql = await freshDb();
});
afterAll(async () => {
  await sql.end();
});
beforeEach(async () => {
  await truncateAll(sql);
});

describe("poll -> normalize -> store -> outbound webhook", () => {
  test("Kestrel shipment progresses and webhooks survive a failing receiver", async () => {
    const clock = new Clock(Date.parse("2026-03-10T00:00:00Z"));
    const receiver = startReceiver(clock, 2);
    try {
      const merchant = await createMerchant(sql);
      await subscribe(sql, merchant.id, receiver.url, SECRET);
      const app = testApp(sql, clock);
      const network = new MockCarrierNetwork({ sql, now: clock.now });
      const shipmentId = await registerShipment(app, merchant.apiKey, {
        carrier: "kestrel",
        trackingNumber: "KF5500000001",
        destination: "US",
        reference: "ORDER-1001",
      });
      await MockCarrierNetwork.register(sql, {
        carrier: "kestrel",
        trackingNumber: "KF5500000001",
        scenario: "standard",
        originCity: "Bangkok",
        destCountry: "US",
        startedAt: new Date(clock.t - 45 * HOUR),
      });
      const poller = new Poller({
        sql,
        adapters: [new KestrelAdapter(network.kestrel)],
        now: clock.now,
      });

      // 1. First poll: info, pickup, departure and arrival are visible.
      const first = await poller.tick();
      expect(first).toMatchObject({ requests: 1, shipments: 1, eventsAdded: 4, failures: 0 });
      let [s] =
        await sql`select status, version, next_poll_at from shipments where id = ${shipmentId}`;
      expect(s?.status).toBe("in_transit");
      expect(s?.version).toBe(1);
      expect(s?.next_poll_at.getTime()).toBe(clock.t + 2 * HOUR);

      // Polling again before it is due does nothing.
      expect((await poller.tick()).requests).toBe(0);

      // 2. Two days later the parcel has been delivered.
      clock.advance(55 * HOUR);
      const second = await poller.tick();
      expect(second.eventsAdded).toBe(3);
      [s] =
        await sql`select status, version, next_poll_at, delivered_at from shipments where id = ${shipmentId}`;
      expect(s?.status).toBe("delivered");
      expect(s?.version).toBe(2);
      expect(s?.next_poll_at).toBeNull();
      expect(s?.delivered_at).not.toBeNull();

      // 3. Deliveries: two events queued, receiver fails twice per event.
      const attempt1 = await deliverDue({
        sql,
        now: clock.now,
        backoff: { baseMs: 30_000, maxMs: HOUR, jitter: "none" },
      });
      expect(attempt1).toEqual({ claimed: 2, succeeded: 0, retrying: 2, dead: 0 });
      // Not due yet: nothing is claimed.
      expect((await deliverDue({ sql, now: clock.now })).claimed).toBe(0);

      clock.advance(30_000);
      const attempt2 = await deliverDue({
        sql,
        now: clock.now,
        backoff: { baseMs: 30_000, maxMs: HOUR, jitter: "none" },
      });
      expect(attempt2.retrying).toBe(2);

      clock.advance(59_000);
      expect((await deliverDue({ sql, now: clock.now })).claimed).toBe(0); // backoff doubled to 60 s
      clock.advance(1_000);
      const attempt3 = await deliverDue({ sql, now: clock.now });
      expect(attempt3).toEqual({ claimed: 2, succeeded: 2, retrying: 0, dead: 0 });

      expect(receiver.rejectedSignatures).toEqual([]);
      const statuses = receiver.accepted
        .map((p) => [
          p.data.shipment.version,
          p.data.shipment.status,
          p.data.shipment.previous_status,
        ])
        .sort();
      expect(statuses).toEqual([
        [1, "in_transit", null],
        [2, "delivered", "in_transit"],
      ]);
      expect(receiver.accepted[0]?.data.shipment.reference).toBe("ORDER-1001");

      const log = await sql`
        select d.status, d.attempts, array_agg(a.status_code order by a.attempt_no) as codes
        from webhook_deliveries d join webhook_attempts a on a.delivery_id = d.id
        group by d.id order by d.id`;
      expect(log.map((r) => [r.status, r.attempts, r.codes])).toEqual([
        ["succeeded", 3, [500, 500, 200]],
        ["succeeded", 3, [500, 500, 200]],
      ]);
    } finally {
      receiver.server.stop(true);
    }
  });

  test("Meridian text traces poll one item per request and dedupe across polls", async () => {
    const clock = new Clock(Date.parse("2026-03-20T00:00:00Z"));
    const merchant = await createMerchant(sql);
    const app = testApp(sql, clock);
    const network = new MockCarrierNetwork({ sql, now: clock.now });
    for (const [tn, scenario] of [
      ["MP100000001TH", "customs_stuck"],
      ["MP100000002TH", "damaged"],
    ] as const) {
      await registerShipment(app, merchant.apiKey, {
        carrier: "meridian",
        trackingNumber: tn,
        destination: "AU",
      });
      await MockCarrierNetwork.register(sql, {
        carrier: "meridian",
        trackingNumber: tn,
        scenario,
        originCity: "Chiang Mai",
        destCountry: "AU",
        startedAt: new Date(clock.t - 30 * HOUR),
      });
    }
    const poller = new Poller({
      sql,
      adapters: [new MeridianAdapter(network.meridian)],
      now: clock.now,
    });
    expect(await poller.tick()).toMatchObject({ requests: 2, eventsAdded: 6 });

    clock.advance(48 * HOUR);
    const later = await poller.tick();
    expect(later.eventsAdded).toBe(4); // 2 new each; the 3 old lines per item are deduped
    const rows = await sql`select tracking_number, status from shipments order by tracking_number`;
    expect(rows.map((r) => r.status)).toEqual(["customs_hold", "exception"]);
    const [count] = await sql`select count(*)::int as n from tracking_events`;
    expect(count?.n).toBe(10);
  });
});
