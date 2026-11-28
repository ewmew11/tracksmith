import { CARRIERS, type CarrierCode } from "@tracksmith/core";
import { connect, type Sql } from "../db/index.ts";
import { migrate } from "../db/migrate.ts";
import { MockCarrierNetwork } from "../mock/network.ts";
import {
  DEST_PLACES,
  ORIGIN_CITIES,
  SCENARIO_NAMES,
  type ScenarioName,
} from "../mock/scenarios.ts";
import { hashKey } from "../routes/merchant.ts";

/**
 * Synthetic seed data for local development. Every merchant, parcel and
 * tracking number here is invented; carriers are the mock network.
 */
export const DEV_MERCHANTS = [
  {
    name: "Siam Ceramics Co.",
    apiKey: "tsk_dev_siam_ceramics",
    secret: "whsec_dev_siam",
    slug: "siam",
  },
  {
    name: "Lanna Coffee Roasters",
    apiKey: "tsk_dev_lanna_coffee",
    secret: "whsec_dev_lanna",
    slug: "lanna",
  },
] as const;

export const TRACKING_NUMBER: Record<CarrierCode, (n: number) => string> = {
  andaman: (n) => `AP70${String(10_000_000 + n * 7919).slice(-7)}TH`,
  kestrel: (n) => `KF4410${String(100_000 + n * 3571).slice(-6)}`,
  meridian: (n) => `MP2044${String(10_000 + n * 1597).slice(-5)}TH`,
};

/** Weighted so the dashboard looks like a normal day: mostly fine, a few problems. */
const SCENARIO_MIX: ScenarioName[] = [
  "standard",
  "standard",
  "standard",
  "customs_delay",
  "standard",
  "weather",
  "customs_stuck",
  "standard",
  "failed_return",
  "damaged",
];

export async function seed(sql: Sql, opts: { receiverUrl: string; count?: number; now?: Date }) {
  const now = opts.now ?? new Date();
  const [{ n } = { n: 0 }] = await sql<{ n: number }[]>`select count(*)::int as n from merchants`;
  if (n > 0) return { seeded: false, shipments: 0 };

  const merchantIds: number[] = [];
  for (const m of DEV_MERCHANTS) {
    const [row] = await sql<{ id: number }[]>`
      insert into merchants (name, api_key_hash) values (${m.name}, ${hashKey(m.apiKey)}) returning id`;
    if (!row) throw new Error("merchant insert failed");
    merchantIds.push(row.id);
    await sql`insert into webhook_subscriptions (merchant_id, url, secret)
              values (${row.id}, ${`${opts.receiverUrl}/${m.slug}`}, ${m.secret})`;
  }

  const carriers = Object.keys(CARRIERS) as CarrierCode[];
  const dests = Object.keys(DEST_PLACES);
  const count = opts.count ?? 42;
  for (let i = 0; i < count; i++) {
    const carrier = carriers[i % carriers.length] as CarrierCode;
    const scenario = SCENARIO_MIX[(i * 7) % SCENARIO_MIX.length] ?? SCENARIO_NAMES[0] ?? "standard";
    const dest = dests[(i * 5) % dests.length] ?? "JP";
    const tn = TRACKING_NUMBER[carrier](i + 1);
    const merchantId = merchantIds[i % merchantIds.length] as number;
    // Spread start times over the last ~9 days so every stage is represented.
    const startedAt = new Date(now.getTime() - ((i * 37) % 216) * 3600_000 - 3600_000);
    const polled = CARRIERS[carrier].mode === "poll";
    await sql`
      insert into shipments (merchant_id, carrier, tracking_number, origin_country, dest_country, reference,
                             next_poll_at, created_at, updated_at)
      values (${merchantId}, ${carrier}, ${tn}, 'TH', ${dest}, ${`SO-${24_000 + i * 13}`},
              ${polled ? now.toISOString() : null}::timestamptz,
              ${startedAt.toISOString()}::timestamptz, ${startedAt.toISOString()}::timestamptz)`;
    await MockCarrierNetwork.register(sql, {
      carrier,
      trackingNumber: tn,
      scenario,
      originCity: ORIGIN_CITIES[i % ORIGIN_CITIES.length] ?? "Bangkok",
      destCountry: dest,
      startedAt,
    });
  }
  return { seeded: true, shipments: count };
}

if (import.meta.main) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required");
  const sql = connect(url, { max: 2 });
  await migrate(sql);
  const res = await seed(sql, {
    receiverUrl: process.env.RECEIVER_URL ?? "http://localhost:4311/hooks",
  });
  console.log(
    res.seeded ? `seeded ${res.shipments} shipments` : "database already has data; not seeding",
  );
  await sql.end();
}
