import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { normalize } from "@tracksmith/core";
import type { Sql } from "../src/db/index.ts";
import { ingestEvents } from "../src/services/ingest.ts";
import { Clock, createMerchant, freshDb, HOUR, registerShipment, testApp } from "./helpers.ts";

let sql: Sql;
const clock = new Clock(Date.parse("2026-03-16T06:00:00Z"));
let app: ReturnType<typeof testApp>;
let apiKey: string;

const trace = (tn: string, lines: string[]) =>
  ["# MERIDIAN TRACE v1", `# ITEM ${tn}`, ...lines].join("\n");

beforeAll(async () => {
  sql = await freshDb();
  app = testApp(sql, clock);
  apiKey = (await createMerchant(sql)).apiKey;
  const a = await registerShipment(app, apiKey, {
    carrier: "meridian",
    trackingNumber: "MP204419002TH",
    destination: "AU",
    reference: "SO-77",
  });
  await ingestEvents(
    sql,
    a,
    normalize(
      "meridian",
      trace("MP204419002TH", [
        "20260315|1648|+1100|CRL|RELEASED BY CUSTOMS|SYDNEY|AU",
        "20260314|1930|+1100|CHD|HELD BY CUSTOMS|SYDNEY|AU",
        "20260312|1300|+0700|PCK|PICKED UP|BANGKOK|TH",
      ]),
    ),
    clock.now(),
  );
  const b = await registerShipment(app, apiKey, {
    carrier: "meridian",
    trackingNumber: "MP204419003TH",
    destination: "JP",
  });
  await ingestEvents(
    sql,
    b,
    normalize(
      "meridian",
      trace("MP204419003TH", ["20260315|0900|+0900|CHD|HELD BY CUSTOMS|OSAKA|JP"]),
    ),
    clock.now(),
  );
  // Stale: in transit, nothing for 6 days.
  const c = await registerShipment(app, apiKey, {
    carrier: "meridian",
    trackingNumber: "MP204419004TH",
    destination: "DE",
  });
  await ingestEvents(
    sql,
    c,
    normalize("meridian", trace("MP204419004TH", ["20260310|0900|+0700|XPT|DEPARTED|BANGKOK|TH"])),
    new Date(clock.t - 6 * 24 * HOUR),
  );
});
afterAll(async () => {
  await sql.end();
});

describe("public tracking API", () => {
  test("returns a sanitised timeline, newest first, with ETA", async () => {
    const res = await app.request("/api/track/mp204419002th");
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown> & { events: { status: string }[] };
    expect(body).toMatchObject({
      trackingNumber: "MP204419002TH",
      carrier: { code: "meridian", name: "Meridian Post (mock)" },
      status: "in_transit",
      destination: "AU",
      eta: { confidence: "medium" },
    });
    expect(body.events.map((e) => e.status)).toEqual(["in_transit", "customs_hold", "picked_up"]);
    expect(JSON.stringify(body)).not.toContain("SO-77"); // merchant reference is private
  });

  test("404 and 400", async () => {
    expect((await app.request("/api/track/NOPE00000000")).status).toBe(404);
    expect((await app.request("/api/track/bad!")).status).toBe(400);
  });
});

describe("ops API", () => {
  test("filters shipments by status and search", async () => {
    const all = (await (await app.request("/api/ops/shipments")).json()) as { total: number };
    expect(all.total).toBe(3);
    const held = (await (await app.request("/api/ops/shipments?status=customs_hold")).json()) as {
      items: { trackingNumber: string }[];
    };
    expect(held.items.map((s) => s.trackingNumber)).toEqual(["MP204419003TH"]);
    const byRef = (await (await app.request("/api/ops/shipments?q=so-7")).json()) as {
      total: number;
    };
    expect(byRef.total).toBe(1);
  });

  test("exceptions view explains why each shipment is listed", async () => {
    const res = (await (await app.request("/api/ops/exceptions")).json()) as {
      items: { trackingNumber: string; reason: string }[];
    };
    expect(res.items.map((i) => [i.trackingNumber, i.reason])).toEqual([
      ["MP204419004TH", "stale"],
      ["MP204419003TH", "customs_hold"],
    ]);
  });

  test("ops token is enforced when configured", async () => {
    const locked = testApp(sql, clock, "s3cret");
    expect((await locked.request("/api/ops/summary")).status).toBe(401);
    const ok = await locked.request("/api/ops/summary", {
      headers: { authorization: "Bearer s3cret" },
    });
    expect(ok.status).toBe(200);
    expect((await locked.request("/api/track/MP204419002TH")).status).toBe(200);
  });

  test("merchant API validates input and auth", async () => {
    const post = (body: unknown, key = apiKey) =>
      app.request("/api/v1/shipments", {
        method: "POST",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    expect(
      (await post({ carrier: "kestrel", trackingNumber: "KF1", destination: "US" }, "nope")).status,
    ).toBe(401);
    expect(
      (await post({ carrier: "ups", trackingNumber: "KF12345678", destination: "US" })).status,
    ).toBe(400);
    expect(
      (await post({ carrier: "meridian", trackingNumber: "MP204419004TH", destination: "DE" }))
        .status,
    ).toBe(409);
  });
});
