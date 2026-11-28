import { CARRIERS, isCarrierCode, STATUS_LABEL, type Status } from "@tracksmith/core";

export function carrierName(code: string): string {
  return isCarrierCode(code) ? CARRIERS[code].name : code;
}

export function statusLabel(s: Status | null): string {
  return s ? STATUS_LABEL[s] : "Awaiting carrier data";
}

export const iso = (d: Date | null) => (d ? d.toISOString() : null);
