import type { Status } from "@tracksmith/core";
import { useCallback, useEffect, useRef, useState } from "react";

const TOKEN_KEY = "tracksmith.opsToken";

export function getOpsToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setOpsToken(token: string) {
  try {
    localStorage.setItem(TOKEN_KEY, token);
  } catch {
    // storage unavailable: token lasts for this page view only
  }
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  const token = path.startsWith("/api/ops") ? getOpsToken() : null;
  if (token) headers.set("authorization", `Bearer ${token}`);
  const res = await fetch(path, { ...init, headers });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
    throw new ApiError(res.status, body.message ?? body.error ?? `HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

export interface Resource<T> {
  data: T | null;
  error: ApiError | null;
  loading: boolean;
  reload: () => void;
}

/** Fetch JSON, optionally re-fetching on an interval while the tab is visible. */
export function useApi<T>(path: string | null, refreshMs = 0): Resource<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [loading, setLoading] = useState(path !== null);
  const [tick, setTick] = useState(0);
  const current = useRef(path);
  current.current = path;

  // biome-ignore lint/correctness/useExhaustiveDependencies: tick forces a refetch
  useEffect(() => {
    if (!path) return;
    let cancelled = false;
    setLoading(true);
    request<T>(path)
      .then((d) => {
        if (!cancelled && current.current === path) {
          setData(d);
          setError(null);
        }
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(e instanceof ApiError ? e : new ApiError(0, String(e)));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [path, tick]);

  useEffect(() => {
    if (!refreshMs) return;
    const id = setInterval(() => {
      if (document.visibilityState === "visible") setTick((t) => t + 1);
    }, refreshMs);
    return () => clearInterval(id);
  }, [refreshMs]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { data, error, loading, reload };
}

export interface Eta {
  earliest: string | null;
  latest: string | null;
  confidence: "high" | "medium" | "low" | "none";
  basis?: string | null;
}

export interface TrackingEvent {
  status: Status | null;
  statusLabel: string | null;
  occurredAt: string;
  utcOffsetMinutes: number | null;
  timeZoneGuessed: boolean;
  city: string | null;
  country: string | null;
  description: string;
}

export interface Tracking {
  trackingNumber: string;
  carrier: { code: string; name: string };
  origin: string;
  destination: string;
  status: Status | null;
  statusLabel: string;
  lastEventAt: string | null;
  deliveredAt: string | null;
  eta: Eta;
  events: TrackingEvent[];
}

export interface ShipmentRow {
  id: number;
  carrier: string;
  carrierName: string;
  trackingNumber: string;
  reference: string | null;
  merchant: string;
  origin: string;
  destination: string;
  status: Status | null;
  statusLabel: string;
  lastEventAt: string | null;
  eta: Eta;
  nextPollAt: string | null;
  pollFailures: number;
  lastPollError: string | null;
  updatedAt: string;
  reason?: "exception" | "customs_hold" | "poll_failing" | "stale";
}

export interface ShipmentDetail extends ShipmentRow {
  events: Array<
    TrackingEvent & { key: string; rawCode: string; timeZone: string | null; receivedAt: string }
  >;
}

export interface Delivery {
  id: number;
  eventId: string;
  eventType: string;
  status: "pending" | "in_flight" | "succeeded" | "dead";
  attempts: number;
  maxAttempts: number;
  nextAttemptAt: string;
  lastStatusCode: number | null;
  lastError: string | null;
  replayOf: number | null;
  createdAt: string;
  completedAt: string | null;
  url: string;
  trackingNumber: string | null;
}

export interface DeliveryDetail {
  id: number;
  status: Delivery["status"];
  body: unknown;
  attempts: Array<{
    attempt: number;
    startedAt: string;
    durationMs: number;
    statusCode: number | null;
    error: string | null;
    responseBody: string | null;
  }>;
}

export interface Summary {
  shipments: Record<string, number>;
  deliveries: Record<string, number>;
}
