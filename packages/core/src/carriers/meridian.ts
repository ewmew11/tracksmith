import type { Status } from "../status.ts";
import type { ParsedEvent } from "../types.ts";

/**
 * Meridian Post (mock carrier). Polled one item at a time; responds with a
 * pipe-delimited text trace, newest line first:
 *
 *   # MERIDIAN TRACE v1
 *   # ITEM MP000123456TH
 *   20261102|0815|+0900|DLV|DELIVERED TO ADDRESSEE|OSAKA|JP
 *
 * Offsets are explicit. Upper-case free text. No event ids.
 */
export const MERIDIAN_CODES: Record<string, Status> = {
  EDI: "label_created",
  PCK: "picked_up",
  ACC: "picked_up",
  TRN: "in_transit",
  XPT: "in_transit",
  IMP: "in_transit",
  CHD: "customs_hold",
  CRL: "in_transit",
  WDL: "out_for_delivery",
  DLV: "delivered",
  NDL: "exception",
  RTN: "returned",
};

function titleCase(s: string): string {
  return s.toLowerCase().replace(/\b([a-z])/g, (c) => c.toUpperCase());
}

export function parseMeridian(body: string): ParsedEvent[] {
  const lines = body.split(/\r?\n/);
  let item: string | null = null;
  const out: ParsedEvent[] = [];
  for (const [i, raw] of lines.entries()) {
    const line = raw.trim();
    if (line === "") continue;
    if (line.startsWith("#")) {
      const m = /^#\s*ITEM\s+(\S+)/.exec(line);
      if (m?.[1]) item = m[1].toUpperCase();
      continue;
    }
    if (!item) throw new Error("Meridian trace has events before ITEM header");
    const fields = line.split("|");
    if (fields.length !== 7) throw new Error(`Meridian line ${i + 1}: expected 7 fields`);
    const [date, time, offset, code, desc, city, country] = fields as [
      string,
      string,
      string,
      string,
      string,
      string,
      string,
    ];
    const dm = /^(\d{4})(\d{2})(\d{2})$/.exec(date);
    const tm = /^(\d{2})(\d{2})$/.exec(time);
    const om = /^([+-])(\d{2})(\d{2})$/.exec(offset);
    if (!dm || !tm || !om) throw new Error(`Meridian line ${i + 1}: bad date/time/offset`);
    const offsetMinutes = (om[1] === "-" ? -1 : 1) * (Number(om[2]) * 60 + Number(om[3]));
    const wallAsUtc = Date.UTC(
      Number(dm[1]),
      Number(dm[2]) - 1,
      Number(dm[3]),
      Number(tm[1]),
      Number(tm[2]),
    );
    out.push({
      carrier: "meridian",
      trackingNumber: item,
      rawCode: code,
      carrierEventId: null,
      occurredAt: new Date(wallAsUtc - offsetMinutes * 60_000).toISOString(),
      utcOffsetMinutes: offsetMinutes,
      timeZone: null,
      timeZoneGuessed: false,
      location: { city: city ? titleCase(city) : null, country: country || null },
      description: titleCase(desc),
    });
  }
  return out;
}
