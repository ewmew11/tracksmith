import {
  type CanonicalEvent,
  estimateEta,
  isStatus,
  type Status,
  summarize,
  TERMINAL_STATUSES,
} from "@tracksmith/core";
import type { Sql } from "../db/index.ts";
import { enqueueStatusChange } from "./deliveries.ts";

export interface ShipmentRow {
  id: number;
  merchant_id: number;
  carrier: string;
  tracking_number: string;
  origin_country: string;
  dest_country: string;
  reference: string | null;
  status: Status | null;
  version: number;
  last_event_at: Date | null;
}

interface EventRow {
  event_key: string;
  status: string | null;
  raw_code: string;
  occurred_at: Date;
  utc_offset_minutes: number | null;
  time_zone: string | null;
  time_zone_guessed: boolean;
  city: string | null;
  country: string | null;
  description: string;
}

export function rowToEvent(r: EventRow, carrier: string, trackingNumber: string): CanonicalEvent {
  return {
    carrier: carrier as CanonicalEvent["carrier"],
    trackingNumber,
    key: r.event_key,
    status: isStatus(r.status) ? r.status : null,
    rawCode: r.raw_code,
    occurredAt: r.occurred_at.toISOString(),
    utcOffsetMinutes: r.utc_offset_minutes,
    timeZone: r.time_zone,
    timeZoneGuessed: r.time_zone_guessed,
    location: { city: r.city, country: r.country },
    description: r.description,
  };
}

export interface IngestResult {
  added: number;
  previousStatus: Status | null;
  status: Status | null;
  statusChanged: boolean;
}

/**
 * Store new events for one shipment and recompute its state.
 *
 * The shipment row is locked for the duration, so concurrent ingests for the
 * same shipment (a poll racing a push, two pushes) serialise. Events are
 * inserted with ON CONFLICT DO NOTHING on (shipment_id, event_key); the
 * status is then derived from the *full* stored history, never from the
 * incoming batch alone, which is what makes out-of-order arrival safe.
 * A status change enqueues outbound webhooks in the same transaction.
 */
export async function ingestEvents(
  sql: Sql,
  shipmentId: number,
  events: CanonicalEvent[],
  now: Date,
): Promise<IngestResult> {
  return sql.begin(async (tx) => {
    const [shipment] = await tx<
      ShipmentRow[]
    >`select * from shipments where id = ${shipmentId} for update`;
    if (!shipment) throw new Error(`shipment ${shipmentId} not found`);
    const previousStatus = shipment.status;

    let added = 0;
    if (events.length > 0) {
      const rows = events.map((e) => ({
        shipment_id: shipmentId,
        event_key: e.key,
        status: e.status,
        raw_code: e.rawCode,
        occurred_at: e.occurredAt,
        utc_offset_minutes: e.utcOffsetMinutes,
        time_zone: e.timeZone,
        time_zone_guessed: e.timeZoneGuessed,
        city: e.location.city,
        country: e.location.country,
        description: e.description,
      }));
      const inserted = await tx`
        insert into tracking_events ${tx(rows)}
        on conflict (shipment_id, event_key) do nothing
        returning id`;
      added = inserted.length;
    }
    if (added === 0) {
      return { added, previousStatus, status: previousStatus, statusChanged: false };
    }

    const stored = await tx<EventRow[]>`
      select * from tracking_events where shipment_id = ${shipmentId}`;
    const summary = summarize(
      stored.map((r) => rowToEvent(r, shipment.carrier, shipment.tracking_number)),
    );
    const eta = estimateEta({
      origin: shipment.origin_country,
      destination: shipment.dest_country,
      summary,
      now,
    });
    const statusChanged = summary.status !== previousStatus;
    const terminal = summary.status !== null && TERMINAL_STATUSES.has(summary.status);

    const [updated] = await tx<ShipmentRow[]>`
      update shipments set
        status = ${summary.status},
        version = version + ${statusChanged ? 1 : 0},
        last_event_at = ${summary.lastEventAt}::timestamptz,
        delivered_at = ${summary.deliveredAt}::timestamptz,
        eta_earliest = ${eta.earliest}::date,
        eta_latest = ${eta.latest}::date,
        eta_confidence = ${eta.confidence},
        eta_basis = ${eta.basis},
        next_poll_at = case when ${terminal} then null else next_poll_at end,
        updated_at = ${now.toISOString()}::timestamptz
      where id = ${shipmentId}
      returning *`;

    if (statusChanged && updated && summary.status) {
      const latest = summary.lastEventAt;
      const lastEvent = stored
        .filter((r) => r.occurred_at.toISOString() === latest)
        .map((r) => rowToEvent(r, shipment.carrier, shipment.tracking_number))
        .at(-1);
      await enqueueStatusChange(tx, {
        shipment: updated,
        previousStatus,
        eta,
        lastEvent: lastEvent ?? null,
        now,
      });
    }
    return { added, previousStatus, status: summary.status, statusChanged };
  });
}
