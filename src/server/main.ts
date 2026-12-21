import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { createDb } from "../db/client.ts";
import { createApp } from "./app.ts";
import { createVoyageEmbed, VOYAGE_MODEL } from "./embeddings/voyage.ts";
import { fetchIntervalMinutes, loadAuthConfig, voyageApiKey } from "./env.ts";
import { startScheduler } from "./fetchers/scheduler.ts";
import { createLogBuffer } from "./logBuffer.ts";
import { createScheduledRun } from "./scheduledRun.ts";

// What the server logs also shows in the app's Logs view.
const logs = createLogBuffer(console);
const { log } = logs;
const databaseUrl = process.env.DATABASE_URL;
const db = databaseUrl ? createDb(databaseUrl).db : undefined;

const app = createApp({ auth: loadAuthConfig(), logs, ...(db && { db }) });
if (process.env.NODE_ENV === "production") {
  app.use("/*", serveStatic({ root: "./dist/web" }));
  app.get("/*", serveStatic({ path: "./dist/web/index.html" }));
}

const intervalMinutes = fetchIntervalMinutes();
const voyageKey = voyageApiKey();
const embedding = voyageKey
  ? { embed: createVoyageEmbed(voyageKey, fetch), model: VOYAGE_MODEL }
  : undefined;
if (!embedding) log.warn("VOYAGE_API_KEY is not set, so articles are not embedded");
if (db) {
  startScheduler(createScheduledRun(db, fetch, embedding, log), intervalMinutes * 60_000, log);
} else {
  log.warn("DATABASE_URL is not set, so sources are not fetched and the queue is not served");
}

const port = Number(process.env.PORT ?? 3000);
serve({ fetch: app.fetch, port }, () => log.info(`listening on :${port}`));
