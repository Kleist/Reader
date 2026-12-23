import { and, DrizzleQueryError, eq, exists, inArray, lt, or } from "drizzle-orm";
import type { Executor } from "../../db/client.ts";
import { articles, sources } from "../../db/schema.ts";
import { fetchArticleContents } from "./content.ts";
import { type FeedValidators, fetchFeed } from "./feed.ts";
import { fetchHackerNews } from "./hackernews.ts";
import type { Fetch } from "./http.ts";
import type { HostLookup } from "./publicUrl.ts";
import {
  type FetchedArticle,
  markUpToDate,
  outdatedArticles,
  READER_VERSION,
  storeArticles,
} from "./store.ts";
import { isTeaser, withIntro, withTeaser } from "./teaser.ts";

export type Logger = Pick<Console, "info" | "error">;
type Source = typeof sources.$inferSelect;

/** Linked pages read per feed and run, so a feed listing its whole archive can't hold up the rest. */
const MAX_LINKED_PAGES = 100;

/** Which of `externalIds` are stored already and not outdated, so need no reading. */
async function upToDateIds(
  db: Executor,
  source: Source,
  externalIds: string[],
  outdated: Outdated,
): Promise<ReadonlySet<string>> {
  if (externalIds.length === 0) return new Set();
  const existing = await db
    .select({ externalId: articles.externalId })
    .from(articles)
    .where(and(eq(articles.sourceId, source.id), inArray(articles.externalId, externalIds)));
  return new Set(existing.map((row) => row.externalId).filter((id) => !outdated.has(id)));
}

type Outdated = Awaited<ReturnType<typeof outdatedArticles>>;

/** What a fetch gave: articles to store, and ids of stored ones left for the next run. */
type Reading = { articles: FetchedArticle[]; validators: FeedValidators; postponed: string[] };

/**
 * Some feeds, such as DR's, give only a headline, a link and at most a teaser, and Lemmy
 * posts are often about an article elsewhere. Reads the linked page of each such article,
 * newest first, so there is something to read and to rank on. The teaser is never lost: it
 * can be the feed author's own remark, and the page no more than a cookie wall. Articles
 * in `upToDate` are left as they are.
 */
export async function withLinkedContent(
  fetchFn: Fetch,
  fetched: FetchedArticle[],
  upToDate: ReadonlySet<string>,
  lookup?: HostLookup,
): Promise<{
  articles: FetchedArticle[];
  overLimit: string[];
  /** Posts whose linked article could not be had. */
  unreadable: ReadonlySet<string>;
}> {
  const pages = fetched
    .filter(
      ({ externalId, contentHtml, linked }) =>
        (linked || isTeaser(contentHtml)) && !upToDate.has(externalId),
    )
    .toSorted((a, b) => (b.publishedAt?.valueOf() ?? 0) - (a.publishedAt?.valueOf() ?? 0))
    .flatMap(({ externalId, url, linked }) => {
      const page = linked?.url ?? url;
      return page === null ? [] : [[externalId, page] as const];
    });
  const urls = new Map(pages.slice(0, MAX_LINKED_PAGES));
  const contents = await fetchArticleContents(fetchFn, [...urls.values()], lookup);
  return {
    articles: fetched.map(({ linked, ...article }) => {
      const url = urls.get(article.externalId);
      const content = url === undefined ? null : contents.get(url);
      if (!content) return article;
      const contentHtml = linked
        ? withIntro(linked.intro, content)
        : withTeaser(article.contentHtml, content);
      return { ...article, contentHtml };
    }),
    unreadable: new Set(
      fetched.flatMap(({ externalId, linked }) =>
        linked && urls.has(externalId) && !contents.get(linked.url) ? [externalId] : [],
      ),
    ),
    overLimit: pages.map(([id]) => id).filter((id) => !urls.has(id)),
  };
}

/**
 * Reads a feed. While it has outdated articles it is fetched in full, since a 304 would
 * hide them. One that has left the feed can't be read from it again, but its linked page
 * still can if all that was stored is a teaser.
 */
