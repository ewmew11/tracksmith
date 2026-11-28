import { createApp } from "../src/app.ts";
import { connect, type Sql } from "../src/db/index.ts";
import { migrate } from "../src/db/migrate.ts";
import { hashKey } from "../src/routes/merchant.ts";

export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? "postgres://postgres@localhost:55435/tracksmith_test";

export const ANDAMAN_SECRET = "andaman_test_secret";

/** A fresh schema per test file. */
export async function freshDb(): Promise<Sql> {
  const sql = connect(TEST_DATABASE_URL, { max: 8 });
  await sql`drop schema if exists public cascade`;
  await sql`create schema public`;
  await migrate(sql);
  return sql;
}

export async function truncateAll(sql: Sql): Promise<void> {
  await sql`truncate webhook_attempts, webhook_deliveries, webhook_subscriptions, tracking_events,
            inbound_webhooks, shipments, merchants, mock_parcels restart identity cascade`;
}

export class Clock {
  constructor(public t: number) {}
  now = () => new Date(this.t);
  advance(ms: number) {
    this.t += ms;
  }
}

export const HOUR = 3600_000;

export async function createMerchant(sql: Sql, name = "Siam Ceramics Co.") {
  const apiKey = `tsk_test_${name.length}_${Math.random().toString(36).slice(2)}`;
  const [m] = await sql<{ id: number }[]>`
    insert into merchants (name, api_key_hash) values (${name}, ${hashKey(apiKey)}) returning id`;
  if (!m) throw new Error("merchant insert failed");
  return { id: m.id, apiKey };
}

export async function subscribe(sql: Sql, merchantId: number, url: string, secret = "whsec_test") {
  const [s] = await sql<{ id: number }[]>`
    insert into webhook_subscriptions (merchant_id, url, secret) values (${merchantId}, ${url}, ${secret})
    returning id`;
  return s?.id as number;
}

export function testApp(sql: Sql, clock: Clock, opsToken: string | null = null) {
  return createApp({ sql, andamanSecret: ANDAMAN_SECRET, opsToken, now: clock.now });
}

export async function registerShipment(
  app: ReturnType<typeof testApp>,
  apiKey: string,
  body: Record<string, unknown>,
): Promise<number> {
  const res = await app.request("/api/v1/shipments", {
    method: "POST",
    headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (res.status !== 201) throw new Error(`register failed: ${res.status} ${await res.text()}`);
  return ((await res.json()) as { id: number }).id;
}
