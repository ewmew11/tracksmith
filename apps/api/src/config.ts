export interface Config {
  databaseUrl: string;
  port: number;
  /** Base URL the mock Andaman carrier pushes to. */
  selfUrl: string;
  andamanWebhookSecret: string;
  /** When set, /api/ops requires `Authorization: Bearer <token>`. */
  opsToken: string | null;
  /** Run the in-process mock carriers (the only carriers this project ships). */
  mockCarriers: boolean;
  /** Probability that a mock carrier request fails with 429/503. */
  mockFailureRate: number;
  /** Multiplier on poll intervals; < 1 makes dev move faster. */
  pollIntervalScale: number;
  workerIntervalMs: number;
}

function num(name: string, fallback: number): number {
  const v = process.env[name];
  if (v === undefined || v === "") return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`${name} must be a number`);
  return n;
}

export function loadConfig(env = process.env): Config {
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is required");
  const port = num("PORT", 4310);
  return {
    databaseUrl,
    port,
    selfUrl: env.SELF_URL ?? `http://localhost:${port}`,
    andamanWebhookSecret: env.ANDAMAN_WEBHOOK_SECRET ?? "andaman_dev_secret",
    opsToken: env.OPS_TOKEN || null,
    mockCarriers: env.MOCK_CARRIERS !== "0",
    mockFailureRate: num("MOCK_FAILURE_RATE", 0.1),
    pollIntervalScale: num("POLL_INTERVAL_SCALE", 1),
    workerIntervalMs: num("WORKER_INTERVAL_MS", 2000),
  };
}
