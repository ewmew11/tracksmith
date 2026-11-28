import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Outbound webhook signatures.
 *
 *   Tracksmith-Signature: t=1764400000,v1=<hex hmac-sha256>
 *
 * The signed string is `${t}.${rawBody}`. Receivers must:
 *   1. split the header, read `t` and every `v1` (more than one during secret rotation),
 *   2. reject if |now - t| > tolerance (default 300 s) to stop replays,
 *   3. recompute HMAC-SHA256(secret, `${t}.${rawBody}`) over the *raw* bytes,
 *   4. compare in constant time against each `v1`.
 */
export const SIGNATURE_HEADER = "Tracksmith-Signature";
export const DEFAULT_TOLERANCE_SECONDS = 300;

function hmacHex(secret: string, content: string): string {
  return createHmac("sha256", secret).update(content).digest("hex");
}

function safeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length || !/^[0-9a-f]*$/i.test(a)) return false;
  return timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}

export function signPayload(
  secrets: string | string[],
  body: string,
  timestampSec: number,
): string {
  const list = Array.isArray(secrets) ? secrets : [secrets];
  const sigs = list.map((s) => `v1=${hmacHex(s, `${timestampSec}.${body}`)}`);
  return [`t=${timestampSec}`, ...sigs].join(",");
}

export type VerifyResult =
  | { ok: true; timestamp: number }
  | { ok: false; reason: "malformed" | "stale" | "mismatch" };

export function verifySignature(
  secret: string,
  header: string | null | undefined,
  body: string,
  opts: { nowSec?: number; toleranceSec?: number } = {},
): VerifyResult {
  if (!header) return { ok: false, reason: "malformed" };
  let t: number | null = null;
  const v1: string[] = [];
  for (const part of header.split(",")) {
    const [k, v] = part.trim().split("=", 2);
    if (k === "t" && v && /^\d+$/.test(v)) t = Number(v);
    else if (k === "v1" && v) v1.push(v);
  }
  if (t === null || v1.length === 0) return { ok: false, reason: "malformed" };
  const now = opts.nowSec ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - t) > (opts.toleranceSec ?? DEFAULT_TOLERANCE_SECONDS)) {
    return { ok: false, reason: "stale" };
  }
  const expected = hmacHex(secret, `${t}.${body}`);
  return v1.some((sig) => safeEqualHex(sig, expected))
    ? { ok: true, timestamp: t }
    : { ok: false, reason: "mismatch" };
}

/**
 * Inbound: Andaman Parcel signs its pushes as `sha256=<hex>` over the raw body.
 * It sends no timestamp, so replay protection relies on event-id dedupe.
 */
export const ANDAMAN_SIGNATURE_HEADER = "X-Andaman-Signature";

export function signAndaman(secret: string, body: string): string {
  return `sha256=${hmacHex(secret, body)}`;
}

export function verifyAndaman(
  secret: string,
  header: string | null | undefined,
  body: string,
): boolean {
  if (!header?.startsWith("sha256=")) return false;
  return safeEqualHex(header.slice(7), hmacHex(secret, body));
}
