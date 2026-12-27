import { Hono } from "hono";
import { except } from "hono/combine";
import { csrf } from "hono/csrf";
import { HTTPException } from "hono/http-exception";
import type { Executor } from "../db/client.ts";
import { authRoutes, type FetchFn, requireSession, type SignedInEnv } from "./auth.ts";
import type { AuthConfig } from "./env.ts";
import { exploreRoutes } from "./explore/explore.ts";
import type { LogBuffer } from "./logBuffer.ts";
import { queueRoutes } from "./queue.ts";
import { qualityRoutes } from "./ranking/quality.ts";
import { sourcesRoutes } from "./sources.ts";

/** Without `db` the app still serves login and health, but not the reading queue. */
export type AppConfig = { auth: AuthConfig; fetch?: FetchFn; db?: Executor; logs?: LogBuffer };

export function createApp(config: AppConfig) {
  const app = new Hono<SignedInEnv>();
  // Refuses cross-site form-style POSTs (which skip CORS preflight), e.g. a hidden form
  // on another site posting to /api/auth/logout. Same-origin fetches pass via Sec-Fetch-Site.
  app.use("/api/*", csrf());
  // Private by default: every API route needs a session unless listed here.
  app.use("/api/*", except(["/api/health", "/api/auth/*"], requireSession(config.auth)));
  app.get("/api/health", (c) => c.json({ ok: true }));
  app.route("/api/auth", authRoutes(config.auth, config.fetch ?? fetch));
  const { logs } = config;
  // Without this, Hono prints a failing request to the console only, and the Logs view never sees it.
  app.onError((error, c) => {
    // Deliberate refusals (such as the CSRF guard's 403) keep their own response.
    if (error instanceof HTTPException) return error.getResponse();
    (logs?.log ?? console).error(`${c.req.method} ${c.req.path} failed:`, error);
    return c.json({ error: "Internal error" }, 500);
  });
  if (logs) app.get("/api/logs", (c) => c.json({ entries: logs.entries() }));
  if (config.db) {
    app.route("/api", queueRoutes(config.db));
    app.route("/api", sourcesRoutes(config.db));
    app.route("/api", exploreRoutes(config.db));
    app.route("/api", qualityRoutes(config.db));
  }
  // Registered after all API routes and before the production SPA fallback in main.ts,
  // so a mistyped API path is a 404 rather than index.html with status 200.
  app.all("/api/*", (c) => c.json({ error: "Not found" }, 404));
  return app;
}
