/**
 * The canonical status model. Every carrier vocabulary is mapped onto these
 * eight values; nothing downstream (storage, webhooks, UI) ever sees a raw
 * carrier code as a status.
 */
export const STATUSES = [
  "label_created",
  "picked_up",
  "in_transit",
  "customs_hold",
  "out_for_delivery",
  "delivered",
  "exception",
  "returned",
] as const;

export type Status = (typeof STATUSES)[number];

export function isStatus(value: unknown): value is Status {
  return typeof value === "string" && (STATUSES as readonly string[]).includes(value);
}

/** Terminal statuses stop polling and are sticky against later "progress" scans. */
export const TERMINAL_STATUSES: ReadonlySet<Status> = new Set(["delivered", "returned"]);

/** Statuses an operator should look at. */
export const ATTENTION_STATUSES: ReadonlySet<Status> = new Set(["exception", "customs_hold"]);

/**
 * Ordinal used only to break ties between events that carry the exact same
 * timestamp (carriers often batch-scan several events at one instant).
 * A higher rank wins the tie.
 */
export const STATUS_RANK: Record<Status, number> = {
  label_created: 0,
  picked_up: 1,
  in_transit: 2,
  customs_hold: 3,
  out_for_delivery: 4,
  exception: 5,
  delivered: 6,
  returned: 7,
};

export const STATUS_LABEL: Record<Status, string> = {
  label_created: "Label created",
  picked_up: "Picked up",
  in_transit: "In transit",
  customs_hold: "Held at customs",
  out_for_delivery: "Out for delivery",
  delivered: "Delivered",
  exception: "Delivery exception",
  returned: "Returned to sender",
};
