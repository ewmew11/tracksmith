import type { Status } from "./status.ts";

export type CarrierCode = "andaman" | "kestrel" | "meridian";

export interface Location {
  city: string | null;
  /** ISO 3166-1 alpha-2, upper case. */
  country: string | null;
}

/**
 * A carrier event after parsing, before status mapping. Parsers are the only
 * code that understands a carrier's wire format; they produce this shape.
 */
export interface ParsedEvent {
  carrier: CarrierCode;
  trackingNumber: string;
  /** The carrier's own status code, kept verbatim for audit. */
  rawCode: string;
  /** Carrier-supplied event id when the carrier has one. */
  carrierEventId: string | null;
  /** Instant in UTC, ISO 8601 with Z. */
  occurredAt: string;
  /** UTC offset at the event location, in minutes, when known. */
  utcOffsetMinutes: number | null;
  /** IANA zone used to interpret a local timestamp, when one was needed. */
  timeZone: string | null;
  /** True when the zone had to be guessed (e.g. unknown city in a multi-zone country). */
  timeZoneGuessed: boolean;
  location: Location;
  description: string;
}

export interface CanonicalEvent extends Omit<ParsedEvent, "carrierEventId"> {
  /** Stable identity used for dedupe; see `eventKey`. */
  key: string;
  /** Null when the raw code is unknown to our mapping table. */
  status: Status | null;
}

export interface CarrierProfile {
  code: CarrierCode;
  name: string;
  mode: "poll" | "push";
}
