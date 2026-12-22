import { and, asc, eq, ne } from "drizzle-orm";
import { Hono } from "hono";
import type { Executor } from "../../db/client.ts";
import { suggestions } from "../../db/schema.ts";
import type { Suggestion } from "../../shared/explore.ts";
import { createSource } from "../sources.ts";

/** Suggestions the owner has not decided on, grouped by reason, oldest first. */
export async function listSuggestions(db: Executor): Promise<Suggestion[]> {
  return db
    .select({
      id: suggestions.id,
      homeUrl: suggestions.homeUrl,
      reason: suggestions.reason,
      viaTitle: suggestions.viaTitle,
      title: suggestions.title,
      latest: suggestions.latest,
    })
    .from(suggestions)
    .where(eq(suggestions.status, "open"))
    .orderBy(asc(suggestions.reason), asc(suggestions.id));
}

/**
 * Subscribes to a suggested site. Following twice, or following a feed that was
 * added by hand since, changes nothing. Returns false if there is no such suggestion.
 */
export async function followSuggestion(db: Executor, id: number): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [suggestion] = await tx
      .update(suggestions)
      .set({ status: "followed" })
      .where(and(eq(suggestions.id, id), ne(suggestions.status, "unusable")))
      .returning({ title: suggestions.title, feedUrl: suggestions.feedUrl });
    if (!suggestion?.feedUrl) return false;
    await createSource(tx, { kind: "feed", title: suggestion.title, url: suggestion.feedUrl });
    return true;
  });
}

/** Hides a suggestion for good. Returns false if there is no such undecided suggestion. */
export async function dismissSuggestion(db: Executor, id: number): Promise<boolean> {
  const dismissed = await db
    .update(suggestions)
    .set({ status: "dismissed" })
    .where(and(eq(suggestions.id, id), eq(suggestions.status, "open")))
    .returning({ id: suggestions.id });
  return dismissed.length > 0;
}

/** The Explore API, mounted at /api behind the session guard. */
export function exploreRoutes(db: Executor) {
  const app = new Hono();

  app.get("/explore", async (c) => c.json({ suggestions: await listSuggestions(db) }));

  for (const [action, apply] of [
    ["follow", followSuggestion],
    ["dismiss", dismissSuggestion],
  ] as const) {
    app.post(`/explore/:id/${action}`, async (c) => {
      const id = Number(c.req.param("id"));
      if (!Number.isSafeInteger(id) || id < 1) return c.json({ error: "Invalid id" }, 400);
      if (!(await apply(db, id))) return c.json({ error: "Unknown suggestion" }, 404);
      return c.body(null, 204);
    });
  }

  return app;
}
