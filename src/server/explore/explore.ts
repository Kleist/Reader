import { inArray } from "drizzle-orm";
import { Hono } from "hono";
import type { Executor } from "../../db/client.ts";
import { exploredSites } from "../../db/schema.ts";
import type { ExploreReason } from "../../shared/explore.ts";
import type { ArticleCard } from "../../shared/reader.ts";
import { loadQueue, QUEUE_LIMIT } from "../queue.ts";

/**
 * Unrated posts from the sites Explore found, each with how its site was found.
 * Each kind is ranked like the queue, and the kinds take turns: in one ranking,
 * the random picks would sink below what resembles past likes. Rating a post is
 * ordinary feedback (see queue.ts).
 */
export async function loadExplore(db: Executor): Promise<ArticleCard[]> {
  const posts = await loadQueue(db, { followed: false, limit: 2 * QUEUE_LIMIT });
  const sites = await db
    .select({
      sourceId: exploredSites.sourceId,
      reason: exploredSites.reason,
      viaTitle: exploredSites.viaTitle,
    })
    .from(exploredSites)
    .where(inArray(exploredSites.sourceId, [...new Set(posts.map((post) => post.sourceId))]));
  const foundBySource = new Map(sites.map(({ sourceId, ...found }) => [sourceId, found]));
  const seen = new Map<ExploreReason | undefined, number>();
  return posts
    .map((post) => {
      const found = foundBySource.get(post.sourceId);
      const turn = seen.get(found?.reason) ?? 0;
      seen.set(found?.reason, turn + 1);
      return { turn, card: { ...post, found } };
    })
    .sort((a, b) => a.turn - b.turn)
    .slice(0, QUEUE_LIMIT)
    .map(({ card }) => card);
}

/** The Explore API, mounted at /api behind the session guard. */
export function exploreRoutes(db: Executor) {
  const app = new Hono();
  app.get("/explore", async (c) => c.json({ articles: await loadExplore(db) }));
  return app;
}