async function readFeed(
  db: Executor,
  fetchFn: Fetch,
  source: Source,
  outdated: Outdated,
  lookup?: HostLookup,
): Promise<Reading> {
  if (!source.url) throw new Error("feed source has no URL");
  const feed = await fetchFeed(
    fetchFn,
    source.url,
    outdated.size > 0 ? undefined : { etag: source.etag, lastModified: source.lastModified },
    lookup,
  );
  const listed = new Set(feed.articles.map((article) => article.externalId));
  const gone = [...outdated.values()].flatMap(({ full, ...article }) =>
    full || listed.has(article.externalId) ? [] : [article],
  );
  // A site on trial gets no new articles, so their pages need not be read either.
  const wanted = source.followed
    ? feed.articles
    : feed.articles.filter((article) => outdated.has(article.externalId));
  const {
    articles: read,
    overLimit,
    unreadable,
  } = await withLinkedContent(
    fetchFn,
    [...wanted, ...gone],
    await upToDateIds(db, source, [...listed], outdated),
    lookup,
  );
  const postponed = new Set(overLimit.filter((id) => outdated.has(id)));
  return {
    articles: read
      .filter((article) => !postponed.has(article.externalId))
      // Without content the stored one is kept, which may have the text of a page now gone.
      .map((article) =>
        unreadable.has(article.externalId) && outdated.has(article.externalId)
          ? { ...article, contentHtml: null }
          : article,
      ),
    validators: feed.validators,
    postponed: [...postponed],
  };
}

async function read(
  db: Executor,
  fetchFn: Fetch,
  source: Source,
  outdated: Outdated,
  lookup?: HostLookup,
): Promise<Reading> {
  switch (source.kind) {
    case "feed":
      return readFeed(db, fetchFn, source, outdated, lookup);
    case "hackernews":
      return {
        articles: await fetchHackerNews(fetchFn, 30, {
          ...(lookup && { lookup }),
          skipContent: (externalIds) => upToDateIds(db, source, externalIds, outdated),
        }),
        validators: { etag: null, lastModified: null },
        postponed: [],
      };
  }
}

/**
 * Fetches one source, stores its new articles and returns how many there were. Articles
 * it stored before READER_VERSION was last raised are brought up to date on the way.
 * That is all that happens to a source on trial in Explore: it gets no new articles.
 */
export async function fetchSource(
  db: Executor,
  fetchFn: Fetch,
  source: Source,
  lookup?: HostLookup,
): Promise<number> {
  const outdated = await outdatedArticles(db, source.id);
  const {
    articles: fetched,
    validators,
    postponed,
  } = await read(db, fetchFn, source, outdated, lookup);
  const added = await storeArticles(db, source.id, fetched);
  if (outdated.size > 0) await markUpToDate(db, source.id, postponed);
  await db
    .update(sources)
    // Kept validators would hide the articles left out once the source is followed.
    .set({ ...(source.followed && validators), lastFetchedAt: new Date() })
    .where(
      source.kind === "feed" && source.url !== null
        ? and(eq(sources.id, source.id), eq(sources.url, source.url))
        : eq(sources.id, source.id),
    );
  return added;
}

/**
 * Fetches every enabled source the owner follows, one at a time, and those on trial in
 * Explore whose articles an older READER_VERSION read. A source that fails is logged and
 * skipped, and keeps its old `last_fetched_at`; the others are fetched regardless.
 */
export async function fetchAllSources(
  db: Executor,
  fetchFn: Fetch,
  log: Logger,
  lookup?: HostLookup,
): Promise<void> {
  const outdated = db
    .select({ id: articles.id })
    .from(articles)
    .where(and(eq(articles.sourceId, sources.id), lt(articles.readerVersion, READER_VERSION)));
  const enabled = await db
    .select()
    .from(sources)
    .where(and(eq(sources.enabled, true), or(eq(sources.followed, true), exists(outdated))));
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
      // One try is enough for a site on trial, or a dead one would be fetched forever. If even
      // this fails the database is down, and the next run tries again.
      if (!source.followed) await markUpToDate(db, source.id, []).catch(() => {});
    }
  }
  log.info(`fetch: ${enabled.length} sources, ${added} new articles, ${failed} failed`);
}
