import { createApp } from "./app.ts";
import { KestrelAdapter } from "./carriers/kestrel.ts";
import { MeridianAdapter } from "./carriers/meridian.ts";
import { loadConfig } from "./config.ts";
import { connect } from "./db/index.ts";
import { migrate } from "./db/migrate.ts";
import { MockCarrierNetwork } from "./mock/network.ts";
import { isScenario, SCENARIO_NAMES } from "./mock/scenarios.ts";
import { deliverDue } from "./workers/delivery.ts";
import { Poller } from "./workers/poller.ts";

const config = loadConfig();
if (!config.mockCarriers) {
  // This project only ships mock carriers; there is nothing to poll otherwise.
  console.warn("MOCK_CARRIERS=0: no carrier adapters configured, polling disabled");
}
const sql = connect(config.databaseUrl);
await migrate(sql);

const network = new MockCarrierNetwork({ sql, failureRate: config.mockFailureRate });

const app = createApp({
  sql,
  andamanSecret: config.andamanWebhookSecret,
  opsToken: config.opsToken,
  onRegistered: config.mockCarriers
    ? async (s) => {
        const requested = typeof s.body.mockScenario === "string" ? s.body.mockScenario : "";
        const scenario = isScenario(requested)
          ? requested
          : (SCENARIO_NAMES[s.id % SCENARIO_NAMES.length] ?? "standard");
        await MockCarrierNetwork.register(sql, {
          carrier: s.carrier as "andaman",
          trackingNumber: s.trackingNumber,
          scenario,
          originCity: "Bangkok",
          destCountry: s.destination,
          startedAt: new Date(),
        });
      }
    : undefined,
});

const server = Bun.serve({ port: config.port, fetch: app.fetch });
console.log(`api listening on http://localhost:${server.port}`);

const poller = new Poller({
  sql,
  adapters: config.mockCarriers
    ? [new KestrelAdapter(network.kestrel), new MeridianAdapter(network.meridian)]
    : [],
  intervalScale: config.pollIntervalScale,
  log: (m) => console.log(`[poller] ${m}`),
});

/** Run `fn` every `ms`, never overlapping with itself. */
function every(name: string, ms: number, fn: () => Promise<unknown>) {
  let stopped = false;
  const loop = async () => {
    while (!stopped) {
      try {
        await fn();
      } catch (err) {
        console.error(`[${name}]`, err);
      }
      await Bun.sleep(ms);
    }
  };
  void loop();
  return () => {
    stopped = true;
  };
}

const stops = [
  every("poller", config.workerIntervalMs, async () => {
    const s = await poller.tick();
    if (s.requests > 0) console.log(`[poller] ${JSON.stringify(s)}`);
  }),
  every("deliveries", config.workerIntervalMs, async () => {
    const s = await deliverDue({ sql });
    if (s.claimed > 0) console.log(`[deliveries] ${JSON.stringify(s)}`);
  }),
];
if (config.mockCarriers) {
  stops.push(
    every("andaman-push", config.workerIntervalMs * 5, () =>
      network.pushAndaman(
        `${config.selfUrl}/api/carriers/andaman/webhook`,
        config.andamanWebhookSecret,
      ),
    ),
  );
}

async function shutdown() {
  for (const stop of stops) stop();
  server.stop();
  await sql.end({ timeout: 5 });
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
