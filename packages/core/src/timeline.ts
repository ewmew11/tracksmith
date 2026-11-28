import { STATUS_RANK, type Status } from "./status.ts";
import type { CanonicalEvent } from "./types.ts";

/** Total order: instant, then status rank (unmapped first), then key. */
export function compareEvents(a: CanonicalEvent, b: CanonicalEvent): number {
  if (a.occurredAt !== b.occurredAt) return a.occurredAt < b.occurredAt ? -1 : 1;
  const ra = a.status ? STATUS_RANK[a.status] : -1;
  const rb = b.status ? STATUS_RANK[b.status] : -1;
  if (ra !== rb) return ra - rb;
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

export interface MergeResult {
  events: CanonicalEvent[];
  added: CanonicalEvent[];
}

/**
 * Merge incoming events into a known set. Duplicates (same key) are dropped,
 * first write wins. Arrival order is irrelevant: the result is always sorted
 * by `compareEvents`.
 */
export function mergeEvents(existing: CanonicalEvent[], incoming: CanonicalEvent[]): MergeResult {
  const byKey = new Map(existing.map((e) => [e.key, e]));
  const added: CanonicalEvent[] = [];
  for (const e of incoming) {
    if (byKey.has(e.key)) continue;
    byKey.set(e.key, e);
    added.push(e);
  }
  return { events: [...byKey.values()].sort(compareEvents), added: added.sort(compareEvents) };
}

const PROGRESS: ReadonlySet<Status> = new Set([
  "label_created",
  "picked_up",
  "in_transit",
  "customs_hold",
  "out_for_delivery",
]);

/**
 * Status transition rule applied while walking events in time order:
 * - `returned` is absorbing (a later "delivered" is the parcel reaching the shipper).
 * - after `delivered`, progress scans are ignored (late or mis-scans);
 *   only `exception` or `returned` can follow.
 * - otherwise the latest event wins.
 */
export function nextStatus(
  current: Status | null,
  incoming: Status,
  terminalSeen: Status | null,
): Status {
  if (terminalSeen === "returned") return "returned";
  if (terminalSeen === "delivered" && PROGRESS.has(incoming)) return current ?? "delivered";
  return incoming;
}

export interface ShipmentSummary {
  status: Status | null;
  lastEventAt: string | null;
  firstEventAt: string | null;
  pickedUpAt: string | null;
  holdSince: string | null;
  outForDeliveryAt: string | null;
  deliveredAt: string | null;
  unmappedCount: number;
}

const AFTER_PICKUP: ReadonlySet<Status> = new Set([
  "picked_up",
  "in_transit",
  "customs_hold",
  "out_for_delivery",
  "delivered",
]);

/** Derive the shipment's state from its full event history (any order). */
export function summarize(events: CanonicalEvent[]): ShipmentSummary {
  const sorted = [...events].sort(compareEvents);
  let status: Status | null = null;
  let terminal: Status | null = null;
  let pickedUpAt: string | null = null;
  let holdSince: string | null = null;
  let ofdAt: string | null = null;
  let deliveredAt: string | null = null;
  let unmapped = 0;
  for (const e of sorted) {
    if (!e.status) {
      unmapped++;
      continue;
    }
    const next = nextStatus(status, e.status, terminal);
    if (next !== status) {
      if (next === "customs_hold") holdSince = e.occurredAt;
      if (next === "out_for_delivery") ofdAt = e.occurredAt;
      if (next === "delivered") deliveredAt = e.occurredAt;
    }
    if (!pickedUpAt && AFTER_PICKUP.has(e.status)) pickedUpAt = e.occurredAt;
    status = next;
    if (next === "delivered" || next === "returned")
      terminal = terminal === "returned" ? terminal : next;
  }
  if (status !== "customs_hold") holdSince = null;
  if (status !== "out_for_delivery") ofdAt = null;
  if (status !== "delivered") deliveredAt = null;
  return {
    status,
    lastEventAt: sorted.at(-1)?.occurredAt ?? null,
    firstEventAt: sorted[0]?.occurredAt ?? null,
    pickedUpAt,
    holdSince,
    outForDeliveryAt: ofdAt,
    deliveredAt,
    unmappedCount: unmapped,
  };
}
