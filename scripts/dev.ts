/**
 * One-command local environment:
 *   1. a private Postgres cluster in ./.pgdata (unless DATABASE_URL is set),
 *   2. migrations + synthetic seed data,
 *   3. API (+ poller, delivery worker, mock carriers), sample receiver, Vite.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { connect } from "../apps/api/src/db/index.ts";
import { migrate } from "../apps/api/src/db/migrate.ts";
import { seed, TRACKING_NUMBER } from "../apps/api/src/dev/seed.ts";

const root = join(import.meta.dir, "..");
const pgPort = Number(process.env.TRACKSMITH_PG_PORT ?? 55435);
const dataDir = join(root, ".pgdata");

function pgBin(name: string): string {
  const found = Bun.which(name);
  if (found) return found;
  for (const dir of [
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/opt/homebrew/opt/postgresql@18/bin",
  ]) {
    if (existsSync(join(dir, name))) return join(dir, name);
  }
  throw new Error(`${name} not found; install PostgreSQL or set DATABASE_URL`);
}

async function run(cmd: string[], quiet = true) {
  const p = Bun.spawn(cmd, { stdout: quiet ? "ignore" : "inherit", stderr: "inherit" });
  return (await p.exited) === 0;
}

let startedPostgres = false;

async function ensurePostgres(): Promise<string> {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  if (!existsSync(join(dataDir, "PG_VERSION"))) {
    console.log(`initialising Postgres cluster in ${dataDir}`);
    if (
      !(await run([pgBin("initdb"), "-D", dataDir, "-U", "postgres", "--auth=trust", "-E", "UTF8"]))
    ) {
      throw new Error("initdb failed");
    }
  }
  const running = await run([pgBin("pg_ctl"), "-D", dataDir, "status"]);
  if (!running) {
    const opts = `-p ${pgPort} -k ${dataDir} -c listen_addresses=localhost`;
    const ok = await run([
      pgBin("pg_ctl"),
      "-D",
      dataDir,
      "-o",
      opts,
      "-l",
      join(dataDir, "server.log"),
      "-w",
      "start",
    ]);
    if (!ok) throw new Error(`could not start Postgres; see ${join(dataDir, "server.log")}`);
    startedPostgres = true;
  }
  const admin = connect(`postgres://postgres@localhost:${pgPort}/postgres`, { max: 1 });
  const [exists] = await admin`select 1 from pg_database where datname = 'tracksmith'`;
  if (!exists) await admin`create database tracksmith`;
  await admin.end();
  return `postgres://postgres@localhost:${pgPort}/tracksmith`;
}

const databaseUrl = await ensurePostgres();
const sql = connect(databaseUrl, { max: 2 });
await migrate(sql);
const seeded = await seed(sql, { receiverUrl: "http://localhost:4311/hooks" });
await sql.end();
console.log(
  seeded.seeded ? `seeded ${seeded.shipments} synthetic shipments` : "using existing data",
);

const env = {
  ...process.env,
  DATABASE_URL: databaseUrl,
  POLL_INTERVAL_SCALE: process.env.POLL_INTERVAL_SCALE ?? "0.01",
  FORCE_COLOR: "1",
};
const procs = [
  Bun.spawn(["bun", "--watch", "apps/api/src/main.ts"], {
    cwd: root,
    env,
    stdout: "inherit",
    stderr: "inherit",
  }),
  Bun.spawn(["bun", "apps/api/src/dev/receiver.ts"], {
    cwd: root,
    env,
    stdout: "inherit",
    stderr: "inherit",
  }),
  Bun.spawn(["bun", "x", "vite"], {
    cwd: join(root, "apps/web"),
    env,
    stdout: "inherit",
    stderr: "inherit",
  }),
];

console.log(`
  tracking page   http://localhost:5310/t/${TRACKING_NUMBER.kestrel(2)}
  ops dashboard   http://localhost:5310/ops
  merchant key    tsk_dev_siam_ceramics   (POST /api/v1/shipments)
`);

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  for (const p of procs) p.kill();
  await Promise.all(procs.map((p) => p.exited));
  if (startedPostgres) await run([pgBin("pg_ctl"), "-D", dataDir, "-m", "fast", "stop"]);
  process.exit(0);
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
await Promise.race(procs.map((p) => p.exited));
await stop();
