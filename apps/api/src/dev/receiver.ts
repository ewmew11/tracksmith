import { SIGNATURE_HEADER, verifySignature } from "@tracksmith/core/signing";
import { DEV_MERCHANTS } from "./seed.ts";

/**
 * A sample merchant webhook receiver for local development. It verifies
 * signatures the way a real receiver should, and fails a share of requests
 * on purpose so retries and the delivery log have something to show.
 *
 *   RECEIVER_FAILURE_RATE=0.3 bun run apps/api/src/dev/receiver.ts
 */
const port = Number(process.env.RECEIVER_PORT ?? 4311);
const failureRate = Number(process.env.RECEIVER_FAILURE_RATE ?? 0.3);
const secrets = new Map<string, string>(DEV_MERCHANTS.map((m) => [m.slug, m.secret]));
const seen = new Set<string>();

Bun.serve({
  port,
  async fetch(req) {
    const slug = new URL(req.url).pathname.split("/").at(-1) ?? "";
    const secret = secrets.get(slug);
    if (req.method !== "POST" || !secret) return new Response("not found", { status: 404 });

    // 1. Read the raw body; never verify a re-serialised object.
    const raw = await req.text();
    // 2. Verify signature and timestamp tolerance.
    const check = verifySignature(secret, req.headers.get(SIGNATURE_HEADER), raw);
    if (!check.ok) {
      console.log(`[receiver] ${slug}: rejected (${check.reason})`);
      return new Response(check.reason, { status: 400 });
    }
    if (Math.random() < failureRate) {
      console.log(`[receiver] ${slug}: simulated outage`);
      return new Response("temporarily unavailable", { status: 503 });
    }
    // 3. Dedupe on event id: retries and replays carry the same id.
    const payload = JSON.parse(raw) as {
      id: string;
      data: { shipment: { tracking_number: string; status: string } };
    };
    const dup = seen.has(payload.id);
    seen.add(payload.id);
    console.log(
      `[receiver] ${slug}: ${payload.data.shipment.tracking_number} -> ${payload.data.shipment.status}${dup ? " (duplicate, ignored)" : ""}`,
    );
    return new Response(null, { status: 204 });
  },
});
console.log(`receiver listening on http://localhost:${port}/hooks/{siam,lanna}`);
