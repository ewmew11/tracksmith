import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { backoffMs, TokenBucket } from "../src/rate.ts";

describe("TokenBucket", () => {
  test("starts full, drains, refills", () => {
    const b = new TokenBucket(3, 1, 0);
    expect([b.tryTake(0), b.tryTake(0), b.tryTake(0), b.tryTake(0)]).toEqual([
      true,
      true,
      true,
      false,
    ]);
    expect(b.waitMs(0)).toBe(1000);
    expect(b.tryTake(999)).toBe(false);
    expect(b.tryTake(1000)).toBe(true);
  });

  test("never exceeds capacity after long idle", () => {
    const b = new TokenBucket(5, 10, 0);
    expect(b.available(1_000_000)).toBe(5);
  });

  test("clock going backwards does not mint tokens", () => {
    const b = new TokenBucket(1, 1, 10_000);
    expect(b.tryTake(10_000)).toBe(true);
    expect(b.tryTake(5_000)).toBe(false);
  });

  test("property: grants over any window <= capacity + rate * window", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 20 }),
        fc.integer({ min: 1, max: 20 }),
        fc.array(fc.integer({ min: 0, max: 2000 }), { maxLength: 200 }),
        (capacity, rate, gaps) => {
          const b = new TokenBucket(capacity, rate, 0);
          let t = 0;
          let granted = 0;
          for (const g of gaps) {
            t += g;
            if (b.tryTake(t)) granted++;
          }
          expect(granted).toBeLessThanOrEqual(capacity + Math.floor((rate * t) / 1000));
        },
      ),
    );
  });
});

describe("backoffMs", () => {
  test("deterministic schedule doubles up to the cap", () => {
    const o = { baseMs: 1000, maxMs: 60_000, jitter: "none" as const };
    expect([1, 2, 3, 4, 7, 20].map((n) => backoffMs(n, o))).toEqual([
      1000, 2000, 4000, 8000, 60_000, 60_000,
    ]);
  });

  test("property: equal jitter stays within [cap/2, cap]", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 40 }),
        fc.double({ min: 0, max: 0.999999, noNaN: true }),
        (n, r) => {
          const cap = backoffMs(n, { baseMs: 500, maxMs: 3_600_000, jitter: "none" });
          const v = backoffMs(n, {
            baseMs: 500,
            maxMs: 3_600_000,
            jitter: "equal",
            random: () => r,
          });
          expect(v).toBeGreaterThanOrEqual(Math.floor(cap / 2));
          expect(v).toBeLessThanOrEqual(cap);
        },
      ),
    );
  });
});
