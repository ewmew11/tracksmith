import { type BackoffOptions, backoffMs, type Status, TokenBucket } from "@tracksmith/core";
import type { PollingAdapter } from "../carriers/adapter.ts";
import type { Sql } from "../db/index.ts";
import { ingestEvents } from "../services/ingest.ts";

/** Base poll interval by current status. Terminal statuses are never polled. */
export const POLL_INTERVAL_MS: Record<Exclude<Status, "delivered" | "returned"> | "none", number> =
  {
    none: 30 * 60_000,
    label_created: 3 * 3600_000,
    picked_up: 2 * 3600_000,
    in_transit: 2 * 3600_000,
    customs_hold: 4 * 3600_000,
    out_for_delivery: 30 * 60_000,
    exception: 6 * 3600_000,
  };

export interface PollerOptions {
  sql: Sql;
  adapters: PollingAdapter[];
  now?: () => Date;
  intervalScale?: number;
  backoff?: BackoffOptions;
  /** How long a claimed shipment is hidden from other pollers while its request is in flight. */
  leaseMs?: number;
  log?: (msg: string) => void;
}

export interface PollStats {
  requests: number;
  shipments: number;
  eventsAdded: number;
  failures: number;
  rateLimited: number;
}

interface Claimed {
  id: number;
  tracking_number: string;
  status: Status | null;
  poll_failures: number;
}

/**
 * Polling scheduler.
 *
 * - Due shipments are claimed with FOR UPDATE SKIP LOCKED and their
 *   next_poll_at pushed out by a lease, so several API processes can poll
 *   without double-fetching.
 * - Each carrier has a token bucket sized to its published limit. One token
 *   is one HTTP request (Kestrel batches 20 ids, Meridian 1).
 * - A 429 pauses the whole carrier for Retry-After (or a backoff); other
 *   failures push only the affected shipments out with exponential backoff.
 */
export class Poller {
  private readonly buckets = new Map<string, TokenBucket>();
  private readonly pausedUntil = new Map<string, number>();
  private readonly carrierFailures = new Map<string, number>();
  private readonly now: () => Date;
  private readonly scale: number;
  private readonly backoff: BackoffOptions;
  private readonly leaseMs: number;
  private readonly log: (msg: string) => void;

  constructor(private readonly opts: PollerOptions) {
    this.now = opts.now ?? (() => new Date());
    this.scale = opts.intervalScale ?? 1;
    this.backoff = opts.backoff ?? { baseMs: 60_000, maxMs: 6 * 3600_000, jitter: "equal" };
    this.leaseMs = opts.leaseMs ?? 5 * 60_000;
    this.log = opts.log ?? (() => {});
    const t = this.now().getTime();
    for (const a of opts.adapters) {
      this.buckets.set(a.carrier, new TokenBucket(a.rateLimit.capacity, a.rateLimit.perSecond, t));
    }
  }

  nextPollDelay(status: Status | null): number | null {
    if (status === "delivered" || status === "returned") return null;
    return Math.round(POLL_INTERVAL_MS[status ?? "none"] * this.scale);
  }

  isPaused(carrier: string): boolean {
    return (this.pausedUntil.get(carrier) ?? 0) > this.now().getTime();
  }

  async tick(): Promise<PollStats> {
    const stats: PollStats = {
      requests: 0,
      shipments: 0,
      eventsAdded: 0,
      failures: 0,
      rateLimited: 0,
    };
    await Promise.all(this.opts.adapters.map((a) => this.tickCarrier(a, stats)));
    return stats;
  }

  private async claim(adapter: PollingAdapter, now: Date): Promise<Claimed[]> {
    const { sql } = this.opts;
    const leaseUntil = new Date(now.getTime() + this.leaseMs).toISOString();
    return sql<Claimed[]>`
      with due as (
        select id from shipments
        where carrier = ${adapter.carrier} and next_poll_at <= ${now.toISOString()}::timestamptz
        order by next_poll_at
        limit ${adapter.maxBatch}
        for update skip locked
      )
      update shipments s set next_poll_at = ${leaseUntil}::timestamptz
      from due where s.id = due.id
      returning s.id, s.tracking_number, s.status, s.poll_failures`;
  }

  private async tickCarrier(adapter: PollingAdapter, stats: PollStats): Promise<void> {
    const bucket = this.buckets.get(adapter.carrier);
    if (!bucket) return;
    while (!this.isPaused(adapter.carrier)) {
      const now = this.now();
      if (bucket.available(now.getTime()) < 1) {
        stats.rateLimited++;
        return;
      }
      const claimed = await this.claim(adapter, now);
      if (claimed.length === 0) return;
      bucket.tryTake(now.getTime());
      stats.requests++;
      const result = await adapter.poll(claimed.map((c) => c.tracking_number));
      if (!result.ok) {
        stats.failures++;
        await this.onFailure(
          adapter.carrier,
          claimed,
          result.error,
          result.retryAfterMs,
          result.status,
        );
        return;
      }
      this.carrierFailures.set(adapter.carrier, 0);
      for (const c of claimed) {
        stats.shipments++;
        if (result.notFound.includes(c.tracking_number)) {
          await this.reschedule(c, "carrier does not know this tracking number yet", true);
          continue;
        }
        const ingest = await ingestEvents(
          this.opts.sql,
          c.id,
          result.events.get(c.tracking_number) ?? [],
          this.now(),
        );
        stats.eventsAdded += ingest.added;
        await this.reschedule({ ...c, status: ingest.status }, null, false);
      }
    }
  }

  private async reschedule(c: Claimed, error: string | null, failed: boolean): Promise<void> {
    const now = this.now().getTime();
    const failures = failed ? c.poll_failures + 1 : 0;
    const delay = failed ? backoffMs(failures, this.backoff) : this.nextPollDelay(c.status);
    const next = delay === null ? null : new Date(now + delay).toISOString();
    await this.opts.sql`
      update shipments set next_poll_at = ${next}::timestamptz, poll_failures = ${failures},
        last_poll_error = ${error}
      where id = ${c.id}`;
  }

  private async onFailure(
    carrier: string,
    claimed: Claimed[],
    error: string,
    retryAfter: number | null,
    status: number | null,
  ): Promise<void> {
    const n = (this.carrierFailures.get(carrier) ?? 0) + 1;
    this.carrierFailures.set(carrier, n);
    if (status === 429) {
      const pause = retryAfter ?? backoffMs(n, { ...this.backoff, baseMs: 1000 });
      this.pausedUntil.set(carrier, this.now().getTime() + pause);
      this.log(`${carrier}: rate limited, pausing ${pause} ms`);
      // Not the shipments' fault: retry them as soon as the pause ends.
      const at = new Date(this.now().getTime() + pause).toISOString();
      await this.opts.sql`
        update shipments set next_poll_at = ${at}::timestamptz, last_poll_error = ${error}
        where id = any(${claimed.map((c) => c.id)}::bigint[])`;
      return;
    }
    this.log(`${carrier}: poll failed (${error})`);
    for (const c of claimed) await this.reschedule(c, error, true);
  }
}
