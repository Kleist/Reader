import { and, eq, inArray } from "drizzle-orm";
import type { Executor } from "../../db/client.ts";
import { articles, sources } from "../../db/schema.ts";
import { type FeedValidators, fetchFeed } from "./feed.ts";
import { fetchHackerNews } from "./hackernews.ts";
import type { Fetch } from "./http.ts";
import type { HostLookup } from "./publicUrl.ts";
import { type FetchedArticle, storeArticles } from "./store.ts";

export type Logger = Pick<Console, "info" | "error">;
type Source = typeof sources.$inferSelect;

async function read(
  db: Executor,
  fetchFn: Fetch,
  source: Source,
  lookup?: HostLookup,
): Promise<{ articles: FetchedArticle[]; validators: FeedValidators }> {
  switch (source.kind) {
    case "feed":
      if (!source.url) throw new Error("feed source has no URL");
      return fetchFeed(
        fetchFn,
        source.url,
        { etag: source.etag, lastModified: source.lastModified },
        lookup,
      );
    case "hackernews":
      return {
        articles: await fetchHackerNews(fetchFn, 30, {
          ...(lookup && { lookup }),
          skipContent: async (externalIds) => {
            if (externalIds.length === 0) return new Set();
            const existing = await db
              .select({ externalId: articles.externalId })
              .from(articles)
              .where(
                and(eq(articles.sourceId, source.id), inArray(articles.externalId, externalIds)),
              );
            return new Set(existing.map((row) => row.externalId));
          },
        }),
        validators: { etag: null, lastModified: null },
      };
  }
}

/** Fetches one source, stores its new articles and returns how many there were. */
export async function fetchSource(
  db: Executor,
  fetchFn: Fetch,
  source: Source,
  lookup?: HostLookup,
): Promise<number> {
  const { articles: fetched, validators } = await read(db, fetchFn, source, lookup);
  const added = await storeArticles(db, source.id, fetched);
  await db
    .update(sources)
    .set({ ...validators, lastFetchedAt: new Date() })
    .where(
      source.kind === "feed" && source.url !== null
        ? and(eq(sources.id, source.id), eq(sources.url, source.url))
        : eq(sources.id, source.id),
    );
  return added;
}

/**
 * Fetches every enabled source, one at a time. A source that fails is logged and
 * skipped, and keeps its old `last_fetched_at`; the others are fetched regardless.
 */
export async function fetchAllSources(
  db: Executor,
  fetchFn: Fetch,
  log: Logger,
  lookup?: HostLookup,
): Promise<void> {
  const enabled = await db.select().from(sources).where(eq(sources.enabled, true));
  let added = 0;
  let failed = 0;
  for (const source of enabled) {
    try {
      added += await fetchSource(db, fetchFn, source, lookup);
    } catch (error) {
      failed += 1;
      log.error(`fetch: source ${source.id} failed:`, error);
    }
  }
  log.info(`fetch: ${enabled.length} sources, ${added} new articles, ${failed} failed`);
}
