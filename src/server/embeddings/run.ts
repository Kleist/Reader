import { and, desc, eq, isNull, lt, notInArray, or, sql } from "drizzle-orm";
import type { Executor } from "../../db/client.ts";
import { articleEmbeddings, articles, sources } from "../../db/schema.ts";
import type { Logger } from "../fetchers/run.ts";
import { articleText, type EmbeddableArticle } from "./text.ts";
import { type Embed, EmbedRejectedError } from "./voyage.ts";

export type EmbedOptions = {
  model: string;
  batchSize?: number;
  maxBatches?: number;
  /**
   * Articles the model refused; they are left out of later batches. Pass the
   * same set to every run, so one bad article can't block the rest forever.
   */
  skip?: Set<number>;
};

type Pending = EmbeddableArticle & { id: number };
type Embedded = { article: Pending; vector: number[] };

/** Embeds a batch; if the model refuses it, embeds one by one and leaves out the refused. */
async function embedBatch(
  embed: Embed,
  batch: Pending[],
  skip: Set<number>,
  log: Logger,
): Promise<Embedded[]> {
  try {
    const vectors = await embed(batch.map(articleText));
    if (vectors.length !== batch.length) {
      throw new Error(`Got ${vectors.length} embeddings for ${batch.length} articles`);
    }
    return batch.map((article, i) => ({ article, vector: vectors[i] ?? [] }));
  } catch (error) {
    if (!(error instanceof EmbedRejectedError)) throw error;
    if (batch.length === 1 && batch[0]) {
      skip.add(batch[0].id);
      log.error(`embed: article ${batch[0].id} refused, skipped:`, error);
      return [];
    }
    const results: Embedded[] = [];
    for (const article of batch) results.push(...(await embedBatch(embed, [article], skip, log)));
    return results;
  }
}

/**
 * Embeds articles from enabled sources that have no embedding yet, or one from
 * before their text changed (kept until the new one is there), newest first, in
 * batches. Each run embeds at most `maxBatches` batches, so a large
 * backlog is worked off over several runs instead of in one long one.
 * Returns how many articles were embedded.
 */
export async function embedPendingArticles(
  db: Executor,
  embed: Embed,
  log: Logger,
  { model, batchSize = 64, maxBatches = 10, skip = new Set() }: EmbedOptions,
): Promise<number> {
  let embedded = 0;
  for (let batch = 0; batch < maxBatches; batch++) {
    const pending = await db
      .select({
        id: articles.id,
        title: articles.title,
        sourceTitle: sources.title,
        author: articles.author,
        contentHtml: articles.contentHtml,
      })
      .from(articles)
      .innerJoin(sources, eq(sources.id, articles.sourceId))
      .leftJoin(articleEmbeddings, eq(articleEmbeddings.articleId, articles.id))
      .where(
        and(
          eq(sources.enabled, true),
          or(
            isNull(articleEmbeddings.articleId),
            lt(articleEmbeddings.createdAt, articles.contentChangedAt),
          ),
          skip.size > 0 ? notInArray(articles.id, [...skip]) : undefined,
        ),
      )
      .orderBy(desc(articles.fetchedAt), desc(articles.id))
      .limit(batchSize);
    if (pending.length === 0) break;

    const results = await embedBatch(embed, pending, skip, log);
    if (results.length > 0) {
      await db
        .insert(articleEmbeddings)
        .values(
          results.map(({ article, vector }) => ({
            articleId: article.id,
            model,
            embedding: vector,
            createdAt: sql`clock_timestamp()`,
          })),
        )
        .onConflictDoUpdate({
          target: articleEmbeddings.articleId,
          set: {
            model: sql`excluded.model`,
            embedding: sql`excluded.embedding`,
            createdAt: sql`excluded.created_at`,
          },
        });
    }
    embedded += results.length;
    if (pending.length < batchSize) break;
  }
  log.info(`embed: ${embedded} articles embedded`);
  return embedded;
}
