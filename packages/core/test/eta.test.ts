import { describe, expect, test } from "bun:test";
import { estimateEta, laneDays } from "../src/eta.ts";
import type { ShipmentSummary } from "../src/timeline.ts";

const base: ShipmentSummary = {
  status: null,
  lastEventAt: null,
  firstEventAt: null,
  pickedUpAt: null,
  holdSince: null,
  outForDeliveryAt: null,
  deliveredAt: null,
  unmappedCount: 0,
};

const now = new Date("2026-03-05T03:00:00Z"); // 12:00 in Tokyo

describe("estimateEta", () => {
  test("before pickup: wide window from today, low confidence", () => {
    const eta = estimateEta({ origin: "TH", destination: "JP", summary: base, now });
    expect(eta).toMatchObject({ earliest: "2026-03-09", latest: "2026-03-13", confidence: "low" });
  });

  test("in transit: lane window from pickup date in destination zone", () => {
    const eta = estimateEta({
      origin: "TH",
      destination: "JP",
      summary: { ...base, status: "in_transit", pickedUpAt: "2026-03-03T16:30:00Z" },
      now,
    });
    // pickup is 01:30 on the 4th in Tokyo
    expect(eta).toMatchObject({
      earliest: "2026-03-07",
      latest: "2026-03-10",
      confidence: "medium",
    });
  });

  test("earliest never lies in the past", () => {
    const eta = estimateEta({
      origin: "TH",
      destination: "SG",
      summary: { ...base, status: "in_transit", pickedUpAt: "2026-03-01T00:00:00Z" },
      now,
    });
    expect(eta.earliest).toBe("2026-03-05");
  });

  test("running late is reported as such", () => {
    const eta = estimateEta({
      origin: "TH",
      destination: "SG",
      summary: { ...base, status: "in_transit", pickedUpAt: "2026-02-20T00:00:00Z" },
      now,
    });
    expect(eta).toMatchObject({ earliest: "2026-03-06", latest: "2026-03-08", confidence: "low" });
    expect(eta.basis).toMatch(/Past the usual/);
  });

  test("customs hold: 2-5 days after the hold", () => {
    const eta = estimateEta({
      origin: "TH",
      destination: "DE",
      summary: { ...base, status: "customs_hold", holdSince: "2026-03-04T09:00:00Z" },
      now,
    });
    expect(eta).toMatchObject({ earliest: "2026-03-06", latest: "2026-03-09", confidence: "low" });
  });

  test("out for delivery is today in the destination zone", () => {
    const eta = estimateEta({
      origin: "TH",
      destination: "US",
      summary: { ...base, status: "out_for_delivery", outForDeliveryAt: "2026-03-05T14:00:00Z" },
      now: new Date("2026-03-05T15:00:00Z"),
    });
    expect(eta).toMatchObject({ earliest: "2026-03-05", latest: "2026-03-05", confidence: "high" });
  });

  test("no ETA for terminal and exception states", () => {
    for (const status of ["delivered", "returned", "exception"] as const) {
      const eta = estimateEta({
        origin: "TH",
        destination: "JP",
        summary: { ...base, status },
        now,
      });
      expect(eta.earliest).toBeNull();
      expect(eta.confidence).toBe("none");
    }
  });

  test("unknown lanes fall back to a wide default", () => {
    expect(laneDays("TH", "BR")).toEqual([7, 14]);
  });
});
