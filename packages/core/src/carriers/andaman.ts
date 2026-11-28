import type { Status } from "../status.ts";
import type { ParsedEvent } from "../types.ts";

/**
 * Andaman Parcel (mock carrier). Pushes webhook notifications; each
 * notification can carry several parcels and re-sends events it is not sure
 * were acknowledged, so duplicates are normal. Timestamps are ISO 8601 with
 * an explicit offset. Events carry a carrier-assigned `event_id`.
 */
export interface AndamanNotification {
  notification_id: string;
  sent_at: string;
  parcels: Array<{
    awb: string;
    events: Array<{
      event_id: string;
      code: string;
      ts: string;
      facility: { name?: string; city?: string | null; country?: string | null } | null;
      remark: string;
    }>;
  }>;
}

export const ANDAMAN_CODES: Record<string, Status> = {
  MAN: "label_created",
  ACP: "picked_up",
  DEP: "in_transit",
  ARR: "in_transit",
  TRF: "in_transit",
  "CUS-H": "customs_hold",
  "CUS-R": "in_transit",
  OFD: "out_for_delivery",
  DLV: "delivered",
  ATT: "exception",
  DMG: "exception",
  ADR: "exception",
  RTS: "returned",
};

const OFFSET_RE = /([+-])(\d{2}):?(\d{2})$|Z$/;

function offsetOf(ts: string): number | null {
  const m = OFFSET_RE.exec(ts);
  if (!m) return null;
  if (m[0] === "Z") return 0;
  const sign = m[1] === "-" ? -1 : 1;
  return sign * (Number(m[2]) * 60 + Number(m[3]));
}

export function parseAndaman(payload: AndamanNotification): ParsedEvent[] {
  const out: ParsedEvent[] = [];
  for (const parcel of payload.parcels ?? []) {
    for (const ev of parcel.events ?? []) {
      const offset = offsetOf(ev.ts);
      if (offset === null) throw new Error(`Andaman timestamp without offset: ${ev.ts}`);
      const epoch = Date.parse(ev.ts);
      if (Number.isNaN(epoch)) throw new Error(`Andaman timestamp unparseable: ${ev.ts}`);
      out.push({
        carrier: "andaman",
        trackingNumber: parcel.awb.trim().toUpperCase(),
        rawCode: ev.code,
        carrierEventId: ev.event_id,
        occurredAt: new Date(epoch).toISOString(),
        utcOffsetMinutes: offset,
        timeZone: null,
        timeZoneGuessed: false,
        location: {
          city: ev.facility?.city ?? null,
          country: ev.facility?.country?.toUpperCase() ?? null,
        },
        description: ev.remark,
      });
    }
  }
  return out;
}
