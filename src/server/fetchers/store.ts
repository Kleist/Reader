import { and, eq, lt, notInArray, sql } from "drizzle-orm";
import type { Executor } from "../../db/client.ts";
import { articles } from "../../db/schema.ts";
import { isTeaserSql } from "./teaser.ts";

/**
 * The version of the code that reads sources. Raise it when that code gets better at
 * reading them: more fields, fuller content, a parsing fix. Every source then brings the
 * articles it has already stored up to date once, on its next fetch, so no change needs
 * a fix of its own for them.
 *
 * 1: parent links of mails; the linked page for feeds with only teasers.
 * 2: the linked article in Lemmy posts.
 */
export const READER_VERSION = 2;

/** An article as read from a source, before it is stored. */
export type FetchedArticle = {
  /** Stable id within the source: feed GUID or Atom id, else the link; HN item id. */
  externalId: string;
  /** Parent message id (e.g. Atom thr:in-reply-to ref), when the source provides one. */
  inReplyTo?: string | null;
  title: string;
  url: string | null;
  author: string | null;
  contentHtml: string | null;
  publishedAt: Date | null;
  /** For a post about an article elsewhere: where that is, and what to show above its text. */
  linked?: { url: string; intro: string } | undefined;
};

/** Postgres refuses text with a NUL character, and one such article would lose the whole batch. */
function withoutNul(text: string): string {
  return text.replaceAll("\0", "");
}

/** The fields as given by the row that could not be inserted because it is already stored. */
const incoming = {
  title: sql`excluded.title`,
  url: sql`excluded.url`,
  author: sql`excluded.author`,
  contentHtml: sql`excluded.content_html`,
  publishedAt: sql`excluded.published_at`,
  inReplyTo: sql`excluded.in_reply_to`,
};

/**
 * The content to keep for a stored article that is read again. A full text is not traded
 * for a teaser, which is all there is when the page has gone. One the owner has read,
 * rated or saved is not replaced at all: the page may have become a cookie wall since.
 * Content stripped from a read article stays stripped.
 */
const revisedContent = sql`case
  when ${articles.contentHtml} is null and ${articles.readAt} is not null then null
  when not ${isTeaserSql(articles.contentHtml)} and (
    ${articles.readAt} is not null or ${articles.readLater} or ${isTeaserSql(incoming.contentHtml)}
  ) then ${articles.contentHtml}
  else coalesce(${incoming.contentHtml}, ${articles.contentHtml})
end`;
const revisedAuthor = sql`coalesce(${incoming.author}, ${articles.author})`;

/**
 * Inserts the articles that are new for this source and returns how many there were.
 * Articles already stored are left exactly as they are, unless an older READER_VERSION
 * read them: then what the source says about them is updated. Read and read-later state
 * and ratings are never touched, and nothing known is replaced by nothing.
 */
export async function storeArticles(
  db: Executor,
  sourceId: number,
  fetched: readonly FetchedArticle[],
): Promise<number> {
  if (fetched.length === 0) return 0;
  // One statement can't update a row twice, so an id a feed repeats counts once.
  const unique = new Map<string, FetchedArticle>();
  for (const article of fetched) {
    if (!unique.has(article.externalId)) unique.set(article.externalId, article);
  }
  const stored = await db
    .insert(articles)
    .values(
      [...unique.values()].map((article) => ({
        ...article,
        inReplyTo: article.inReplyTo ?? null,
        sourceId,
        title: withoutNul(article.title),
        author: article.author && withoutNul(article.author),
        contentHtml: article.contentHtml && withoutNul(article.contentHtml),
        readerVersion: READER_VERSION,
      })),
    )
    .onConflictDoUpdate({
      target: [articles.sourceId, articles.externalId],
      set: {
        title: incoming.title,
        url: sql`coalesce(${incoming.url}, ${articles.url})`,
        author: revisedAuthor,
        contentHtml: revisedContent,
        publishedAt: sql`coalesce(${articles.publishedAt}, ${incoming.publishedAt})`,
        inReplyTo: sql`coalesce(${incoming.inReplyTo}, ${articles.inReplyTo})`,
        readerVersion: READER_VERSION,
        contentChangedAt: sql`case
          when (${articles.title}, ${articles.author}, ${articles.contentHtml})
            is distinct from (${incoming.title}, ${revisedAuthor}, ${revisedContent})
          then clock_timestamp() else ${articles.contentChangedAt} end`,
      },
      setWhere: lt(articles.readerVersion, READER_VERSION),
    })
    // Only a row that was updated, not inserted, has an xmax.
    .returning({ isNew: sql<boolean>`xmax = 0` });
  return stored.filter((row) => row.isNew).length;
}

/**
 * The source's articles that an older READER_VERSION read, by external id. Content is
 * included only if it is a teaser; `full` tells the others apart.
 */
export async function outdatedArticles(
  db: Executor,
  sourceId: number,
): Promise<Map<string, FetchedArticle & { full: boolean }>> {
  const teaser = isTeaserSql(articles.contentHtml);
  const rows = await db
    .select({
      externalId: articles.externalId,
      inReplyTo: articles.inReplyTo,
      title: articles.title,
      url: articles.url,
      author: articles.author,
      contentHtml: sql<string | null>`case when ${teaser} then ${articles.contentHtml} end`,
      full: sql<boolean>`not ${teaser}`,
      publishedAt: articles.publishedAt,
    })
    .from(articles)
    .where(and(eq(articles.sourceId, sourceId), lt(articles.readerVersion, READER_VERSION)));
  return new Map(rows.map((row) => [row.externalId, row]));
}

/** Records that the source's articles are up to date, except those left for a later run. */
export async function markUpToDate(
  db: Executor,
  sourceId: number,
  except: readonly string[],
): Promise<void> {
  await db
    .update(articles)
    .set({ readerVersion: READER_VERSION })
    .where(
      and(
        eq(articles.sourceId, sourceId),
        lt(articles.readerVersion, READER_VERSION),
        except.length > 0 ? notInArray(articles.externalId, [...except]) : undefined,
      ),
    );
}
