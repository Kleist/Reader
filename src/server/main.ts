import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { createDb } from "../db/client.ts";
import { createApp } from "./app.ts";
import { fetchIntervalMinutes, loadAuthConfig } from "./env.ts";
import { fetchAllSources } from "./fetchers/run.ts";
import { startScheduler } from "./fetchers/scheduler.ts";

const databaseUrl = process.env.DATABASE_URL;
const db = databaseUrl ? createDb(databaseUrl).db : undefined;

const app = createApp({ auth: loadAuthConfig(), ...(db && { db }) });
if (process.env.NODE_ENV === "production") {
  app.use("/*", serveStatic({ root: "./dist/web" }));
  app.get("/*", serveStatic({ path: "./dist/web/index.html" }));
}

const intervalMinutes = fetchIntervalMinutes();
if (db) {
  startScheduler(() => fetchAllSources(db, fetch, console), intervalMinutes * 60_000, console);
} else {
  console.warn("DATABASE_URL is not set, so sources are not fetched and the queue is not served");
}

const port = Number(process.env.PORT ?? 3000);
serve({ fetch: app.fetch, port }, () => console.info(`listening on :${port}`));
