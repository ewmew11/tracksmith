import { type KestrelTrackResponse, normalize } from "@tracksmith/core";
import {
  failureFrom,
  groupByTracking,
  type HttpClient,
  networkFailure,
  type PollingAdapter,
  type PollResult,
} from "./adapter.ts";

/** Kestrel Freight (mock): batched JSON polling, 20 ids per call, ~5 req/s. */
export class KestrelAdapter implements PollingAdapter {
  readonly carrier = "kestrel" as const;
  readonly maxBatch = 20;
  readonly rateLimit = { capacity: 5, perSecond: 5 };

  constructor(
    private readonly http: HttpClient,
    private readonly baseUrl = "https://api.kestrel.mock",
  ) {}

  async poll(trackingNumbers: string[]): Promise<PollResult> {
    const url = `${this.baseUrl}/v2/track?ids=${encodeURIComponent(trackingNumbers.join(","))}`;
    try {
      const res = await this.http(url, { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) return failureFrom(res, await res.text());
      const body = (await res.json()) as KestrelTrackResponse;
      return {
        ok: true,
        events: groupByTracking(normalize("kestrel", body), trackingNumbers),
        notFound: body.errors.filter((e) => e.code === "NOT_FOUND").map((e) => e.tracking_id),
      };
    } catch (err) {
      return networkFailure(err);
    }
  }
}
