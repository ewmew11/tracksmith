import { Hono } from "hono";
import type { Sql } from "../db/index.ts";
import { carrierName, iso, statusLabel } from "./serialize.ts";

/** Public, unauthenticated tracking lookup. Exposes no merchant data. */
export function publicRoutes(sql: Sql) {
  const app = new Hono();

  app.get("/track/:trackingNumber", async (c) => {
    const tn = c.req.param("trackingNumber").trim().toUpperCase();
    if (!/^[A-Z0-9]{6,40}$/.test(tn)) return c.json({ error: "invalid_tracking_number" }, 400);
    const [s] = await sql`
      select id, carrier, tracking_number, origin_country, dest_country, status, last_event_at,
             delivered_at, eta_earliest::text, eta_latest::text, eta_confidence, eta_basis
      from shipments where tracking_number = ${tn}
      order by created_at desc limit 1`;
    if (!s) return c.json({ error: "not_found" }, 404);
    const events = await sql`
      select status, occurred_at, utc_offset_minutes, time_zone_guessed, city, country, description
      from tracking_events where shipment_id = ${s.id}
      order by occurred_at desc, id desc`;
    c.header("cache-control", "public, max-age=30");
    return c.json({
      trackingNumber: s.tracking_number,
      carrier: { code: s.carrier, name: carrierName(s.carrier) },
      origin: s.origin_country,
      destination: s.dest_country,
      status: s.status,
      statusLabel: statusLabel(s.status),
      lastEventAt: iso(s.last_event_at),
      deliveredAt: iso(s.delivered_at),
      eta: {
        earliest: s.eta_earliest,
        latest: s.eta_latest,
        confidence: s.eta_confidence,
        basis: s.eta_basis,
      },
      events: events.map((e) => ({
        status: e.status,
        statusLabel: e.status ? statusLabel(e.status) : null,
        occurredAt: iso(e.occurred_at),
        utcOffsetMinutes: e.utc_offset_minutes,
        timeZoneGuessed: e.time_zone_guessed,
        city: e.city,
        country: e.country,
        description: e.description,
      })),
    });
  });

  return app;
}
