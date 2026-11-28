/**
 * Token bucket. Pure: time is passed in, so it is trivially testable and the
 * scheduler can share one clock across buckets.
 */
export class TokenBucket {
  private tokens: number;
  private last: number;

  constructor(
    readonly capacity: number,
    readonly refillPerSecond: number,
    nowMs: number,
  ) {
    if (capacity <= 0 || refillPerSecond <= 0) throw new Error("capacity and refill must be > 0");
    this.tokens = capacity;
    this.last = nowMs;
  }

  private refill(nowMs: number): void {
    const elapsed = Math.max(0, nowMs - this.last) / 1000;
    this.tokens = Math.min(this.capacity, this.tokens + elapsed * this.refillPerSecond);
    this.last = Math.max(this.last, nowMs);
  }

  tryTake(nowMs: number, n = 1): boolean {
    this.refill(nowMs);
    if (this.tokens + 1e-9 >= n) {
      this.tokens -= n;
      return true;
    }
    return false;
  }

  available(nowMs: number): number {
    this.refill(nowMs);
    return Math.floor(this.tokens + 1e-9);
  }

  /** Milliseconds until `n` tokens are available. */
  waitMs(nowMs: number, n = 1): number {
    this.refill(nowMs);
    const missing = n - this.tokens;
    return missing <= 0 ? 0 : Math.ceil((missing / this.refillPerSecond) * 1000);
  }
}

export interface BackoffOptions {
  baseMs: number;
  maxMs: number;
  /** "full" jitter: uniform in [0, cap]. "none": deterministic cap. */
  jitter: "full" | "equal" | "none";
  random?: () => number;
}

/**
 * Exponential backoff for attempt n (1-based): cap = min(max, base * 2^(n-1)).
 * "equal" jitter returns cap/2 + uniform(0, cap/2), which keeps a floor so a
 * failing receiver is never hammered immediately.
 */
export function backoffMs(attempt: number, opts: BackoffOptions): number {
  const n = Math.max(1, Math.floor(attempt));
  const cap = Math.min(opts.maxMs, opts.baseMs * 2 ** Math.min(n - 1, 30));
  const r = (opts.random ?? Math.random)();
  switch (opts.jitter) {
    case "none":
      return cap;
    case "full":
      return Math.floor(r * cap);
    case "equal":
      return Math.floor(cap / 2 + r * (cap / 2));
  }
}
