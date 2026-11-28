import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { STATUSES, type Status } from "../src/status.ts";
import { mergeEvents, summarize } from "../src/timeline.ts";
import type { CanonicalEvent } from "../src/types.ts";

function ev(status: Status | null, minute: number, key = `${status}-${minute}`): CanonicalEvent {
  return {
    carrier: "kestrel",
    trackingNumber: "T1",
    rawCode: String(status),
    occurredAt: new Date(Date.UTC(2026, 2, 1) + minute * 60000).toISOString(),
    utcOffsetMinutes: 0,
    timeZone: null,
    timeZoneGuessed: false,
    location: { city: null, country: null },
    description: "",
    key,
    status,
  };
}

const arbEvent = fc
  .record({
    status: fc.option(fc.constantFrom(...STATUSES), { freq: 6 }),
    minute: fc.integer({ min: 0, max: 500 }),
  })
  .map(({ status, minute }) => ev(status, minute));

const arbEvents = fc.uniqueArray(arbEvent, { selector: (e) => e.key, maxLength: 25 });

describe("summarize", () => {
  test("latest event wins for ordinary progress", () => {
    const s = summarize([ev("in_transit", 30), ev("label_created", 0), ev("picked_up", 10)]);
    expect(s.status).toBe("in_transit");
    expect(s.pickedUpAt).toBe(ev(null, 10).occurredAt);
  });

  test("a late progress scan after delivery does not un-deliver", () => {
    const s = summarize([ev("delivered", 100), ev("in_transit", 120)]);
    expect(s.status).toBe("delivered");
    expect(s.lastEventAt).toBe(ev(null, 120).occurredAt);
  });

  test("an exception after delivery is surfaced", () => {
    expect(summarize([ev("delivered", 100), ev("exception", 120)]).status).toBe("exception");
  });

  test("returned is absorbing", () => {
    expect(summarize([ev("returned", 100), ev("delivered", 200)]).status).toBe("returned");
  });

  test("same-instant events tie-break by status rank", () => {
    expect(summarize([ev("delivered", 5), ev("out_for_delivery", 5)]).status).toBe("delivered");
  });

  test("hold resets when it clears", () => {
    const s = summarize([ev("customs_hold", 1), ev("in_transit", 2)]);
    expect(s.holdSince).toBeNull();
  });

  test("property: arrival order does not matter", () => {
    fc.assert(
      fc.property(
        arbEvents.chain((events) =>
          fc.tuple(fc.constant(events), fc.shuffledSubarray(events, { minLength: events.length })),
        ),
        ([events, shuffled]) => {
          expect(summarize(shuffled)).toEqual(summarize(events));
        },
      ),
    );
  });

  test("property: merging duplicates in any batching is idempotent", () => {
    fc.assert(
      fc.property(arbEvents, fc.integer({ min: 0, max: 25 }), (events, split) => {
        const a = events.slice(0, split);
        const b = events.slice(Math.max(0, split - 3)); // overlapping batch -> duplicates
        const once = mergeEvents([], events).events;
        const twice = mergeEvents(mergeEvents([], a).events, [...b, ...b]).events;
        expect(twice).toEqual(once);
        expect(summarize(twice)).toEqual(summarize(once));
      }),
    );
  });

  test("property: once returned, the status stays returned", () => {
    fc.assert(
      fc.property(arbEvents, fc.integer({ min: 0, max: 500 }), (events, minute) => {
        const all = [...events, ev("returned", minute, "the-return")];
        const later = all.filter((e) => e.occurredAt > ev(null, minute).occurredAt);
        if (later.length === 0 || !later.some((e) => e.status)) return;
        expect(summarize(all).status).toBe("returned");
      }),
    );
  });
});
