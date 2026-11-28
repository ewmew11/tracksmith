import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import type { Sql } from "./db/index.ts";
import { carrierRoutes } from "./routes/carriers.ts";
import { merchantRoutes, type RegisteredShipment } from "./routes/merchant.ts";
import { opsRoutes } from "./routes/ops.ts";
import { publicRoutes } from "./routes/public.ts";

export interface AppDeps {
  sql: Sql;
  andamanSecret: string;
  opsToken: string | null;
  now?: () => Date;
  onRegistered?: (s: RegisteredShipment) => Promise<void>;
}

export function createApp(deps: AppDeps) {
  const now = deps.now ?? (() => new Date());
  const app = new Hono();

  app.get("/healthz", async (c) => {
    await deps.sql`select 1`;
    return c.json({ ok: true });
  });

  app.use("/api/ops/*", async (c, next) => {
    if (deps.opsToken && c.req.header("authorization") !== `Bearer ${deps.opsToken}`) {
      return c.json({ error: "unauthorized" }, 401);
    }
    await next();
  });

  app.route("/api", publicRoutes(deps.sql));
  app.route("/api/carriers", carrierRoutes(deps.sql, { andamanSecret: deps.andamanSecret, now }));
  app.route("/api/ops", opsRoutes(deps.sql, { now }));
  app.route("/api/v1", merchantRoutes(deps.sql, { now, onRegistered: deps.onRegistered }));

  app.onError((err, c) => {
    if (err instanceof HTTPException) return err.getResponse();
    console.error(err);
    return c.json({ error: "internal_error" }, 500);
  });

  return app;
}
