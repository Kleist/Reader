import type { Executor } from "../../db/client.ts";
import { articles } from "../../db/schema.ts";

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
};

/** Postgres refuses text with a NUL character, and one such article would lose the whole batch. */
function withoutNul(text: string): string {
  return text.replaceAll("\0", "");
}

/**
 * Inserts the articles that are new for this source and returns how many there were.
 * Articles already stored are left exactly as they are, so a re-fetch keeps read and
 * read-later state, and an article whose content was stripped stays stripped.
 */
export async function storeArticles(
  db: Executor,
  sourceId: number,
  fetched: readonly FetchedArticle[],
): Promise<number> {
  if (fetched.length === 0) return 0;
  const inserted = await db
    .insert(articles)
    .values(
      fetched.map((article) => ({
        ...article,
        inReplyTo: article.inReplyTo ?? null,
        sourceId,
        title: withoutNul(article.title),
        author: article.author && withoutNul(article.author),
        contentHtml: article.contentHtml && withoutNul(article.contentHtml),
      })),
    )
    .onConflictDoNothing({ target: [articles.sourceId, articles.externalId] })
    .returning({ id: articles.id });
  return inserted.length;
}
