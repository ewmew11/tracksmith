import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import {
  addDays,
  offsetMinutesAt,
  resolveZone,
  wallTimeIn,
  zonedWallTimeToEpoch,
} from "../src/time.ts";

const ZONES = [
  "Asia/Bangkok",
  "Asia/Tokyo",
  "Europe/Berlin",
  "Europe/London",
  "America/Los_Angeles",
  "America/Chicago",
  "Australia/Sydney",
  "Pacific/Auckland",
];

describe("zonedWallTimeToEpoch", () => {
  test("spring-forward gap shifts forward (02:30 does not exist in LA on 2026-03-08)", () => {
    const t = zonedWallTimeToEpoch(
      { year: 2026, month: 3, day: 8, hour: 2, minute: 30, second: 0 },
      "America/Los_Angeles",
    );
    expect(new Date(t).toISOString()).toBe("2026-03-08T10:30:00.000Z"); // 03:30 PDT
  });

  test("fall-back ambiguity resolves to the earlier instant", () => {
    const t = zonedWallTimeToEpoch(
      { year: 2026, month: 11, day: 1, hour: 1, minute: 30, second: 0 },
      "America/Chicago",
    );
    expect(new Date(t).toISOString()).toBe("2026-11-01T06:30:00.000Z"); // 01:30 CDT
  });

  test("southern hemisphere DST (Sydney, April fall-back)", () => {
    const t = zonedWallTimeToEpoch(
      { year: 2026, month: 4, day: 5, hour: 2, minute: 30, second: 0 },
      "Australia/Sydney",
    );
    expect(offsetMinutesAt(t, "Australia/Sydney")).toBe(660);
  });

  test("property: instant -> wall time -> instant round-trips (minute precision)", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: Date.UTC(2020, 0, 1) / 60000, max: Date.UTC(2032, 0, 1) / 60000 }),
        fc.constantFrom(...ZONES),
        (minutes, zone) => {
          const epoch = minutes * 60000;
          const back = zonedWallTimeToEpoch(wallTimeIn(epoch, zone), zone);
          // Round-trip is exact except in the repeated hour, where we pick the earlier instant.
          if (back !== epoch) {
            expect(back).toBeLessThan(epoch);
            expect(wallTimeIn(back, zone)).toEqual(wallTimeIn(epoch, zone));
          }
        },
      ),
      { numRuns: 2000 },
    );
  });
});

describe("resolveZone", () => {
  test("single-zone country, known city, guessed fallback", () => {
    expect(resolveZone("TH", "Hat Yai")).toEqual({ timeZone: "Asia/Bangkok", guessed: false });
    expect(resolveZone("US", "Seattle")).toEqual({
      timeZone: "America/Los_Angeles",
      guessed: false,
    });
    expect(resolveZone("US", "Boise")).toEqual({ timeZone: "America/Chicago", guessed: true });
    expect(resolveZone(null, null)).toEqual({ timeZone: "UTC", guessed: true });
  });
});

test("addDays crosses month and year boundaries", () => {
  expect(addDays("2026-12-30", 3)).toBe("2027-01-02");
  expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
});
