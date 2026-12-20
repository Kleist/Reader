import { Hono } from "hono";
import { csrf } from "hono/csrf";
import { authRoutes, type FetchFn } from "./auth.ts";
import type { AuthConfig } from "./env.ts";

export type AppConfig = { auth: AuthConfig; fetch?: FetchFn };

export function createApp(config: AppConfig) {
  const app = new Hono();
  // Refuses cross-site form-style POSTs (which skip CORS preflight), e.g. a hidden form
  // on another site posting to /api/auth/logout. Same-origin fetches pass via Sec-Fetch-Site.
  app.use("/api/*", csrf());
  app.get("/api/health", (c) => c.json({ ok: true }));
  app.route("/api/auth", authRoutes(config.auth, config.fetch ?? fetch));
  // Registered after all API routes and before the production SPA fallback in main.ts,
  // so a mistyped API path is a 404 rather than index.html with status 200.
  app.all("/api/*", (c) => c.json({ error: "Not found" }, 404));
  return app;
}
