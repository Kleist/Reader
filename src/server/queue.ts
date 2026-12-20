import { and, desc, eq, notExists, sql } from "drizzle-orm";
import { Hono } from "hono";
import type { Executor } from "../db/client.ts";
import { articles, feedbackEvents, sources } from "../db/schema.ts";
import { feedbackFor } from "../shared/feedback.ts";
import { type ArticleCard, type FeedbackRequest, feedbackRequestSchema } from "../shared/reader.ts";

/**
 * The most articles one queue response carries. Each carries its full HTML, so
 * the page is kept small for phones; the client asks again as it runs low.
 */
export const QUEUE_LIMIT = 30;

/** Unrated articles from enabled sources, newest first. */
export async function loadQueue(db: Executor, limit = QUEUE_LIMIT): Promise<ArticleCard[]> {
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
    .orderBy(desc(sql`coalesce(${articles.publishedAt}, ${articles.fetchedAt})`), desc(articles.id))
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
