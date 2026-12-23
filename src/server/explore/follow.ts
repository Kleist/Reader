import { and, eq, ne, sql } from "drizzle-orm";
import type { Executor } from "../../db/client.ts";
import { articles, exploredSites, feedbackEvents, sources } from "../../db/schema.ts";

/** Makes the source of a liked article one the owner follows. Does nothing if it already is. */
export async function followSourceOf(
  db: Executor,
  article: { id: number; sourceId: number },
): Promise<void> {
  const followed = await db
    .update(sources)
    .set({ followed: true })
    .where(and(eq(sources.id, article.sourceId), eq(sources.followed, false)))
    .returning({ id: sources.id });
  if (followed.length === 0) return;
  await db
    .update(exploredSites)
    .set({ followedByArticleId: article.id })
    .where(eq(exploredSites.sourceId, article.sourceId));
}

/**
 * Takes back a follow when the like that caused it is undone, so a slip adds no
 * source. Unless the owner likes another of its articles: then that one counts.
 */
export async function unfollowSourceOf(db: Executor, articleId: number): Promise<void> {
  const [site] = await db
    .select({ id: exploredSites.id, sourceId: exploredSites.sourceId })
    .from(exploredSites)
    .where(eq(exploredSites.followedByArticleId, articleId))
    .for("update");
  if (!site?.sourceId) return;
  const [other] = await db
    .select({ id: articles.id })
    .from(articles)
    .where(
      and(
        eq(articles.sourceId, site.sourceId),
        ne(articles.id, articleId),
        sql`(select ${feedbackEvents.label} from ${feedbackEvents}
          where ${feedbackEvents.articleId} = ${sql.raw('"articles"."id"')}
          order by ${feedbackEvents.id} desc limit 1) = 1`,
      ),
    )
    .limit(1);
  await db
    .update(exploredSites)
    .set({ followedByArticleId: other?.id ?? null })
    .where(eq(exploredSites.id, site.id));
  if (other) return;
  await db.update(sources).set({ followed: false }).where(eq(sources.id, site.sourceId));
}

/** Makes a source found in Explore the owner's own choice: no undo takes it away again. */
export async function keepSource(db: Executor, sourceId: number): Promise<void> {
  await db
    .update(exploredSites)
    .set({ followedByArticleId: null })
    .where(eq(exploredSites.sourceId, sourceId));
}
