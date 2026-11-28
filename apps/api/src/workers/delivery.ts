import { type BackoffOptions, backoffMs } from "@tracksmith/core";
import { SIGNATURE_HEADER, signPayload } from "@tracksmith/core/signing";
import type { ISql, Sql } from "../db/index.ts";

export interface DeliveryWorkerOptions {
  sql: Sql;
  fetch?: typeof fetch;
  now?: () => Date;
  batchSize?: number;
  /** A claimed row is invisible to other workers for this long. */
  leaseMs?: number;
  timeoutMs?: number;
  backoff?: BackoffOptions;
}

export interface DeliveryStats {
  claimed: number;
  succeeded: number;
  retrying: number;
  dead: number;
}

interface ClaimedDelivery {
  id: number;
  event_id: string;
  event_type: string;
  body: string;
  attempts: number;
  max_attempts: number;
  url: string;
  secret: string;
}

export const DEFAULT_DELIVERY_BACKOFF: BackoffOptions = {
  baseMs: 30_000,
  maxMs: 6 * 3600_000,
  jitter: "equal",
};

/**
 * Claim due deliveries. `FOR UPDATE SKIP LOCKED` lets any number of workers
 * run this concurrently without handing the same row to two of them; the
 * lease (`locked_until`) recovers rows whose worker died mid-attempt.
 * Delivery is therefore at-least-once.
 */
export async function claimDeliveries(
  sql: ISql,
  now: Date,
  limit: number,
  leaseMs: number,
): Promise<ClaimedDelivery[]> {
  const nowIso = now.toISOString();
  const lease = new Date(now.getTime() + leaseMs).toISOString();
  return sql<ClaimedDelivery[]>`
    with due as (
      select id from webhook_deliveries
      where (status = 'pending' and next_attempt_at <= ${nowIso}::timestamptz)
         or (status = 'in_flight' and locked_until < ${nowIso}::timestamptz)
      order by next_attempt_at, id
      limit ${limit}
      for update skip locked
    )
    update webhook_deliveries d
    set status = 'in_flight', attempts = d.attempts + 1, locked_until = ${lease}::timestamptz
    from due, webhook_subscriptions s
    where d.id = due.id and s.id = d.subscription_id
    returning d.id, d.event_id, d.event_type, d.body, d.attempts, d.max_attempts, s.url, s.secret`;
}

export async function deliverDue(opts: DeliveryWorkerOptions): Promise<DeliveryStats> {
  const { sql } = opts;
  const now = opts.now ?? (() => new Date());
  const doFetch = opts.fetch ?? fetch;
  const backoff = opts.backoff ?? DEFAULT_DELIVERY_BACKOFF;
  const claimed = await claimDeliveries(sql, now(), opts.batchSize ?? 20, opts.leaseMs ?? 60_000);
  const stats: DeliveryStats = { claimed: claimed.length, succeeded: 0, retrying: 0, dead: 0 };

  await Promise.all(
    claimed.map(async (d) => {
      const started = now();
      let statusCode: number | null = null;
      let error: string | null = null;
      let responseBody: string | null = null;
      try {
        const ts = Math.floor(started.getTime() / 1000);
        const res = await doFetch(d.url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "user-agent": "Tracksmith-Webhooks/0.1",
            [SIGNATURE_HEADER]: signPayload(d.secret, d.body, ts),
            "Tracksmith-Event-Id": d.event_id,
            "Tracksmith-Event-Type": d.event_type,
            "Tracksmith-Delivery-Attempt": String(d.attempts),
          },
          body: d.body,
          redirect: "manual",
          signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
        });
        statusCode = res.status;
        responseBody = (await res.text()).slice(0, 500);
        if (!res.ok) error = `HTTP ${res.status}`;
      } catch (err) {
        error = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
      }
      const finished = now();
      const ok = error === null;
      // 410 Gone is the receiver telling us to stop.
      const giveUp = !ok && (d.attempts >= d.max_attempts || statusCode === 410);
      const next = new Date(finished.getTime() + backoffMs(d.attempts, backoff)).toISOString();

      await sql.begin(async (tx) => {
        await tx`
          insert into webhook_attempts (delivery_id, attempt_no, started_at, duration_ms, status_code, error, response_body)
          values (${d.id}, ${d.attempts}, ${started.toISOString()}::timestamptz,
                  ${Math.max(0, finished.getTime() - started.getTime())}, ${statusCode}, ${error}, ${responseBody})`;
        // Guard on attempts so a worker whose lease expired cannot overwrite a newer attempt.
        await tx`
          update webhook_deliveries set
            status = ${ok ? "succeeded" : giveUp ? "dead" : "pending"},
            next_attempt_at = case when ${ok || giveUp} then next_attempt_at else ${next}::timestamptz end,
            completed_at = case when ${ok || giveUp} then ${finished.toISOString()}::timestamptz else null end,
            locked_until = null,
            last_status_code = ${statusCode},
            last_error = ${error}
          where id = ${d.id} and attempts = ${d.attempts}`;
      });
      if (ok) stats.succeeded++;
      else if (giveUp) stats.dead++;
      else stats.retrying++;
    }),
  );
  return stats;
}
