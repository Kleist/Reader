import { desc, eq, inArray, isNotNull, lt, min, sql } from "drizzle-orm";
import { Hono } from "hono";
import type { Executor } from "../../db/client.ts";
import { articleEmbeddings, articles, feedbackEvents, preferenceModels } from "../../db/schema.ts";
import { MATCH_BAND_STARTS, type Ordering, type Quality } from "../../shared/quality.ts";
import { groupKeyFor } from "../../shared/threads.ts";
import { sigmoid } from "./logistic.ts";
import { latestEvents, MAX_EXAMPLES } from "./train.ts";

/** Fewer likes or dislikes than this, and how well they are ordered is mostly luck. */
export const MIN_TO_ORDER = 10;

/** How many rated cards each period holds. */
export const PERIOD_SIZE = 100;

/** A rated card, and the chance of a like (0 to 1) given by the model from before its rating. */
export type Prediction = { score: number; liked: boolean; ratedAt: Date };

function measureOrdering(predictions: readonly Prediction[]): Ordering | null {
  const likes = predictions.filter((p) => p.liked).length;
  const dislikes = predictions.length - likes;
  if (likes < MIN_TO_ORDER || dislikes < MIN_TO_ORDER) return null;

  const sorted = [...predictions].sort((a, b) => a.score - b.score);
  let dislikesBelow = 0;
  let wins = 0;
  for (let start = 0; start < sorted.length; ) {
    let end = start;
    let tiedLikes = 0;
    while (end < sorted.length && sorted[end]?.score === sorted[start]?.score) {
      if (sorted[end]?.liked) tiedLikes += 1;
      end += 1;
    }
    const tiedDislikes = end - start - tiedLikes;
    // A tie orders the pair right half of the time.
    wins += tiedLikes * (dislikesBelow + tiedDislikes / 2);
    dislikesBelow += tiedDislikes;
    start = end;
  }
  const rate = wins / (likes * dislikes);

  // Hanley and McNeil's standard error of the area under the ROC curve (1982).
  // It is 0 for a perfect rate, which a few cards can't prove, so keep half a card away from that.
  const edge = 1 / (2 * Math.min(likes, dislikes));
  const auc = Math.min(Math.max(rate, edge), 1 - edge);
  const q1 = auc / (2 - auc);
  const q2 = (2 * auc ** 2) / (1 + auc);
  const variance =
    (auc * (1 - auc) + (likes - 1) * (q1 - auc ** 2) + (dislikes - 1) * (q2 - auc ** 2)) /
    (likes * dislikes);
  return { rate, margin: 1.96 * Math.sqrt(Math.max(0, variance)) };
}

/** Compares predictions, most recently rated first, with what the owner thought. */
export function measureQuality(predictions: readonly Prediction[]): Quality {
  const bands = MATCH_BAND_STARTS.map((from) => ({ from, total: 0, liked: 0 }));
  for (const { score, liked } of predictions) {
    // Rounded as the app shows it, so a card counts in the band whose colour it had.
    const percent = Math.round(score * 100);
    const band = bands.find(({ from }) => percent >= from);
    if (!band) continue;
    band.total += 1;
    if (liked) band.liked += 1;
  }

  const periods: Quality["periods"] = [];
  // Only full periods: a remainder would be too small to compare with the others.
  for (let start = 0; start + PERIOD_SIZE <= predictions.length; start += PERIOD_SIZE) {
    const period = predictions.slice(start, start + PERIOD_SIZE);
    const newest = period[0];
    const oldest = period.at(-1);
    if (!newest || !oldest) continue;
    periods.push({
      from: oldest.ratedAt.toISOString(),
      to: newest.ratedAt.toISOString(),
      total: period.length,
      ordering: measureOrdering(period),
    });
  }
  return {
    total: predictions.length,
    liked: predictions.filter((p) => p.liked).length,
    ordering: measureOrdering(predictions),
    bands,
    periods,
  };
}

/**
 * The most recently rated cards, newest first, each scored by the model that was in use when
 * it was rated. That model can't have learned from the rating, unlike the latest one, whose
 * score for a rated article (as History shows it) is partly the owner's own answer.
 *
 * Articles that model can't score are left out: rated before the first model, or embedded by
 * another embedding model. One embedded only after its rating counts: the model still had
 * to guess. An article rated more than once, such as when it is saved and later read, counts
 * from its first rating, as the models in between learned from that one, but with the latest
 * label.
 */
