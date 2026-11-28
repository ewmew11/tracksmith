import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { Sql } from "../src/db/index.ts";
import { claimDeliveries, deliverDue } from "../src/workers/delivery.ts";
import {
  Clock,
  createMerchant,
  freshDb,
  HOUR,
  subscribe,
  testApp,
  truncateAll,
} from "./helpers.ts";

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

async function enqueue(n: number, at: Date, url = "http://receiver.invalid/hook", maxAttempts = 8) {
  const m = await createMerchant(sql);
  const sub = await subscribe(sql, m.id, url);
  const rows = Array.from({ length: n }, (_, i) => ({
    subscription_id: sub,
    event_id: `evt_test_${i}`,
    event_type: "shipment.status_changed",
    body: JSON.stringify({ id: `evt_test_${i}` }),
    max_attempts: maxAttempts,
    next_attempt_at: at.toISOString(),
    created_at: at.toISOString(),
  }));
  await sql`insert into webhook_deliveries ${sql(rows)}`;
}

const respond = (status: number) =>
  (async () => new Response("x", { status })) as unknown as typeof fetch;

describe("delivery queue (SKIP LOCKED)", () => {
  test("concurrent workers never claim the same row", async () => {
    const now = new Date("2026-03-01T00:00:00Z");
    await enqueue(60, now);
    const batches = await Promise.all(
      Array.from({ length: 6 }, () => claimDeliveries(sql, now, 15, 60_000)),
    );
    const ids = batches.flat().map((d) => d.id);
    expect(ids).toHaveLength(60);
    expect(new Set(ids).size).toBe(60);
    // Every row now leased; nothing left to claim.
    expect(await claimDeliveries(sql, now, 100, 60_000)).toHaveLength(0);
  });

  test("an expired lease makes an in-flight row claimable again", async () => {
    const clock = new Clock(Date.parse("2026-03-01T00:00:00Z"));
    await enqueue(1, clock.now());
    const [first] = await claimDeliveries(sql, clock.now(), 10, 60_000);
    expect(first?.attempts).toBe(1);
    clock.advance(30_000);
    expect(await claimDeliveries(sql, clock.now(), 10, 60_000)).toHaveLength(0);
    clock.advance(31_000);
    const [again] = await claimDeliveries(sql, clock.now(), 10, 60_000);
    expect(again?.attempts).toBe(2);
  });

  test("gives up after max attempts, and immediately on 410", async () => {
    const clock = new Clock(Date.parse("2026-03-01T00:00:00Z"));
    await enqueue(1, clock.now(), "http://receiver.invalid/a", 3);
    for (let i = 0; i < 3; i++) {
      await deliverDue({ sql, now: clock.now, fetch: respond(503) });
      clock.advance(HOUR);
    }
    let [d] = await sql`select status, attempts, completed_at from webhook_deliveries`;
    expect(d).toMatchObject({ status: "dead", attempts: 3 });
    expect(d?.completed_at).not.toBeNull();

    await truncateAll(sql);
    await enqueue(1, clock.now());
    expect(await deliverDue({ sql, now: clock.now, fetch: respond(410) })).toMatchObject({
      dead: 1,
    });
    [d] = await sql`select status, attempts from webhook_deliveries`;
    expect(d).toMatchObject({ status: "dead", attempts: 1 });
  });

  test("network errors and timeouts are recorded as attempts", async () => {
    const clock = new Clock(Date.parse("2026-03-01T00:00:00Z"));
    await enqueue(1, clock.now());
    const boom = (async () => {
      throw new TypeError("connect ECONNREFUSED");
    }) as unknown as typeof fetch;
    expect(await deliverDue({ sql, now: clock.now, fetch: boom })).toMatchObject({ retrying: 1 });
    const [a] = await sql`select status_code, error from webhook_attempts`;
    expect(a).toEqual({ status_code: null, error: "TypeError: connect ECONNREFUSED" });
  });

  test("manual replay creates a linked delivery with the identical body", async () => {
    const clock = new Clock(Date.parse("2026-03-01T00:00:00Z"));
    const app = testApp(sql, clock);
    await enqueue(1, clock.now(), "http://receiver.invalid/a", 1);
    const [orig] = await sql`select id, body from webhook_deliveries`;

    // Still pending: replay refused.
    let res = await app.request(`/api/ops/deliveries/${orig?.id}/replay`, { method: "POST" });
    expect(res.status).toBe(409);

    await deliverDue({ sql, now: clock.now, fetch: respond(500) }); // dead after 1 attempt
    res = await app.request(`/api/ops/deliveries/${orig?.id}/replay`, { method: "POST" });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: number };
    const [copy] =
      await sql`select body, status, attempts, replay_of from webhook_deliveries where id = ${id}`;
    expect(copy).toEqual({ body: orig?.body, status: "pending", attempts: 0, replay_of: orig?.id });

    expect(await deliverDue({ sql, now: clock.now, fetch: respond(204) })).toMatchObject({
      succeeded: 1,
    });
    res = await app.request("/api/ops/deliveries/999999/replay", { method: "POST" });
    expect(res.status).toBe(404);

    const detail = await (await app.request(`/api/ops/deliveries/${orig?.id}`)).json();
    expect(detail).toMatchObject({ status: "dead", attempts: [{ attempt: 1, statusCode: 500 }] });
  });
});
