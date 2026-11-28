import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { signAndaman } from "@tracksmith/core/signing";
import type { Sql } from "../src/db/index.ts";
import {
  ANDAMAN_SECRET,
  Clock,
  createMerchant,
  freshDb,
  registerShipment,
  subscribe,
  testApp,
  truncateAll,
} from "./helpers.ts";

const fixture = (name: string) =>
  readFileSync(join(import.meta.dir, "../../../packages/core/fixtures/andaman", name), "utf8");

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

function push(app: ReturnType<typeof testApp>, body: string, signature: string | null) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (signature !== null) headers["x-andaman-signature"] = signature;
  return app.request("/api/carriers/andaman/webhook", { method: "POST", headers, body });
}

describe("Andaman webhook intake", () => {
  test("rejects missing and wrong signatures and logs them", async () => {
    const app = testApp(sql, new Clock(Date.now()));
    const body = fixture("push-1.json");
    expect((await push(app, body, null)).status).toBe(401);
    expect((await push(app, body, signAndaman("wrong", body))).status).toBe(401);
    // Signature over different bytes (re-serialised JSON) must fail too.
    const reserialised = JSON.stringify(JSON.parse(body));
    expect((await push(app, body, signAndaman(ANDAMAN_SECRET, reserialised))).status).toBe(401);
    const logged = await sql`select signature_valid, outcome from inbound_webhooks`;
    expect(logged).toHaveLength(3);
    expect(logged.every((r) => r.signature_valid === false)).toBe(true);
    const [events] = await sql`select count(*)::int as n from tracking_events`;
    expect(events?.n).toBe(0);
  });

  test("ingests out-of-order pushes with duplicates and emits one webhook per status change", async () => {
    const clock = new Clock(Date.parse("2026-03-06T12:00:00Z"));
    const app = testApp(sql, clock);
    const merchant = await createMerchant(sql);
    await subscribe(sql, merchant.id, "http://receiver.invalid/hook");
    const id = await registerShipment(app, merchant.apiKey, {
      carrier: "andaman",
      trackingNumber: "AP7001234567TH",
      destination: "JP",
    });
    const [s0] = await sql`select next_poll_at from shipments where id = ${id}`;
    expect(s0?.next_poll_at).toBeNull(); // push carrier: never polled

    const b1 = fixture("push-1.json");
    const r1 = await push(app, b1, signAndaman(ANDAMAN_SECRET, b1));
    expect(r1.status).toBe(202);
    expect(await r1.json()).toEqual({ accepted: true, added: 3, unknown: [] });

    // Replaying the same notification is harmless.
    const again = await push(app, b1, signAndaman(ANDAMAN_SECRET, b1));
    expect(await again.json()).toMatchObject({ added: 0 });

    const b2 = fixture("push-2.json");
    const r2 = await push(app, b2, signAndaman(ANDAMAN_SECRET, b2));
    expect(await r2.json()).toMatchObject({ added: 6 }); // 7 events, one resent

    const [s] = await sql`select status, version, eta_confidence from shipments where id = ${id}`;
    expect(s).toMatchObject({ status: "delivered", version: 2, eta_confidence: "none" });

    const deliveries = await sql`select body from webhook_deliveries order by id`;
    expect(deliveries.map((d) => JSON.parse(d.body).data.shipment.status)).toEqual([
      "in_transit",
      "delivered",
    ]);
  });

  test("unknown parcels are acknowledged but not stored", async () => {
    const app = testApp(sql, new Clock(Date.now()));
    const body = fixture("push-returned.json");
    const res = await push(app, body, signAndaman(ANDAMAN_SECRET, body));
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({ added: 0, unknown: ["AP7009876543TH"] });
  });

  test("valid signature but malformed payload is 422", async () => {
    const app = testApp(sql, new Clock(Date.now()));
    const body = JSON.stringify({
      notification_id: "n",
      sent_at: "x",
      parcels: [
        {
          awb: "A",
          events: [{ event_id: "e", code: "MAN", ts: "yesterday", facility: null, remark: "" }],
        },
      ],
    });
    const res = await push(app, body, signAndaman(ANDAMAN_SECRET, body));
    expect(res.status).toBe(422);
  });
});
