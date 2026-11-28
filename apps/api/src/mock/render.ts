import { offsetMinutesAt, resolveZone, wallTimeIn } from "@tracksmith/core";
import type { StepKind } from "./scenarios.ts";

/**
 * MOCK CARRIERS. Render a scenario step in each carrier's native vocabulary
 * and timestamp format, so the adapters exercise the same parsers as the
 * recorded fixtures do.
 */
export interface RenderedStep {
  kind: StepKind;
  key: string;
  at: Date;
  city: string;
  country: string;
}

const pad = (n: number, w = 2) => String(Math.abs(n)).padStart(w, "0");

function zoneOf(city: string, country: string) {
  return resolveZone(country, city).timeZone;
}

function offsetString(minutes: number, colon: boolean): string {
  const sign = minutes < 0 ? "-" : "+";
  const h = pad(Math.trunc(Math.abs(minutes) / 60));
  const m = pad(Math.abs(minutes) % 60);
  return colon ? `${sign}${h}:${m}` : `${sign}${h}${m}`;
}

const DESCRIPTIONS: Record<StepKind, string> = {
  info: "Shipment information received",
  pickup: "Picked up from shipper",
  depart_origin: "Departed origin gateway",
  arrive_dest: "Arrived at destination gateway",
  customs_hold: "Held by customs: awaiting duties payment",
  customs_release: "Released by customs",
  sorted: "Arrived at delivery station",
  out_for_delivery: "Out for delivery",
  delivered: "Delivered",
  attempt_failed: "Delivery attempted: recipient not available",
  returned: "Returning to sender",
  weather_delay: "Linehaul delayed by weather",
  damaged: "Parcel damaged in transit; under investigation",
};

const ANDAMAN: Record<StepKind, string> = {
  info: "MAN",
  pickup: "ACP",
  depart_origin: "DEP",
  arrive_dest: "ARR",
  customs_hold: "CUS-H",
  customs_release: "CUS-R",
  sorted: "TRF",
  out_for_delivery: "OFD",
  delivered: "DLV",
  attempt_failed: "ATT",
  returned: "RTS",
  weather_delay: "WXD",
  damaged: "DMG",
};

const KESTREL: Record<StepKind, [string, string]> = {
  info: ["INFO_RECEIVED", "EDI"],
  pickup: ["COLLECTED", "PICKUP"],
  depart_origin: ["LINEHAUL", "DEPARTED"],
  arrive_dest: ["LINEHAUL", "ARRIVED"],
  customs_hold: ["CLEARANCE", "HELD"],
  customs_release: ["CLEARANCE", "CLEARED"],
  sorted: ["LAST_MILE", "SORTED"],
  out_for_delivery: ["LAST_MILE", "WITH_COURIER"],
  delivered: ["COMPLETE", "SIGNED"],
  attempt_failed: ["ISSUE", "NO_ACCESS"],
  returned: ["COMPLETE", "RETURNED"],
  weather_delay: ["ADVISORY", "WEATHER"],
  damaged: ["ISSUE", "DAMAGED"],
};

const MERIDIAN: Record<StepKind, string> = {
  info: "EDI",
  pickup: "PCK",
  depart_origin: "XPT",
  arrive_dest: "IMP",
  customs_hold: "CHD",
  customs_release: "CRL",
  sorted: "TRN",
  out_for_delivery: "WDL",
  delivered: "DLV",
  attempt_failed: "NDL",
  returned: "RTN",
  weather_delay: "DLY",
  damaged: "NDL",
};

const ISO3: Record<string, string> = {
  TH: "THA",
  JP: "JPN",
  SG: "SGP",
  US: "USA",
  DE: "DEU",
  GB: "GBR",
  AU: "AUS",
  HK: "HKG",
  MY: "MYS",
};

export function andamanEvent(step: RenderedStep) {
  const zone = zoneOf(step.city, step.country);
  const t = step.at.getTime();
  const w = wallTimeIn(t, zone);
  const ts = `${w.year}-${pad(w.month)}-${pad(w.day)}T${pad(w.hour)}:${pad(w.minute)}:${pad(w.second)}${offsetString(offsetMinutesAt(t, zone), true)}`;
  return {
    event_id: `evt_${step.key}`,
    code: ANDAMAN[step.kind],
    ts,
    facility: { name: `${step.city} facility`, city: step.city, country: step.country },
    remark: DESCRIPTIONS[step.kind],
  };
}

export function kestrelCheckpoint(step: RenderedStep) {
  const zone = zoneOf(step.city, step.country);
  const w = wallTimeIn(step.at.getTime(), zone);
  const [stage, detail] = KESTREL[step.kind];
  return {
    stage,
    detail,
    local_time: `${w.year}-${pad(w.month)}-${pad(w.day)} ${pad(w.hour)}:${pad(w.minute)}`,
    place: { city: step.city, country_iso3: ISO3[step.country] ?? null },
    message: DESCRIPTIONS[step.kind],
  };
}

export function meridianLine(step: RenderedStep): string {
  const zone = zoneOf(step.city, step.country);
  const t = step.at.getTime();
  const w = wallTimeIn(t, zone);
  return [
    `${w.year}${pad(w.month)}${pad(w.day)}`,
    `${pad(w.hour)}${pad(w.minute)}`,
    offsetString(offsetMinutesAt(t, zone), false),
    MERIDIAN[step.kind],
    DESCRIPTIONS[step.kind].toUpperCase().replace(/:/g, " -"),
    step.city.toUpperCase(),
    step.country,
  ].join("|");
}