export async function loadPredictions(db: Executor, limit = MAX_EXAMPLES): Promise<Prediction[]> {
  const latest = latestEvents(db);
  const first = db
    .select({
      articleId: feedbackEvents.articleId,
      eventId: min(feedbackEvents.id).as("first_event_id"),
      ratedAt: sql<Date>`min(${feedbackEvents.createdAt})`
        .mapWith(feedbackEvents.createdAt)
        .as("first_rated_at"),
    })
    .from(feedbackEvents)
    .groupBy(feedbackEvents.articleId)
    .as("first");
  const modelThen = db
    .select()
    .from(preferenceModels)
    .where(lt(preferenceModels.trainedAt, first.ratedAt))
    .orderBy(desc(preferenceModels.id))
    .limit(1)
    .as("model_then");
  const rows = await db
    .select({
      label: latest.label,
      ratedAt: first.ratedAt,
      sourceId: articles.sourceId,
      externalId: articles.externalId,
      inReplyTo: articles.inReplyTo,
      title: articles.title,
      storyId: articles.storyId,
      // The same sum as modelLogit in queue.ts, with a model per row.
      logit: sql<number>`-(${articleEmbeddings.embedding} <#> ${modelThen.weights})
        + ${modelThen.bias}
        + coalesce((${modelThen.sourceBias} ->> ${articles.sourceId}::text)::float8, 0)`,
    })
    .from(latest)
    .innerJoin(first, eq(first.articleId, latest.articleId))
    .innerJoin(articles, eq(articles.id, latest.articleId))
    .innerJoin(articleEmbeddings, eq(articleEmbeddings.articleId, latest.articleId))
    .innerJoinLateral(modelThen, eq(modelThen.embeddingModel, articleEmbeddings.model))
    .where(isNotNull(latest.label))
    .orderBy(desc(first.eventId))
    .limit(limit);

  const threads = await loadThreadLinks(db, rows);
  // One gesture rates every article on a story's or thread's card, stored one after another.
  // Count the card once, with the score it had: a story's card shows the article rated first,
  // a thread's the score of its best mail.
  const predictions: Prediction[] = [];
  let previousCard: string | undefined;
  for (const { label, logit, ratedAt, ...article } of rows) {
    const mails = threads.get(article.sourceId) ?? new Map();
    const isStory = article.storyId !== null;
    const card = isStory
      ? `story ${article.storyId}`
      : `${article.sourceId} ${groupKeyFor(article, mails)}`;
    const prediction = { score: sigmoid(Number(logit)), liked: Number(label) > 0, ratedAt };
    if (card === previousCard) {
      // Newest first, so this one was rated before the previous.
      const later = predictions.pop();
      if (later && !isStory) prediction.score = Math.max(prediction.score, later.score);
    }
    predictions.push(prediction);
    previousCard = card;
  }
  return predictions;
}

type Mail = Pick<typeof articles.$inferSelect, "sourceId" | "externalId" | "inReplyTo" | "title">;

/** Every mail of the mailing lists among `rated`: threads are linked through unrated mails too. */
async function loadThreadLinks(db: Executor, rated: readonly Mail[]) {
  const lists = new Set(rated.filter((a) => a.inReplyTo !== null).map((a) => a.sourceId));
  const threads = new Map<number, Map<string, Mail>>();
  if (lists.size === 0) return threads;
  const mails = await db
    .select({
      sourceId: articles.sourceId,
      externalId: articles.externalId,
      inReplyTo: articles.inReplyTo,
      title: articles.title,
    })
    .from(articles)
    .where(inArray(articles.sourceId, [...lists]));
  for (const mail of mails) {
    const list = threads.get(mail.sourceId) ?? new Map<string, Mail>();
    threads.set(mail.sourceId, list.set(mail.externalId, mail));
  }
  return threads;
}

export function qualityRoutes(db: Executor) {
  return new Hono().get("/quality", async (c) => c.json(measureQuality(await loadPredictions(db))));
}
