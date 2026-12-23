import { requireEnv } from "../server/env.ts";
import { createSource } from "../server/sources.ts";
import { createDb } from "./client.ts";
import { newSourceUsage, parseNewSource } from "./new-source.ts";

// Adds a subscription from the command line, so no web endpoint is needed for it:
//   pnpm source:add feed "Example Blog" https://blog.example.org/feed
//   pnpm source:add lore "Widget driver" linux-media "s:widget OR dfn:drivers/media/widget"
// In production: fly ssh console -C "node dist/server/db/add-source.js feed <title> <url>"
const source = parseNewSource(process.argv.slice(2));
if (!source) {
  console.error(newSourceUsage);
  process.exit(2);
}
const { db, sql } = createDb(requireEnv("DATABASE_URL"));
try {
  const added = await createSource(db, source);
  if (added === "duplicate") throw new Error("a source with that URL already exists");
  console.info(`added source ${added.id}`);
} finally {
  await sql.end();
}
