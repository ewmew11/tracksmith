import { type AndamanNotification, type CanonicalEvent, normalize } from "@tracksmith/core";
import { ANDAMAN_SIGNATURE_HEADER, verifyAndaman } from "@tracksmith/core/signing";
import { Hono } from "hono";
import type { Sql } from "../db/index.ts";
import { ingestEvents } from "../services/ingest.ts";

const MAX_BODY = 1_000_000;

/** Inbound carrier webhooks (push carriers). */
export function carrierRoutes(sql: Sql, opts: { andamanSecret: string; now: () => Date }) {
  const app = new Hono();

  app.post("/andaman/webhook", async (c) => {
    const body = await c.req.text();
    if (body.length > MAX_BODY) return c.json({ error: "payload_too_large" }, 413);
    const valid = verifyAndaman(opts.andamanSecret, c.req.header(ANDAMAN_SIGNATURE_HEADER), body);
    if (!valid) {
      await sql`insert into inbound_webhooks (carrier, signature_valid, body, outcome)
                values ('andaman', false, ${body.slice(0, 10_000)}, 'rejected: bad signature')`;
      return c.json({ error: "invalid_signature" }, 401);
    }

    let events: CanonicalEvent[];
    try {
      events = normalize("andaman", JSON.parse(body) as AndamanNotification);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await sql`insert into inbound_webhooks (carrier, signature_valid, body, outcome)
                values ('andaman', true, ${body}, ${`rejected: ${msg}`})`;
      return c.json({ error: "unprocessable", detail: msg }, 422);
    }

    const byTracking = Map.groupBy(events, (e) => e.trackingNumber);
    const ids = [...byTracking.keys()];
    const shipments = await sql<{ id: number; tracking_number: string }[]>`
      select id, tracking_number from shipments
      where carrier = 'andaman' and tracking_number = any(${ids}::text[])`;
    const known = new Map(shipments.map((s) => [s.tracking_number, s.id]));

    let added = 0;
    const unknown: string[] = [];
    for (const [tn, evs] of byTracking) {
      const id = known.get(tn);
      if (id === undefined) {
        unknown.push(tn);
        continue;
      }
      added += (await ingestEvents(sql, id, evs, opts.now())).added;
    }
    await sql`insert into inbound_webhooks (carrier, signature_valid, body, outcome)
              values ('andaman', true, ${body}, ${`accepted: ${added} new, ${unknown.length} unknown parcels`})`;
    // 202 even for unknown parcels: the carrier would otherwise retry forever.
    return c.json({ accepted: true, added, unknown }, 202);
  });

  return app;
}
