import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";

const app = createApp();

const port = Number(process.env.PORT ?? 3000);
serve({ fetch: app.fetch, port }, () => console.info(`listening on :${port}`));
