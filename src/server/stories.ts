import { and, asc, desc, eq, isNotNull, sql } from "drizzle-orm";
import { type AnyPgColumn, alias } from "drizzle-orm/pg-core";
import type { Executor } from "../db/client.ts";
import { articleEmbeddings, articles, sources } from "../db/schema.ts";
import type { Logger } from "./fetchers/run.ts";

/**
 * How alike (cosine similarity of the embeddings) two articles must be to tell the same
 * story. One site rarely reports the same news twice, but its articles resemble each other in
 * style and theme, so they must be more alike than articles from two sites, which can be in
 * different languages. Chosen by comparing a day of DR and BBC news embedded with
 * `voyage-4-lite`; another embedding model needs other numbers. That gave no pairs of two
 * sites in one language, which may be more alike, so 0.72 could prove too low for those.
 */
const SIMILARITY_ACROSS_SITES = 0.72;
const SIMILARITY_WITHIN_SITE = 0.84;

/** An article only joins a story with other articles published within this many days of it. */
const STORY_GAP_DAYS = 3;

/** Older articles are left as they are, so the first run does not work through the whole archive. */
const MAX_AGE_DAYS = 14;

/** Two sources can link to the same page further apart than they report the same news. */
const LINK_AGE_DAYS = 30;

const TRACKING_PARAMS = /^(?:utm_.+|fbclid|gclid|mc_cid|mc_eid)$/i;

/**
 * What identifies the page a link goes to, so that links that differ only in tracking
 * parameters, `www.`, scheme, fragment or a trailing slash are the same. Null for no
 * link, and for a front page: what it shows changes.
 */
export function linkKey(url: string | null): string | null {
  if (!url || !URL.canParse(url)) return null;
  const { hostname, port, pathname, searchParams } = new URL(url);
  const params = new URLSearchParams(
    [...searchParams].filter(([name]) => !TRACKING_PARAMS.test(name)),
  );
  params.sort();
  const path = pathname.replace(/\/+$/, "");
  if (path === "" && params.size === 0) return null;
  return `${hostname.replace(/^www\./, "")}:${port}${path}?${params}`;
}

/** When an article came out. A feed can claim a date in the future; then it is when it was fetched. */
const articleTime = sql`least(coalesce(${articles.publishedAt}, ${articles.fetchedAt}), ${articles.fetchedAt})`;

/** SQL for the site an article is on, whichever source it came through: its host, without `www.`. */
function siteOf({ url, sourceId }: { url: AnyPgColumn; sourceId: AnyPgColumn }) {
  return sql`coalesce(substring(lower(${url}) from '^https?://(?:www[.])?([^/:?#]+)'), ${sourceId}::text)`;
}

/**
 * The story whose articles from around the same time are most like this one, if they are alike
 * enough on average. Averaging keeps a chain of loosely related articles from growing into
 * one story.
 */
async function mostSimilarStory(db: Executor, articleId: number) {
  const own = alias(articleEmbeddings, "own");
  const ownArticle = alias(articles, "own_article");
  const ownTime = sql`least(coalesce(${ownArticle.publishedAt}, ${ownArticle.fetchedAt}), ${ownArticle.fetchedAt})`;
  const gap = sql`make_interval(days => ${STORY_GAP_DAYS})`;
  const similarity = sql`(1 - (${articleEmbeddings.embedding} <=> ${own.embedding}))`;
  const needed = sql`case when ${siteOf(articles)} = ${siteOf(ownArticle)}
    then ${SIMILARITY_WITHIN_SITE}::float8 else ${SIMILARITY_ACROSS_SITES}::float8 end`;
  const margin = sql`avg(${similarity} - ${needed})`;
  const [best] = await db
    .select({ storyId: articles.storyId, similarity: sql`avg(${similarity})`.mapWith(Number) })
    .from(own)
    .innerJoin(ownArticle, eq(ownArticle.id, own.articleId))
    .innerJoin(articleEmbeddings, eq(articleEmbeddings.model, own.model))
    .innerJoin(articles, eq(articles.id, articleEmbeddings.articleId))
    .where(
      and(
        eq(own.articleId, articleId),
        isNotNull(articles.storyId),
        sql`${articleTime} between ${ownTime} - ${gap} and ${ownTime} + ${gap}`,
      ),
    )
    .groupBy(articles.storyId)
    .having(sql`${margin} >= 0`)
    .orderBy(desc(margin))
    .limit(1);
  return best?.storyId ? { storyId: best.storyId, similarity: best.similarity } : null;
}

/**
 * Puts recent articles that have no story yet in one, oldest first: the story of an article
 * from another source that links to the same page, else that of the articles most like it,
 * else a new one. An article that has neither an embedding nor such a link is left for a
 * later run. Mailing lists are left out: their threads have cards of their own. So is
 * Explore, until its site is followed. Returns how many articles joined a story.
 */
export async function groupStories(db: Executor, log: Logger): Promise<number> {
  const reply = alias(articles, "reply");
  const isMailingList = sql`exists (
    select 1 from ${articles} as ${sql.identifier("reply")}
    where ${reply.sourceId} = ${sources.id} and ${reply.inReplyTo} is not null
  )`;
  // A patch-only list can be fetched before its first reply, so its address counts too.
  const isLore = sql`coalesce(${sources.url}, '') like 'https://lore.kernel.org/%'`;
  const recent = await db
    .select({
      id: articles.id,
      sourceId: articles.sourceId,
      url: articles.url,
      storyId: articles.storyId,
      embedded: sql<boolean>`${articleEmbeddings.articleId} is not null`,
      isPending: sql<boolean>`${articleTime} > now() - make_interval(days => ${MAX_AGE_DAYS})`,
    })
    .from(articles)
    .innerJoin(sources, eq(sources.id, articles.sourceId))
    .leftJoin(articleEmbeddings, eq(articleEmbeddings.articleId, articles.id))
    .where(
      and(
        eq(sources.enabled, true),
        eq(sources.followed, true),
        sql`not ${isMailingList}`,
        sql`not ${isLore}`,
        sql`${articleTime} > now() - make_interval(days => ${LINK_AGE_DAYS})`,
      ),
    )
    .orderBy(asc(articleTime), asc(articles.id));

  const byLink = new Map<string, typeof recent>();
  for (const article of recent) {
    const key = linkKey(article.url);
    if (key) byLink.set(key, [...(byLink.get(key) ?? []), article]);
  }

  let joined = 0;
  for (const article of recent) {
    if (article.storyId !== null || !article.isPending) continue;
    // Within one source, a shared link says little: some feeds link every item to one page.
    const sameLink = (byLink.get(linkKey(article.url) ?? "") ?? []).filter(
      (other) => other.sourceId !== article.sourceId,
    );
    const linked = sameLink.find((other) => other.storyId !== null) ?? sameLink[0];
    if (!linked && !article.embedded) continue;
    const similar =
      linked?.storyId || !article.embedded ? null : await mostSimilarStory(db, article.id);
    const storyId = linked?.storyId ?? similar?.storyId ?? article.id;
    for (const member of linked && linked.storyId === null ? [article, linked] : [article]) {
      member.storyId = storyId;
      await db.update(articles).set({ storyId }).where(eq(articles.id, member.id));
    }
    if (linked || similar) {
      joined++;
      const why = linked ? "same link" : `${similar?.similarity.toFixed(2)} alike`;
      log.info(`stories: article ${article.id} joined story ${storyId} (${why})`);
    }
  }
  return joined;
}
