import type { Status } from "../status.ts";
import type { CarrierCode, CarrierProfile, ParsedEvent } from "../types.ts";
import { ANDAMAN_CODES, type AndamanNotification, parseAndaman } from "./andaman.ts";
import { type KestrelTrackResponse, kestrelStatus, parseKestrel } from "./kestrel.ts";
import { MERIDIAN_CODES, parseMeridian } from "./meridian.ts";

export type { AndamanNotification } from "./andaman.ts";
export type { KestrelTrackResponse } from "./kestrel.ts";

export const CARRIERS: Record<CarrierCode, CarrierProfile> = {
  andaman: { code: "andaman", name: "Andaman Parcel (mock)", mode: "push" },
  kestrel: { code: "kestrel", name: "Kestrel Freight (mock)", mode: "poll" },
  meridian: { code: "meridian", name: "Meridian Post (mock)", mode: "poll" },
};

export const CARRIER_CODES = Object.keys(CARRIERS) as CarrierCode[];

export function isCarrierCode(v: unknown): v is CarrierCode {
  return typeof v === "string" && v in CARRIERS;
}

/** Raw payload type per carrier. */
export interface RawPayloads {
  andaman: AndamanNotification;
  kestrel: KestrelTrackResponse;
  meridian: string;
}

export function parseRaw<C extends CarrierCode>(carrier: C, raw: RawPayloads[C]): ParsedEvent[] {
  switch (carrier) {
    case "andaman":
      return parseAndaman(raw as AndamanNotification);
    case "kestrel":
      return parseKestrel(raw as KestrelTrackResponse);
    case "meridian":
      return parseMeridian(raw as string);
    default:
      throw new Error(`Unknown carrier ${carrier satisfies never}`);
  }
}

export function mapStatus(carrier: CarrierCode, rawCode: string): Status | null {
  switch (carrier) {
    case "andaman":
      return ANDAMAN_CODES[rawCode] ?? null;
    case "kestrel": {
      const [stage = "", detail = ""] = rawCode.split("/");
      return kestrelStatus(stage, detail);
    }
    case "meridian":
      return MERIDIAN_CODES[rawCode] ?? null;
  }
}
