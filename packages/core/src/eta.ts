import { addDays, localDate, zoneForCountry } from "./time.ts";
import type { ShipmentSummary } from "./timeline.ts";

/**
 * ETA heuristic. Deliberately simple and explainable:
 *
 * 1. Every origin->destination lane has a typical transit window in calendar
 *    days, measured from pickup (LANE_DAYS; numbers are illustrative defaults,
 *    not measured data).
 * 2. Before pickup we add one handling day and widen the window.
 * 3. A customs hold resets the window to 2-5 days after the hold started.
 * 4. Out for delivery means "today" in the destination's zone.
 * 5. If the window has already passed we say so: tomorrow to +3 days, low confidence.
 * 6. Delivered, returned and exception shipments get no ETA.
 *
 * Dates are calendar dates in the destination time zone, because that is
 * what the recipient means by "Thursday".
 */
export interface Eta {
  earliest: string | null;
  latest: string | null;
  confidence: "high" | "medium" | "low" | "none";
  basis: string;
}

export const LANE_DAYS: Record<string, readonly [number, number]> = {
  "TH:SG": [2, 4],
  "TH:MY": [2, 4],
  "TH:VN": [2, 5],
  "TH:HK": [3, 5],
  "TH:JP": [3, 6],
  "TH:KR": [3, 6],
  "TH:TW": [3, 6],
  "TH:CN": [3, 7],
  "TH:AU": [5, 8],
  "TH:NZ": [6, 9],
  "TH:GB": [5, 9],
  "TH:DE": [5, 9],
  "TH:NL": [5, 9],
  "TH:FR": [5, 9],
  "TH:US": [6, 10],
};
const DEFAULT_LANE: readonly [number, number] = [7, 14];

export function laneDays(origin: string, dest: string): readonly [number, number] {
  return LANE_DAYS[`${origin.toUpperCase()}:${dest.toUpperCase()}`] ?? DEFAULT_LANE;
}

export interface EtaInput {
  origin: string;
  destination: string;
  summary: ShipmentSummary;
  now: Date;
}

function max(a: string, b: string): string {
  return a > b ? a : b;
}

export function estimateEta({ origin, destination, summary, now }: EtaInput): Eta {
  const zone = zoneForCountry(destination);
  const today = localDate(now.getTime(), zone);
  const day = (iso: string) => localDate(Date.parse(iso), zone);
  const [min, maxDays] = laneDays(origin, destination);

  switch (summary.status) {
    case "delivered":
      return { earliest: null, latest: null, confidence: "none", basis: "Delivered" };
    case "returned":
      return { earliest: null, latest: null, confidence: "none", basis: "Returned to sender" };
    case "exception":
      return {
        earliest: null,
        latest: null,
        confidence: "none",
        basis: "Carrier reported an exception; no estimate until it is resolved",
      };
    case "out_for_delivery": {
      const d = max(day(summary.outForDeliveryAt ?? now.toISOString()), today);
      return { earliest: d, latest: d, confidence: "high", basis: "Out for delivery" };
    }
    case "customs_hold": {
      const start = day(summary.holdSince ?? now.toISOString());
      const earliest = max(addDays(start, 2), addDays(today, 1));
      return {
        earliest,
        latest: max(addDays(start, 5), earliest),
        confidence: "low",
        basis: "Held at customs; holds usually clear in 2-5 days",
      };
    }
    default:
      break;
  }

  if (summary.status === null || summary.status === "label_created") {
    return {
      earliest: addDays(today, min + 1),
      latest: addDays(today, maxDays + 2),
      confidence: "low",
      basis: `Not yet picked up; lane ${origin}->${destination} usually takes ${min}-${maxDays} days`,
    };
  }

  const anchor = day(summary.pickedUpAt ?? summary.firstEventAt ?? now.toISOString());
  const earliest = addDays(anchor, min);
  const latest = addDays(anchor, maxDays);
  if (latest < today) {
    return {
      earliest: addDays(today, 1),
      latest: addDays(today, 3),
      confidence: "low",
      basis: `Past the usual ${min}-${maxDays} day window for ${origin}->${destination}`,
    };
  }
  return {
    earliest: max(earliest, today),
    latest,
    confidence: "medium",
    basis: `${min}-${maxDays} days from pickup on lane ${origin}->${destination}`,
  };
}
