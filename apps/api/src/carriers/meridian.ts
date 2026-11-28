import { normalize } from "@tracksmith/core";
import {
  failureFrom,
  type HttpClient,
  networkFailure,
  type PollingAdapter,
  type PollResult,
} from "./adapter.ts";

/** Meridian Post (mock): one item per request, text traces, ~2 req/s. */
export class MeridianAdapter implements PollingAdapter {
  readonly carrier = "meridian" as const;
  readonly maxBatch = 1;
  readonly rateLimit = { capacity: 4, perSecond: 2 };

  constructor(
    private readonly http: HttpClient,
    private readonly baseUrl = "https://trace.meridian.mock",
  ) {}

  async poll(trackingNumbers: string[]): Promise<PollResult> {
    const [id] = trackingNumbers;
    if (!id || trackingNumbers.length > 1) throw new Error("Meridian polls exactly one item");
    try {
      const res = await this.http(`${this.baseUrl}/trace/${encodeURIComponent(id)}`, {
        signal: AbortSignal.timeout(10_000),
      });
      if (res.status === 404) return { ok: true, events: new Map(), notFound: [id] };
      const text = await res.text();
      if (!res.ok) return failureFrom(res, text);
      return { ok: true, events: new Map([[id, normalize("meridian", text)]]), notFound: [] };
    } catch (err) {
      return networkFailure(err);
    }
  }
}
