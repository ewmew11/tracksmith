import type { Status } from "../status.ts";
import { offsetMinutesAt, parseNaiveLocal, resolveZone, zonedWallTimeToEpoch } from "../time.ts";
import type { ParsedEvent } from "../types.ts";

/**
 * Kestrel Freight (mock carrier). Polled in batches. Each checkpoint has a
 * two-level code (`stage` + `detail`) and a *local wall-clock* timestamp with
 * no offset; the zone has to be inferred from the checkpoint's place. Country
 * codes are ISO 3166 alpha-3. No event ids.
 */
export interface KestrelTrackResponse {
  data: Array<{
    tracking_id: string;
    checkpoints: Array<{
      stage: string;
      detail: string;
      local_time: string;
      place: { city: string | null; country_iso3: string | null } | null;
      message: string;
    }>;
  }>;
  errors: Array<{ tracking_id: string; code: string; message: string }>;
}

/** stage -> detail -> status. A `*` detail is the stage-wide default. */
export const KESTREL_CODES: Record<string, Record<string, Status>> = {
  INFO_RECEIVED: { "*": "label_created" },
  COLLECTED: { "*": "picked_up" },
  LINEHAUL: { "*": "in_transit" },
  CLEARANCE: { HELD: "customs_hold", INSPECTION: "customs_hold", CLEARED: "in_transit" },
  LAST_MILE: { SORTED: "in_transit", WITH_COURIER: "out_for_delivery" },
  COMPLETE: { SIGNED: "delivered", LEFT_SAFE: "delivered", RETURNED: "returned" },
  ISSUE: { "*": "exception" },
};

export function kestrelStatus(stage: string, detail: string): Status | null {
  const table = KESTREL_CODES[stage];
  if (!table) return null;
  return table[detail] ?? table["*"] ?? null;
}

const ISO3_TO_ISO2: Record<string, string> = {
  THA: "TH",
  SGP: "SG",
  MYS: "MY",
  VNM: "VN",
  HKG: "HK",
  CHN: "CN",
  JPN: "JP",
  KOR: "KR",
  TWN: "TW",
  PHL: "PH",
  IND: "IN",
  ARE: "AE",
  GBR: "GB",
  DEU: "DE",
  NLD: "NL",
  FRA: "FR",
  BEL: "BE",
  USA: "US",
  AUS: "AU",
  NZL: "NZ",
};

export function parseKestrel(response: KestrelTrackResponse): ParsedEvent[] {
  const out: ParsedEvent[] = [];
  for (const item of response.data ?? []) {
    for (const cp of item.checkpoints ?? []) {
      const iso3 = cp.place?.country_iso3?.toUpperCase() ?? null;
      const country = iso3 ? (ISO3_TO_ISO2[iso3] ?? null) : null;
      const city = cp.place?.city ?? null;
      const zone = resolveZone(country, city);
      const epoch = zonedWallTimeToEpoch(parseNaiveLocal(cp.local_time), zone.timeZone);
      out.push({
        carrier: "kestrel",
        trackingNumber: item.tracking_id.trim().toUpperCase(),
        rawCode: `${cp.stage}/${cp.detail}`,
        carrierEventId: null,
        occurredAt: new Date(epoch).toISOString(),
        utcOffsetMinutes: offsetMinutesAt(epoch, zone.timeZone),
        timeZone: zone.timeZone,
        timeZoneGuessed: zone.guessed,
        location: { city, country },
        description: cp.message,
      });
    }
  }
  return out;
}
