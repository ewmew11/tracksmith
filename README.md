# Tracksmith

Multi-carrier shipment tracking: ingest carrier events by polling and by webhook, normalise them onto one status model, show customers a clean tracking page, and push signed status-change webhooks to merchants with retries, a delivery log and manual replay.

The domain is cross-border e-commerce parcels leaving Thailand. **All three carriers are mock adapters** (Andaman Parcel, Kestrel Freight, Meridian Post are invented names). Each has its own wire format, status vocabulary and timestamp quirks, and the mock network plays recorded-style scenarios back in real time, so the integration code paths are the real ones.

| Public tracking page (mobile)       | Ops dashboard                    |
| ----------------------------------- | -------------------------------- |
| ![Tracking page](docs/tracking.png) | ![Dashboard](docs/dashboard.png) |

The webhook log with an expanded delivery is in [docs/webhooks.png](docs/webhooks.png).

## What makes it interesting

1. **Carrier time is messy.** Andaman sends ISO timestamps with offsets. Meridian sends `20260309|1412|+0900` in pipe-delimited text, newest line first. Kestrel sends _local wall-clock time with no offset_ and an ISO-3166 alpha-3 country. The normaliser resolves a zone from the scan location, converts wall time to an instant using only `Intl` (DST gaps shift forward, ambiguous fall-back times take the earlier instant), and flags the zone as guessed when a city in a multi-zone country is unknown. Every event keeps its local UTC offset so the timeline can say "14:12 GMT+9 in Osaka" without guessing again.
2. **Arrival order is not event order.** Carriers resend, batch, and deliver out of order. Events get a stable identity (carrier event id when there is one, otherwise code + instant + place; never the description, which carriers reword). Status is always re-derived from the _whole stored history_ under a row lock, never from the incoming batch, with explicit rules: `returned` is absorbing, progress scans after `delivered` are ignored, ties at the same instant break by status rank. Property tests (fast-check) check that summarising is invariant under any permutation and any overlapping, duplicated batching.
3. **Outbound webhooks people can rely on.** Deliveries are a Postgres queue claimed with `FOR UPDATE SKIP LOCKED` plus a lease for crash recovery, so any number of workers can run. The body is serialised once at enqueue and those exact bytes are signed at send time with a timestamped HMAC. Failures back off exponentially with jitter; each attempt is logged; 410 stops immediately; completed deliveries can be replayed as a new linked row with the same event id.

## Architecture

```mermaid
flowchart LR
  subgraph Mock carrier network
    K[Kestrel Freight<br/>JSON, batched poll]
    M[Meridian Post<br/>text trace, single poll]
    A[Andaman Parcel<br/>signed push]
  end

  subgraph API process
    P[Poller<br/>SKIP LOCKED claim<br/>token bucket per carrier]
    W[Webhook intake<br/>HMAC check, raw log]
    N[core: parse + normalise<br/>dedupe, summarise, ETA]
    I[Ingest<br/>row lock, insert ON CONFLICT,<br/>re-derive status]
    D[Delivery worker<br/>SKIP LOCKED + lease,<br/>sign, backoff]
    H[Hono HTTP API]
  end

  DB[(Postgres<br/>shipments, events,<br/>deliveries, attempts)]
  R[Merchant endpoint]
  WEB[React app<br/>/t/:trackingNumber<br/>/ops]

  K -- GET /v2/track --> P
  M -- GET /trace/:id --> P
  A -- POST signed --> W
  P --> N
  W --> N
  N --> I
  I -- status changed: enqueue --> DB
  I --> DB
  DB --> D
  D -- POST Tracksmith-Signature --> R
  WEB --> H
  H --> DB
```

Layout:

```
packages/core   pure domain logic, no I/O: status model, carrier parsers, time zones,
                dedupe/summarise, ETA, signing, token bucket, backoff
apps/api        Hono on Bun: routes, ingest, poller, delivery worker, mock carriers, dev seed
apps/web        React 19 + Vite: tracking page and ops dashboard
```

## Quickstart

