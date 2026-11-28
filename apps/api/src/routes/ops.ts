import { isStatus } from "@tracksmith/core";
import { Hono } from "hono";
import type { Sql } from "../db/index.ts";
import { ReplayError, replayDelivery } from "../services/deliveries.ts";
import { carrierName, iso, statusLabel } from "./serialize.ts";

const STALE_DAYS = 4;

function page(c: { req: { query(k: string): string | undefined } }) {
  const limit = Math.min(Math.max(Number(c.req.query("limit") ?? 50) || 50, 1), 200);
  const offset = Math.max(Number(c.req.query("offset") ?? 0) || 0, 0);
  return { limit, offset };
}

// biome-ignore lint/suspicious/noExplicitAny: rows from ad-hoc queries
function shipmentView(s: any) {
  return {
    id: s.id,
    carrier: s.carrier,
    carrierName: carrierName(s.carrier),
    trackingNumber: s.tracking_number,
    reference: s.reference,
    merchant: s.merchant_name,
    origin: s.origin_country,
    destination: s.dest_country,
    status: s.status,
    statusLabel: statusLabel(s.status),
    lastEventAt: iso(s.last_event_at),
    eta: { earliest: s.eta_earliest, latest: s.eta_latest, confidence: s.eta_confidence },
    nextPollAt: iso(s.next_poll_at),
    pollFailures: s.poll_failures,
    lastPollError: s.last_poll_error,
    updatedAt: iso(s.updated_at),
  };
}

