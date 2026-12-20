import { and, desc, eq, notExists, sql } from "drizzle-orm";
import { Hono } from "hono";
import type { Executor } from "../db/client.ts";
import { articleEmbeddings, articles, feedbackEvents, sources } from "../db/schema.ts";
import { feedbackFor } from "../shared/feedback.ts";
import { type ArticleCard, type FeedbackRequest, feedbackRequestSchema } from "../shared/reader.ts";
import { latestModel } from "./ranking/train.ts";

/**
 * The most articles one queue response carries. Each carries its full HTML, so
 * the page is kept small for phones; the client asks again as it runs low.
 */
export const QUEUE_LIMIT = 30;

/**
 * How much age counts against an article, in the model's units (log-odds)
 * per step of ln(1 + age in days): a day costs 0.7, a week 2.1, a month 3.4.
 * News goes stale, so a slightly less liked article from today beats a
 * liked one from last month.
 */
export const RECENCY_WEIGHT = 1;

/**
 * The model's score is clamped to ±this before the age penalty, so a strong
 * like can't keep a stale article on top: at most about two months' worth.
 */
export const SCORE_LIMIT = 4;

/**
 * Unrated articles from enabled sources, best first: by the latest
 * preference model's score minus an age penalty. Before there is a model, and
 * for articles not embedded yet (or embedded by another embedding model than
 * the one it was trained on), the score is 0, which leaves newest first.
 */
export async function loadQueue(db: Executor, limit = QUEUE_LIMIT): Promise<ArticleCard[]> {
  const model = await latestModel(db);
  const ageDays = sql`greatest(0, extract(epoch from now() - coalesce(${articles.publishedAt}, ${articles.fetchedAt})) / 86400.0)`;
  // `<#>` is pgvector's negative inner product.
  const preference = model
    ? sql`case when ${articleEmbeddings.model} = ${model.embeddingModel}
        then least(greatest(
          -(${articleEmbeddings.embedding} <#> ${JSON.stringify(model.weights)}::vector)
            + ${model.bias}::float8
            + coalesce((${JSON.stringify(model.sourceBias)}::jsonb ->> ${articles.sourceId}::text)::float8, 0),
          ${-SCORE_LIMIT}::float8), ${SCORE_LIMIT}::float8)
        else 0 end`
    : sql`0`;
  const rows = await db
    .select({
      id: articles.id,
      title: articles.title,
      sourceTitle: sources.title,
      author: articles.author,
      url: articles.url,
      publishedAt: articles.publishedAt,
      contentHtml: articles.contentHtml,
    })
    .from(articles)
    .innerJoin(sources, eq(sources.id, articles.sourceId))
    .leftJoin(articleEmbeddings, eq(articleEmbeddings.articleId, articles.id))
    .where(
      and(
        eq(sources.enabled, true),
        notExists(
          db
            .select({ one: sql`1` })
            .from(feedbackEvents)
            .where(eq(feedbackEvents.articleId, articles.id)),
        ),
      ),
    )
    .orderBy(
      desc(sql`${preference} - ${RECENCY_WEIGHT}::float8 * ln(1 + ${ageDays})`),
      desc(sql`coalesce(${articles.publishedAt}, ${articles.fetchedAt})`),
      desc(articles.id),
    )
    .limit(limit);
  return rows.map((row) => ({ ...row, publishedAt: row.publishedAt?.toISOString() ?? null }));
}

/**
 * Stores a gesture as training data and applies what it means to the article
 * (read, saved for later). Returns false if the article does not exist.
 *
 * A second gesture on the same article (another tab, a retry after a lost
 * response) is stored too, not refused: the log keeps what happened, and
 * training uses each article's latest event.
 */
export async function recordFeedback(db: Executor, request: FeedbackRequest): Promise<boolean> {
  const feedback = feedbackFor(request.gesture);
  return db.transaction(async (tx) => {
    const [article] = await tx
      .select({ id: articles.id })
      .from(articles)
      .where(eq(articles.id, request.articleId));
    if (!article) return false;
    await tx
      .insert(feedbackEvents)
      .values({ articleId: article.id, gesture: request.gesture, label: feedback.label });
    if (feedback.markRead || feedback.readLater) {
      await tx
        .update(articles)
        .set({
          ...(feedback.markRead && { readAt: sql`coalesce(${articles.readAt}, now())` }),
          ...(feedback.readLater && { readLater: true }),
        })
        .where(eq(articles.id, article.id));
    }
    return true;
  });
}

/** The reading queue API, mounted at /api behind the session guard. */
export function queueRoutes(db: Executor) {
  const app = new Hono();

  app.get("/queue", async (c) => c.json({ articles: await loadQueue(db) }));

  app.post("/feedback", async (c) => {
    const body = feedbackRequestSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!body.success) return c.json({ error: "Invalid feedback" }, 400);
    if (!(await recordFeedback(db, body.data))) return c.json({ error: "Unknown article" }, 404);
    return c.body(null, 204);
  });

  return app;
}
