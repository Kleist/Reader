import { and, DrizzleQueryError, eq, inArray } from "drizzle-orm";
import type { Executor } from "../../db/client.ts";
import { articles, sources } from "../../db/schema.ts";
import { fetchArticleContents, plainText } from "./content.ts";
import { type FeedValidators, fetchFeed } from "./feed.ts";
import { fetchHackerNews } from "./hackernews.ts";
import type { Fetch } from "./http.ts";
import type { HostLookup } from "./publicUrl.ts";
import { type FetchedArticle, storeArticles } from "./store.ts";

export type Logger = Pick<Console, "info" | "error">;
type Source = typeof sources.$inferSelect;

/** Linked pages read per feed and run, so a feed listing its whole archive can't hold up the rest. */
const MAX_LINKED_PAGES = 100;

/** Which of `externalIds` this source already has articles for. */
async function storedIds(
  db: Executor,
  source: Source,
  externalIds: string[],
): Promise<ReadonlySet<string>> {
  if (externalIds.length === 0) return new Set();
  const existing = await db
    .select({ externalId: articles.externalId })
    .from(articles)
    .where(and(eq(articles.sourceId, source.id), inArray(articles.externalId, externalIds)));
  return new Set(existing.map((row) => row.externalId));
}

/** Longest plain text taken for a teaser of the linked page, not an article of its own. */
const MAX_TEASER_CHARS = 300;

/** Whether a feed gave no content, or only a line or two of text without any markup. */
function isTeaser(contentHtml: string | null): boolean {
  return (
    contentHtml === null || (contentHtml.length <= MAX_TEASER_CHARS && !contentHtml.includes("<"))
  );
}

/** The page's content, led by the feed's teaser unless the page says the same. */
function withTeaser(teaser: string | null, content: string): string {
  if (teaser === null || plainText(content).includes(plainText(teaser))) return content;
  return `<p>${teaser}</p>${content}`;
}

/**
 * Some feeds, such as DR's, give only a headline, a link and at most a teaser. Reads the
 * linked page of each such new article, newest first, so there is something to read and
 * to rank on. The teaser is never lost: it can be the feed author's own remark, and the
 * page no more than a cookie wall.
 */
async function withLinkedContent(
  db: Executor,
  fetchFn: Fetch,
  source: Source,
  fetched: FetchedArticle[],
  lookup?: HostLookup,
): Promise<FetchedArticle[]> {
  const teasers = fetched.filter((article) => isTeaser(article.contentHtml));
  const stored = await storedIds(
    db,
    source,
    teasers.map((article) => article.externalId),
  );
  const urls = new Map(
    teasers
      .toSorted((a, b) => (b.publishedAt?.valueOf() ?? 0) - (a.publishedAt?.valueOf() ?? 0))
      .flatMap(({ externalId, url }) =>
        url === null || stored.has(externalId) ? [] : [[externalId, url] as const],
      )
      .slice(0, MAX_LINKED_PAGES),
  );
  const contents = await fetchArticleContents(fetchFn, [...urls.values()], lookup);
  return fetched.map((article) => {
    const url = urls.get(article.externalId);
    const content = url === undefined ? null : contents.get(url);
    return content
      ? { ...article, contentHtml: withTeaser(article.contentHtml, content) }
      : article;
  });
}

async function read(
  db: Executor,
  fetchFn: Fetch,
  source: Source,
  lookup?: HostLookup,
): Promise<{ articles: FetchedArticle[]; validators: FeedValidators }> {
  switch (source.kind) {
    case "feed": {
      if (!source.url) throw new Error("feed source has no URL");
      const feed = await fetchFeed(
        fetchFn,
        source.url,
        { etag: source.etag, lastModified: source.lastModified },
        lookup,
      );
      return {
        ...feed,
        articles: await withLinkedContent(db, fetchFn, source, feed.articles, lookup),
      };
    }
    case "hackernews":
      return {
        articles: await fetchHackerNews(fetchFn, 30, {
          ...(lookup && { lookup }),
          skipContent: (externalIds) => storedIds(db, source, externalIds),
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
      // Drizzle puts the query's parameters, so whole articles, in its message.
      const reason = error instanceof DrizzleQueryError ? error.cause : error;
      log.error(`fetch: source ${source.id} failed:`, reason);
    }
  }
  log.info(`fetch: ${enabled.length} sources, ${added} new articles, ${failed} failed`);
}
