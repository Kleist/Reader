import { and, count, desc, eq, isNotNull, max } from "drizzle-orm";
import type { Executor } from "../../db/client.ts";
import { articleEmbeddings, articles, feedbackEvents, preferenceModels } from "../../db/schema.ts";
import type { Logger } from "../fetchers/run.ts";
import { type Example, type Model, train } from "./logistic.ts";

/** Fewer swipes than this of either kind, and the queue stays newest first. */
export const MIN_PER_CLASS = 5;

/**
 * Training uses at most this many of the most recent ratings: recent taste
 * matters more than old, and training time grows with it (about half a
 * second per 1,000 examples).
 */
export const MAX_EXAMPLES = 2000;

export type StoredModel = Model & {
  id: number;
  lastFeedbackEventId: number;
  exampleCount: number;
  ratedEmbeddedCount: number;
  embeddingModel: string;
};

/** The newest trained model, or undefined before the first one. */
export async function latestModel(db: Executor): Promise<StoredModel | undefined> {
  const [row] = await db
    .select({
      id: preferenceModels.id,
      lastFeedbackEventId: preferenceModels.lastFeedbackEventId,
      exampleCount: preferenceModels.exampleCount,
      ratedEmbeddedCount: preferenceModels.ratedEmbeddedCount,
      embeddingModel: preferenceModels.embeddingModel,
      weights: preferenceModels.weights,
      bias: preferenceModels.bias,
      sourceBias: preferenceModels.sourceBias,
    })
    .from(preferenceModels)
    .orderBy(desc(preferenceModels.id))
    .limit(1);
  return row;
}

/** Each rated article's latest gesture: a later one (another tab, a retry) replaces an earlier one. */
export function latestEvents(db: Executor) {
  return db
    .selectDistinctOn([feedbackEvents.articleId], {
      articleId: feedbackEvents.articleId,
      label: feedbackEvents.label,
      eventId: feedbackEvents.id,
    })
    .from(feedbackEvents)
    .orderBy(feedbackEvents.articleId, desc(feedbackEvents.id))
    .as("latest");
}

export type LabelledExample = Example & { articleId: number };

/**
 * One example per rated article with an embedding from `embeddingModel`,
 * labelled by its latest gesture. The `limit` most recently rated only.
 */
export async function loadExamples(
  db: Executor,
  embeddingModel: string,
  limit = MAX_EXAMPLES,
): Promise<LabelledExample[]> {
  const latest = latestEvents(db);
  const rows = await db
    .select({
      articleId: latest.articleId,
      embedding: articleEmbeddings.embedding,
      sourceId: articles.sourceId,
      label: latest.label,
    })
    .from(latest)
    .innerJoin(articles, eq(articles.id, latest.articleId))
    .innerJoin(
      articleEmbeddings,
      and(
        eq(articleEmbeddings.articleId, latest.articleId),
        eq(articleEmbeddings.model, embeddingModel),
      ),
    )
    .where(isNotNull(latest.label))
    .orderBy(desc(latest.eventId))
    .limit(limit);
  return rows.flatMap((row) =>
    row.label === null
      ? []
      : [
          {
            articleId: row.articleId,
            embedding: row.embedding,
            sourceId: row.sourceId,
            liked: row.label > 0,
          },
        ],
  );
}

/**
 * How many rated articles (latest event not an undo) have an embedding from
 * `embeddingModel`, not capped at MAX_EXAMPLES: a capped count would stop
 * changing past the cap and miss a rated article that gets its embedding late.
 */
async function countRatedEmbedded(db: Executor, embeddingModel: string): Promise<number> {
  const latest = latestEvents(db);
  const [row] = await db
    .select({ count: count() })
    .from(latest)
    .innerJoin(
      articleEmbeddings,
      and(
        eq(articleEmbeddings.articleId, latest.articleId),
        eq(articleEmbeddings.model, embeddingModel),
      ),
    )
    .where(isNotNull(latest.label));
  return row?.count ?? 0;
}

/**
 * Trains a new model, from scratch, when the latest one is out of date: there
 * are swipes it has not seen, rated articles have gained embeddings since
 * (a swipe on an article that was not embedded yet), or the embedding model
 * changed. Only with enough likes and dislikes. Returns whether it trained.
 */
export async function retrainIfStale(
  db: Executor,
  embeddingModel: string,
  log: Logger,
  maxExamples = MAX_EXAMPLES,
): Promise<boolean> {
  const [newest] = await db.select({ id: max(feedbackEvents.id) }).from(feedbackEvents);
  const newestEventId = newest?.id ?? null;
  if (newestEventId === null) return false;
  const current = await latestModel(db);
  const ratedEmbeddedCount = await countRatedEmbedded(db, embeddingModel);
  if (
    current &&
    current.embeddingModel === embeddingModel &&
    current.lastFeedbackEventId >= newestEventId &&
    current.ratedEmbeddedCount === ratedEmbeddedCount
  ) {
    return false;
  }

  const examples = await loadExamples(db, embeddingModel, maxExamples);
  const liked = examples.filter((e) => e.liked).length;
  const disliked = examples.length - liked;
  if (liked < MIN_PER_CLASS || disliked < MIN_PER_CLASS) {
    log.info(
      `rank: ${liked} likes and ${disliked} dislikes with embeddings; need ${MIN_PER_CLASS} of each`,
    );
    return false;
  }

  const started = performance.now();
  const model = await train(examples);
  await db.insert(preferenceModels).values({
    lastFeedbackEventId: newestEventId,
    exampleCount: examples.length,
    ratedEmbeddedCount,
    embeddingModel,
    weights: model.weights,
    bias: model.bias,
    sourceBias: model.sourceBias,
  });
  const ms = Math.round(performance.now() - started);
  log.info(`rank: trained on ${liked} likes and ${disliked} dislikes in ${ms} ms`);
  return true;
}
