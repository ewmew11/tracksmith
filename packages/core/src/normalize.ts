import { mapStatus, parseRaw, type RawPayloads } from "./carriers/index.ts";
import type { CanonicalEvent, CarrierCode, ParsedEvent } from "./types.ts";

/**
 * Identity of an event for dedupe. If the carrier gives us an id we trust it;
 * otherwise the identity is (code, instant, place). The description is
 * deliberately excluded: carriers re-word remarks between polls.
 */
export function eventKey(e: ParsedEvent): string {
  if (e.carrierEventId) return `id:${e.carrierEventId}`;
  const place = `${e.location.country ?? ""}/${(e.location.city ?? "").toUpperCase()}`;
  return `h:${e.rawCode}|${e.occurredAt}|${place}`;
}

export function toCanonical(e: ParsedEvent): CanonicalEvent {
  const { carrierEventId: _omit, ...rest } = e;
  return { ...rest, key: eventKey(e), status: mapStatus(e.carrier, e.rawCode) };
}

/** Parse a raw carrier payload and map it onto the canonical model. */
export function normalize<C extends CarrierCode>(
  carrier: C,
  raw: RawPayloads[C],
): CanonicalEvent[] {
  return parseRaw(carrier, raw).map(toCanonical);
}