/** Ops dashboard API. See README "Auth" for why this is token-gated only. */
export function opsRoutes(sql: Sql, opts: { now: () => Date }) {
  const app = new Hono();
  const cols = sql`
    s.id, s.carrier, s.tracking_number, s.reference, s.origin_country, s.dest_country, s.status,
    s.last_event_at, s.eta_earliest::text, s.eta_latest::text, s.eta_confidence, s.next_poll_at,
    s.poll_failures, s.last_poll_error, s.updated_at, m.name as merchant_name`;

  app.get("/summary", async (c) => {
    const byStatus = await sql<{ status: string | null; n: number }[]>`
      select status, count(*)::int as n from shipments group by status`;
    const deliveries = await sql<{ status: string; n: number }[]>`
      select status, count(*)::int as n from webhook_deliveries group by status`;
    return c.json({
      shipments: Object.fromEntries(byStatus.map((r) => [r.status ?? "awaiting", r.n])),
      deliveries: Object.fromEntries(deliveries.map((r) => [r.status, r.n])),
    });
  });

  app.get("/shipments", async (c) => {
    const { limit, offset } = page(c);
    const statuses = (c.req.query("status") ?? "").split(",").filter(isStatus);
    const carrier = c.req.query("carrier") || null;
    const q = (c.req.query("q") ?? "").trim().toUpperCase();
    const where = sql`
      where (${statuses.length === 0} or s.status = any(${statuses}::text[]))
        and (${carrier}::text is null or s.carrier = ${carrier})
        and (${q} = '' or upper(s.tracking_number) like ${`${q}%`} or upper(s.reference) like ${`${q}%`})`;
    const rows = await sql`
      select ${cols} from shipments s join merchants m on m.id = s.merchant_id ${where}
      order by s.last_event_at desc nulls last, s.id desc limit ${limit} offset ${offset}`;
    const [{ total } = { total: 0 }] = await sql<{ total: number }[]>`
      select count(*)::int as total from shipments s ${where}`;
    return c.json({ total, items: rows.map(shipmentView) });
  });

  app.get("/shipments/:id{[0-9]+}", async (c) => {
    const id = Number(c.req.param("id"));
    const [s] =
      await sql`select ${cols} from shipments s join merchants m on m.id = s.merchant_id where s.id = ${id}`;
    if (!s) return c.json({ error: "not_found" }, 404);
    const events = await sql`
      select event_key, status, raw_code, occurred_at, utc_offset_minutes, time_zone, time_zone_guessed,
             city, country, description, received_at
      from tracking_events where shipment_id = ${id} order by occurred_at desc, id desc`;
    return c.json({
      ...shipmentView(s),
      events: events.map((e) => ({
        key: e.event_key,
        status: e.status,
        rawCode: e.raw_code,
        occurredAt: iso(e.occurred_at),
        utcOffsetMinutes: e.utc_offset_minutes,
        timeZone: e.time_zone,
        timeZoneGuessed: e.time_zone_guessed,
        city: e.city,
        country: e.country,
        description: e.description,
        receivedAt: iso(e.received_at),
      })),
    });
  });

  /** Shipments that need a human: exceptions, customs holds, stale, or failing to poll. */
  app.get("/exceptions", async (c) => {
    const staleBefore = new Date(opts.now().getTime() - STALE_DAYS * 86_400_000).toISOString();
    const rows = await sql`
      select ${cols},
        case
          when s.status = 'exception' then 'exception'
          when s.status = 'customs_hold' then 'customs_hold'
          when s.poll_failures >= 3 then 'poll_failing'
          else 'stale'
        end as reason
      from shipments s join merchants m on m.id = s.merchant_id
      where s.status in ('exception', 'customs_hold')
         or s.poll_failures >= 3
         or (coalesce(s.status, '') not in ('delivered', 'returned')
             and s.last_event_at < ${staleBefore}::timestamptz)
      order by s.last_event_at asc nulls first
      limit 200`;
    return c.json({
      staleDays: STALE_DAYS,
      items: rows.map((r) => ({ ...shipmentView(r), reason: r.reason })),
    });
  });

  app.get("/deliveries", async (c) => {
    const { limit, offset } = page(c);
    const status = c.req.query("status") || null;
    const rows = await sql`
      select d.id, d.event_id, d.event_type, d.status, d.attempts, d.max_attempts, d.next_attempt_at,
             d.last_status_code, d.last_error, d.replay_of, d.created_at, d.completed_at,
             s.url, sh.tracking_number
      from webhook_deliveries d
      join webhook_subscriptions s on s.id = d.subscription_id
      left join shipments sh on sh.id = d.shipment_id
      where (${status}::text is null or d.status = ${status})
      order by d.id desc limit ${limit} offset ${offset}`;
    const [{ total } = { total: 0 }] = await sql<{ total: number }[]>`
      select count(*)::int as total from webhook_deliveries d where (${status}::text is null or d.status = ${status})`;
    return c.json({
      total,
      items: rows.map((d) => ({
        id: d.id,
        eventId: d.event_id,
        eventType: d.event_type,
        status: d.status,
        attempts: d.attempts,
        maxAttempts: d.max_attempts,
        nextAttemptAt: iso(d.next_attempt_at),
        lastStatusCode: d.last_status_code,
        lastError: d.last_error,
        replayOf: d.replay_of,
        createdAt: iso(d.created_at),
        completedAt: iso(d.completed_at),
        url: d.url,
        trackingNumber: d.tracking_number,
      })),
    });
  });

  app.get("/deliveries/:id{[0-9]+}", async (c) => {
    const id = Number(c.req.param("id"));
    const [d] = await sql`select id, body, status from webhook_deliveries where id = ${id}`;
    if (!d) return c.json({ error: "not_found" }, 404);
    const attempts = await sql`
      select attempt_no, started_at, duration_ms, status_code, error, response_body
      from webhook_attempts where delivery_id = ${id} order by attempt_no`;
    return c.json({
      id: d.id,
      status: d.status,
      body: JSON.parse(d.body),
      attempts: attempts.map((a) => ({
        attempt: a.attempt_no,
        startedAt: iso(a.started_at),
        durationMs: a.duration_ms,
        statusCode: a.status_code,
        error: a.error,
        responseBody: a.response_body,
      })),
    });
  });

  app.post("/deliveries/:id{[0-9]+}/replay", async (c) => {
    try {
      const newId = await replayDelivery(sql, Number(c.req.param("id")), opts.now());
      return c.json({ id: newId }, 201);
    } catch (err) {
      if (err instanceof ReplayError) {
        return c.json(
          { error: err.code, message: err.message },
          err.code === "not_found" ? 404 : 409,
        );
      }
      throw err;
    }
  });

  app.get("/subscriptions", async (c) => {
    const rows = await sql`
      select w.id, w.url, w.event_types, w.active, m.name as merchant
      from webhook_subscriptions w join merchants m on m.id = w.merchant_id order by w.id`;
    return c.json({
      items: rows.map((r) => ({ ...r, eventTypes: r.event_types, event_types: undefined })),
    });
  });

  return app;
}
