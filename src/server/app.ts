import { Hono } from "hono";

export function createApp() {
  const app = new Hono();
  app.get("/api/health", (c) => c.json({ ok: true }));
  // Registered after all API routes and before the production SPA fallback in main.ts,
  // so a mistyped API path is a 404 rather than index.html with status 200.
  app.all("/api/*", (c) => c.json({ error: "Not found" }, 404));
  return app;
}
