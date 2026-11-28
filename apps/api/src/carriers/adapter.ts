import type { CanonicalEvent, CarrierCode } from "@tracksmith/core";

export type HttpClient = (input: Request | string | URL, init?: RequestInit) => Promise<Response>;

export type PollResult =
  | {
      ok: true;
      /** Events grouped by tracking number. Tracking numbers with no events map to []. */
      events: Map<string, CanonicalEvent[]>;
      notFound: string[];
    }
  | {
      ok: false;
      /** Retry later with backoff (429, 5xx, timeouts). */
      retryable: boolean;
      status: number | null;
      /** Carrier-requested pause (Retry-After), applies to the whole carrier. */
      retryAfterMs: number | null;
      error: string;
    };

/**
 * A polling carrier integration. Adapters own the wire protocol (URL shape,
 * batching, error codes); parsing and status mapping live in @tracksmith/core.
 */
export interface PollingAdapter {
  readonly carrier: CarrierCode;
  /** Max tracking numbers per request. */
  readonly maxBatch: number;
  /** Carrier's published rate limit, as a token bucket. */
  readonly rateLimit: { capacity: number; perSecond: number };
  poll(trackingNumbers: string[]): Promise<PollResult>;
}

export function retryAfterMs(res: Response): number | null {
  const h = res.headers.get("retry-after");
  if (!h) return null;
  if (/^\d+$/.test(h)) return Number(h) * 1000;
  const t = Date.parse(h);
  return Number.isNaN(t) ? null : Math.max(0, t - Date.now());
}

export function failureFrom(res: Response, body: string): PollResult {
  return {
    ok: false,
    retryable: res.status === 429 || res.status >= 500,
    status: res.status,
    retryAfterMs: res.status === 429 ? retryAfterMs(res) : null,
    error: `HTTP ${res.status}: ${body.slice(0, 200)}`,
  };
}

export function networkFailure(err: unknown): PollResult {
  return {
    ok: false,
    retryable: true,
    status: null,
    retryAfterMs: null,
    error: err instanceof Error ? err.message : String(err),
  };
}

export function groupByTracking(events: CanonicalEvent[], ids: string[]) {
  const map = new Map<string, CanonicalEvent[]>(ids.map((id) => [id, []]));
  for (const e of events) map.get(e.trackingNumber)?.push(e);
  return map;
}
