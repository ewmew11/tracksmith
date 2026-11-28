import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { PollingAdapter, PollResult } from "../src/carriers/adapter.ts";
import type { Sql } from "../src/db/index.ts";
import { Poller } from "../src/workers/poller.ts";
import { Clock, createMerchant, freshDb, HOUR, truncateAll } from "./helpers.ts";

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

class StubAdapter implements PollingAdapter {
  readonly carrier = "meridian" as const;
  readonly maxBatch = 1;
  calls: string[][] = [];
  constructor(
    readonly rateLimit: { capacity: number; perSecond: number },
    private readonly respond: (ids: string[]) => PollResult,
  ) {}
  async poll(ids: string[]) {
    this.calls.push(ids);
    return this.respond(ids);
  }
}

const empty = (ids: string[]): PollResult => ({
  ok: true,
  events: new Map(ids.map((id) => [id, []])),
  notFound: [],
});

async function dueShipments(n: number, at: Date) {
  const m = await createMerchant(sql);
  for (let i = 0; i < n; i++) {
    await sql`insert into shipments (merchant_id, carrier, tracking_number, origin_country, dest_country, next_poll_at)
              values (${m.id}, 'meridian', ${`MP90000000${i}TH`}, 'TH', 'JP', ${at.toISOString()}::timestamptz)`;
  }
}

describe("Poller", () => {
  test("token bucket caps requests per tick and refills over time", async () => {
    const clock = new Clock(Date.parse("2026-03-01T00:00:00Z"));
    await dueShipments(6, clock.now());
    const adapter = new StubAdapter({ capacity: 2, perSecond: 1 }, empty);
    const poller = new Poller({ sql, adapters: [adapter], now: clock.now });
    expect(await poller.tick()).toMatchObject({ requests: 2, rateLimited: 1 });
    expect(await poller.tick()).toMatchObject({ requests: 0, rateLimited: 1 });
    clock.advance(1000);
    expect((await poller.tick()).requests).toBe(1);
    clock.advance(10_000);
    expect((await poller.tick()).requests).toBe(2); // capped at capacity, not 10
    expect(adapter.calls).toHaveLength(5);
  });

  test("429 pauses the whole carrier for Retry-After and keeps shipments due", async () => {
    const clock = new Clock(Date.parse("2026-03-01T00:00:00Z"));
    await dueShipments(3, clock.now());
    let limited = true;
    const adapter = new StubAdapter({ capacity: 10, perSecond: 10 }, (ids) =>
      limited
        ? { ok: false, retryable: true, status: 429, retryAfterMs: 5000, error: "HTTP 429" }
        : empty(ids),
    );
    const poller = new Poller({ sql, adapters: [adapter], now: clock.now });
    expect(await poller.tick()).toMatchObject({ requests: 1, failures: 1 });
    expect(poller.isPaused("meridian")).toBe(true);
    const [s] =
      await sql`select poll_failures from shipments where next_poll_at > ${clock.now().toISOString()}::timestamptz`;
    expect(s?.poll_failures).toBe(0); // rate limiting is not the shipment's fault

    clock.advance(4000);
    expect((await poller.tick()).requests).toBe(0);
    limited = false;
    clock.advance(1000);
    expect((await poller.tick()).requests).toBe(3);
  });

  test("5xx backs off the affected shipment exponentially", async () => {
    const clock = new Clock(Date.parse("2026-03-01T00:00:00Z"));
    await dueShipments(1, clock.now());
    const adapter = new StubAdapter({ capacity: 10, perSecond: 10 }, () => ({
      ok: false,
      retryable: true,
      status: 503,
      retryAfterMs: null,
      error: "HTTP 503",
    }));
    const poller = new Poller({
      sql,
      adapters: [adapter],
      now: clock.now,
      backoff: { baseMs: 60_000, maxMs: HOUR, jitter: "none" },
    });
    const delays: number[] = [];
    for (let i = 0; i < 4; i++) {
      await poller.tick();
      const [s] = await sql`select next_poll_at, poll_failures, last_poll_error from shipments`;
      delays.push(s?.next_poll_at.getTime() - clock.t);
      expect(s?.last_poll_error).toBe("HTTP 503");
      clock.t = s?.next_poll_at.getTime();
    }
    expect(delays).toEqual([60_000, 120_000, 240_000, 480_000]);
  });

  test("not-found tracking numbers back off without blocking others", async () => {
    const clock = new Clock(Date.parse("2026-03-01T00:00:00Z"));
    await dueShipments(2, clock.now());
    const adapter = new StubAdapter({ capacity: 10, perSecond: 10 }, (ids) =>
      ids[0]?.endsWith("0TH") ? { ok: true, events: new Map(), notFound: ids } : empty(ids),
    );
    const poller = new Poller({ sql, adapters: [adapter], now: clock.now });
    await poller.tick();
    const rows =
      await sql`select tracking_number, poll_failures, last_poll_error from shipments order by tracking_number`;
    expect(rows.map((r) => r.poll_failures)).toEqual([1, 0]);
    expect(rows[0]?.last_poll_error).toMatch(/does not know/);
  });
});
