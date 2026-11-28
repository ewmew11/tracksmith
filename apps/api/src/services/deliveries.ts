import type { CanonicalEvent, Eta, Status } from "@tracksmith/core";
import type { ISql, Sql } from "../db/index.ts";
import type { ShipmentRow } from "./ingest.ts";

export const STATUS_CHANGED = "shipment.status_changed";
export const DEFAULT_MAX_ATTEMPTS = 8;

export interface StatusChangedPayload {
  id: string;
  type: typeof STATUS_CHANGED;
  created_at: string;
  data: {
    shipment: {
      id: number;
      carrier: string;
      tracking_number: string;
      reference: string | null;
      status: Status;
      previous_status: Status | null;
      /** Monotonic per shipment. Receivers should ignore payloads with a lower version than seen. */
      version: number;
      eta: { earliest: string | null; latest: string | null; confidence: Eta["confidence"] };
    };
    event: {
      occurred_at: string;
      description: string;
      city: string | null;
      country: string | null;
    } | null;
  };
}

export async function enqueueStatusChange(
  tx: ISql,
  args: {
    shipment: ShipmentRow;
    previousStatus: Status | null;
    eta: Eta;
    lastEvent: CanonicalEvent | null;
    now: Date;
  },
): Promise<number> {
  const { shipment, previousStatus, eta, lastEvent, now } = args;
  if (!shipment.status) return 0;
  const subs = await tx<{ id: number }[]>`
    select id from webhook_subscriptions
    where merchant_id = ${shipment.merchant_id} and active and ${STATUS_CHANGED} = any(event_types)`;
  if (subs.length === 0) return 0;

  const eventId = `evt_${shipment.id}_v${shipment.version}`;
  const payload: StatusChangedPayload = {
    id: eventId,
    type: STATUS_CHANGED,
    created_at: now.toISOString(),
    data: {
      shipment: {
        id: shipment.id,
        carrier: shipment.carrier,
        tracking_number: shipment.tracking_number,
        reference: shipment.reference,
        status: shipment.status,
        previous_status: previousStatus,
        version: shipment.version,
        eta: { earliest: eta.earliest, latest: eta.latest, confidence: eta.confidence },
      },
      event: lastEvent
        ? {
            occurred_at: lastEvent.occurredAt,
            description: lastEvent.description,
            city: lastEvent.location.city,
            country: lastEvent.location.country,
          }
        : null,
    },
  };
  const body = JSON.stringify(payload);
  const rows = subs.map((s) => ({
    subscription_id: s.id,
    shipment_id: shipment.id,
    event_id: eventId,
    event_type: STATUS_CHANGED,
    body,
    max_attempts: DEFAULT_MAX_ATTEMPTS,
    next_attempt_at: now.toISOString(),
    created_at: now.toISOString(),
  }));
  await tx`insert into webhook_deliveries ${tx(rows)}`;
  return rows.length;
}

export class ReplayError extends Error {
  constructor(
    message: string,
    readonly code: "not_found" | "in_progress",
  ) {
    super(message);
  }
}

/**
 * Manual replay: a new delivery row with the same event id and the exact same
 * body, linked to the original via `replay_of`. The original's log is never
 * rewritten. Receivers see the same `id` and can dedupe.
 */
export async function replayDelivery(sql: Sql, id: number, now: Date): Promise<number> {
  return sql.begin(async (tx) => {
    const [orig] = await tx<{ status: string }[]>`
      select status from webhook_deliveries where id = ${id} for update`;
    if (!orig) throw new ReplayError("delivery not found", "not_found");
    if (orig.status === "pending" || orig.status === "in_flight") {
      throw new ReplayError("delivery is still being attempted", "in_progress");
    }
    const [row] = await tx<{ id: number }[]>`
      insert into webhook_deliveries
        (subscription_id, shipment_id, event_id, event_type, body, max_attempts, next_attempt_at, created_at, replay_of)
      select subscription_id, shipment_id, event_id, event_type, body, max_attempts,
             ${now.toISOString()}::timestamptz, ${now.toISOString()}::timestamptz, id
      from webhook_deliveries where id = ${id}
      returning id`;
    if (!row) throw new ReplayError("delivery not found", "not_found");
    return row.id;
  });
}