Requirements: [Bun](https://bun.sh) 1.3 and PostgreSQL 18 binaries on `PATH` (Homebrew `postgresql@18` works). No Docker needed.

```sh
bun install
bun run dev
```

`bun run dev` creates a private cluster in `./.pgdata` on port 55435 (override with `TRACKSMITH_PG_PORT`, or set `DATABASE_URL` to use your own database), runs migrations, seeds 42 synthetic shipments, and starts:

| Service                  | URL                                                       |
| ------------------------ | --------------------------------------------------------- |
| Web (tracking + ops)     | http://localhost:5310, e.g. `/t/AP700316760TH` and `/ops` |
| API                      | http://localhost:4310                                     |
| Sample merchant receiver | http://localhost:4311/hooks/{siam,lanna}                  |

Polling intervals are scaled by 0.01 in dev, the mock carriers fail 10% of requests with 429/503, and the sample receiver fails 30% of deliveries, so retries and backoff show up in the logs and the dashboard within a minute. Scenario timelines play out in real time over several days; restart later and parcels will have moved on. Ctrl-C stops everything, including Postgres if the script started it. Delete `.pgdata` to start over.

Register a shipment through the merchant API (the dev key is printed at startup):

```sh
curl -X POST localhost:4310/api/v1/shipments \
  -H 'authorization: Bearer tsk_dev_siam_ceramics' -H 'content-type: application/json' \
  -d '{"carrier":"kestrel","trackingNumber":"KF9000000001","destination":"JP","mockScenario":"customs_delay"}'
```

Scenarios: `standard`, `customs_delay`, `customs_stuck`, `failed_return`, `damaged`, `weather`.

## HTTP API

| Method | Path                                                              | Notes                                                                |
| ------ | ----------------------------------------------------------------- | -------------------------------------------------------------------- |
| GET    | `/api/track/:trackingNumber`                                      | Public. No merchant data. `cache-control: max-age=30`.               |
| POST   | `/api/carriers/andaman/webhook`                                   | Carrier push. `X-Andaman-Signature: sha256=<hex>` over the raw body. |
| POST   | `/api/v1/shipments`                                               | Merchant key. Registers a shipment for tracking.                     |
| POST   | `/api/v1/subscriptions`                                           | Merchant key. Returns the signing secret once.                       |
| GET    | `/api/ops/summary`, `/shipments`, `/shipments/:id`, `/exceptions` | Ops.                                                                 |
| GET    | `/api/ops/deliveries`, `/deliveries/:id`                          | Delivery log and attempts.                                           |
| POST   | `/api/ops/deliveries/:id/replay`                                  | 409 while the original is still pending.                             |

## Receiving Tracksmith webhooks

Every delivery is a `POST` with a JSON body:

```json
{
  "id": "evt_42_v2",
  "type": "shipment.status_changed",
  "created_at": "2026-11-28T22:12:42.180Z",
  "data": {
    "shipment": {
      "id": 42,
      "carrier": "kestrel",
      "tracking_number": "KF4410107142",
      "reference": "SO-24013",
      "status": "delivered",
      "previous_status": "out_for_delivery",
      "version": 2,
      "eta": { "earliest": null, "latest": null, "confidence": "none" }
    },
    "event": { "occurred_at": "...", "description": "Delivered", "city": "Osaka", "country": "JP" }
  }
}
```

Headers: `Tracksmith-Signature: t=<unix seconds>,v1=<hex>`, `Tracksmith-Event-Id`, `Tracksmith-Event-Type`, `Tracksmith-Delivery-Attempt`.

To verify:

1. Read the **raw** request body. Do not parse and re-serialise before verifying.
2. Split the header on `,`; take `t` and every `v1` (there can be several during secret rotation).
3. Reject if `|now - t| > 300` seconds. This stops captured requests being replayed later.
4. Compute `HMAC-SHA256(secret, t + "." + rawBody)` as lowercase hex and compare to each `v1` in constant time.
5. Dedupe on `id`: retries and manual replays reuse it. Ignore a payload whose `version` is lower than one you already processed for that shipment, because delivery order is not guaranteed.

`packages/core/src/signing.ts` (`verifySignature`) and `apps/api/src/dev/receiver.ts` are a reference implementation. Respond 2xx within 10 s. Anything else is retried up to 8 attempts with exponential backoff (30 s base, 6 h cap, equal jitter); `410 Gone` stops retries for that delivery.

## ETA heuristic

Simple and stated plainly (`packages/core/src/eta.ts`):

- Each origin/destination lane has a typical window in calendar days from pickup (for example TH to JP 3 to 6, TH to US 6 to 10). These are illustrative defaults, not measured data.
- Before pickup: today + (min + 1) to today + (max + 2), low confidence.
- In transit: pickup date + window, medium confidence; the earliest date is never in the past.
- Past the window: tomorrow to +3 days, low confidence, and the basis says it is running late.
- Customs hold: 2 to 5 days after the hold started, low confidence.
- Out for delivery: today in the destination zone, high confidence.
- Delivered, returned, exception: no ETA.

Dates are calendar dates in the destination's time zone, because that is what a recipient means by "Thursday". A real system would learn lane windows from delivered shipments; the interface (`summary` in, range + confidence + basis out) is designed so that can replace the table without touching callers.

## Testing

```sh
bun run lint && bun run typecheck
bun run test:core      # 50 tests, no database
bun run test:api       # 21 tests against real Postgres
bun run test:e2e       # 3 Playwright tests against a running `bun run dev`
```

- **Core**: per-carrier normaliser tests against recorded-style fixtures in `packages/core/fixtures` (status mapping, offsets, the 2026-03-08 US DST switch between two scans at one gateway, guessed zones, unmapped codes, duplicate lines, out-of-order pushes); ETA cases; signature vectors; fast-check properties for zone round-trips, order and batching invariance of the timeline, `returned` being absorbing, token bucket grant limits, and backoff jitter bounds.
- **API integration** (`apps/api/test`, needs Postgres; defaults to `postgres://postgres@localhost:55435/tracksmith_test`, override with `TEST_DATABASE_URL`): a Kestrel shipment is polled, normalised and stored, moves to delivered, and both status-change webhooks reach a real HTTP receiver that fails twice per event and checks signatures, with the exact attempt log asserted. Also covered: Meridian dedupe across polls; Andaman intake with bad, missing and re-serialised signatures, duplicate and out-of-order pushes; concurrent `SKIP LOCKED` claims never overlapping; lease expiry; dead-lettering after max attempts and on 410; replay; token-bucket caps, 429 carrier pause, 5xx backoff in the poller; public and ops endpoints.
- **E2E** uses the locally installed Chrome (`channel: "chrome"`) so nothing is downloaded. Set `PW_CHROMIUM_PATH` to use another Chromium. `bun run screenshots` regenerates the images in `docs/`.

CI (`.github/workflows/ci.yml`) runs lint, typecheck, both test suites against a `postgres:18` service, and a production web build.

## Design notes and trade-offs

- **Postgres as the queue.** One less moving part, transactional enqueue (a status change and its webhooks commit together, so there is no "updated but never notified" window), and `SKIP LOCKED` gives safe concurrency. The cost is polling the table and write amplification on hot rows; at very high volume a log-based broker would fit better. The claim query uses partial indexes on `pending` and `in_flight` rows.
- **At-least-once, unordered delivery.** A worker that dies mid-request leaves a leased row that is retried after the lease expires, so receivers can see duplicates. Payloads carry a stable `id` and a per-shipment `version` instead of promising ordering, which would need per-shipment serialisation and would let one slow endpoint block others.
- **Signature time is send time, not enqueue time.** Retries hours later still pass a 5-minute tolerance, and the signed bytes never change.
- **Rate limits are per process.** Token buckets live in memory. Several API processes would each get the full budget; a shared limiter (a Postgres advisory lock, or Redis) would fix that. Shipment claims are already safe across processes.
- **A 429 pauses the carrier, not the shipment.** Rate limiting is not the parcel's fault, so its failure counter is untouched and it is retried when the pause ends. Other failures back off per shipment and surface in the exceptions view after three in a row.
- **Unknown carrier codes are kept, not guessed.** They are stored with a null status, shown in the timeline, counted, and never move the shipment's status.
- **First write wins for duplicate event ids.** If a carrier resends an event under the same id with a corrected timestamp, the correction is ignored. That is the safer default for a customer-facing timeline; a real integration would decide per carrier.
- **Ops auth is a bearer token** (`OPS_TOKEN`), open when unset for local development. Production would sit behind SSO. Merchant API keys are stored as SHA-256 hashes; webhook secrets are stored in plain text because they are needed to sign.
- **No ORM, minimal router.** SQL is written by hand with `postgres`; the web app has six routes and a 50-line router.
- **Mock carriers live in the API process** behind fetch-compatible handlers, plus one table (`mock_parcels`) that is clearly marked as mock-only. Swapping in a real carrier means passing `fetch` and a base URL to an adapter.

## License

MIT
