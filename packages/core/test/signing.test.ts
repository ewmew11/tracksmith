import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { signAndaman, signPayload, verifyAndaman, verifySignature } from "../src/signing.ts";

const T = 1_772_000_000;

describe("outbound signature", () => {
  test("known vector", () => {
    expect(signPayload("whsec_test", '{"a":1}', T)).toBe(
      `t=${T},v1=${new Bun.CryptoHasher("sha256", "whsec_test").update(`${T}.{"a":1}`).digest("hex")}`,
    );
  });

  test("stale and malformed headers are rejected", () => {
    const h = signPayload("s", "{}", T);
    expect(verifySignature("s", h, "{}", { nowSec: T + 301 })).toEqual({
      ok: false,
      reason: "stale",
    });
    expect(verifySignature("s", "v1=abc", "{}", { nowSec: T })).toEqual({
      ok: false,
      reason: "malformed",
    });
    expect(verifySignature("s", null, "{}")).toEqual({ ok: false, reason: "malformed" });
  });

  test("rotation: any listed v1 can match", () => {
    const h = signPayload(["old", "new"], "{}", T);
    expect(verifySignature("old", h, "{}", { nowSec: T }).ok).toBe(true);
    expect(verifySignature("new", h, "{}", { nowSec: T }).ok).toBe(true);
    expect(verifySignature("other", h, "{}", { nowSec: T }).ok).toBe(false);
  });

  test("property: sign/verify round-trips; any body change is detected", () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1 }),
        fc.string(),
        fc.string({ minLength: 1 }),
        (secret, body, extra) => {
          const h = signPayload(secret, body, T);
          expect(verifySignature(secret, h, body, { nowSec: T })).toEqual({
            ok: true,
            timestamp: T,
          });
          expect(verifySignature(secret, h, body + extra, { nowSec: T })).toEqual({
            ok: false,
            reason: "mismatch",
          });
        },
      ),
    );
  });
});

describe("Andaman inbound signature", () => {
  test("round trip and tamper", () => {
    const sig = signAndaman("andaman_secret", '{"x":1}');
    expect(verifyAndaman("andaman_secret", sig, '{"x":1}')).toBe(true);
    expect(verifyAndaman("andaman_secret", sig, '{"x":2}')).toBe(false);
    expect(verifyAndaman("andaman_secret", sig.replace("sha256=", ""), '{"x":1}')).toBe(false);
    expect(verifyAndaman("andaman_secret", "sha256=zz", '{"x":1}')).toBe(false);
  });
});
