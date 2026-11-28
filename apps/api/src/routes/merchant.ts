import { createHash, randomBytes } from "node:crypto";
import { CARRIERS, isCarrierCode } from "@tracksmith/core";
import { Hono } from "hono";
import type { Sql } from "../db/index.ts";
import { STATUS_CHANGED } from "../services/deliveries.ts";

export const hashKey = (key: string) => createHash("sha256").update(key).digest("hex");

export interface RegisteredShipment {
  id: number;
  carrier: string;
  trackingNumber: string;
  destination: string;
  body: Record<string, unknown>;
}

type Env = { Variables: { merchantId: number } };

/** Merchant API: register shipments and webhook subscriptions. */
export function merchantRoutes(
  sql: Sql,
  opts: { now: () => Date; onRegistered?: (s: RegisteredShipment) => Promise<void> },
) {
  const app = new Hono<Env>();

  app.use("*", async (c, next) => {
    const key = c.req.header("authorization")?.replace(/^Bearer\s+/i, "");
    if (!key) return c.json({ error: "unauthorized" }, 401);
    const [m] = await sql<
      { id: number }[]
    >`select id from merchants where api_key_hash = ${hashKey(key)}`;
    if (!m) return c.json({ error: "unauthorized" }, 401);
    c.set("merchantId", m.id);
    await next();
  });

  app.post("/shipments", async (c) => {
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    const carrier = body?.carrier;
    const tn =
      typeof body?.trackingNumber === "string" ? body.trackingNumber.trim().toUpperCase() : "";
    const origin = typeof body?.origin === "string" ? body.origin.toUpperCase() : "TH";
    const dest = typeof body?.destination === "string" ? body.destination.toUpperCase() : "";
    const reference = typeof body?.reference === "string" ? body.reference.slice(0, 100) : null;
    if (!isCarrierCode(carrier)) return c.json({ error: "invalid_carrier" }, 400);
    if (!/^[A-Z0-9]{6,40}$/.test(tn)) return c.json({ error: "invalid_tracking_number" }, 400);
    if (!/^[A-Z]{2}$/.test(origin) || !/^[A-Z]{2}$/.test(dest)) {
      return c.json({ error: "invalid_country" }, 400);
    }
    const now = opts.now().toISOString();
    const polled = CARRIERS[carrier].mode === "poll";
    const [row] = await sql<{ id: number }[]>`
      insert into shipments (merchant_id, carrier, tracking_number, origin_country, dest_country, reference,
                             next_poll_at, created_at, updated_at)
      values (${c.get("merchantId")}, ${carrier}, ${tn}, ${origin}, ${dest}, ${reference},
              ${polled ? now : null}::timestamptz, ${now}::timestamptz, ${now}::timestamptz)
      on conflict (carrier, tracking_number) do nothing
      returning id`;
    if (!row) return c.json({ error: "already_registered" }, 409);
    await opts.onRegistered?.({
      id: row.id,
      carrier,
      trackingNumber: tn,
      destination: dest,
      body: body ?? {},
    });
    return c.json({ id: row.id, carrier, trackingNumber: tn }, 201);
  });

  app.post("/subscriptions", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { url?: unknown } | null;
    const url = typeof body?.url === "string" ? body.url : "";
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return c.json({ error: "invalid_url" }, 400);
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return c.json({ error: "invalid_url" }, 400);
    }
    const secret = `whsec_${randomBytes(24).toString("base64url")}`;
    const [row] = await sql<{ id: number }[]>`
      insert into webhook_subscriptions (merchant_id, url, secret, event_types)
      values (${c.get("merchantId")}, ${parsed.toString()}, ${secret}, ${[STATUS_CHANGED]}::text[])
      returning id`;
    // The secret is only ever shown here.
    return c.json(
      { id: row?.id, url: parsed.toString(), secret, eventTypes: [STATUS_CHANGED] },
      201,
    );
  });

  return app;
}
