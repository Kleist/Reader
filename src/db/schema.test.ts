import postgres from "postgres";
import { afterAll, describe, expect, it } from "vitest";

// Runs against a migrated database (CI provides one). Locally it needs DATABASE_URL.
const url = process.env.DATABASE_URL;
if (process.env.CI && !url) throw new Error("DATABASE_URL must be set in CI");

class Rollback extends Error {}

describe.runIf(url)("database constraints", () => {
  const sql = postgres(url ?? "", { onnotice: () => {} });
  afterAll(() => sql.end());

  /** Runs `fn` in a transaction that is always rolled back, so tests leave no rows behind. */
  async function inRollback(fn: (tx: postgres.TransactionSql) => Promise<void>) {
    await expect(
      sql.begin(async (tx) => {
        await fn(tx);
        throw new Rollback();
      }),
    ).rejects.toBeInstanceOf(Rollback);
  }

  async function ratedArticle(tx: postgres.TransactionSql) {
    const [source] =
      await tx`insert into sources (kind, title) values ('hackernews', 'Test') returning id`;
    const [article] =
      await tx`insert into articles (source_id, external_id, title) values (${source?.id}, 'x1', 'Hello') returning id`;
    await tx`insert into feedback_events (article_id, gesture, label) values (${article?.id}, 'swipeRight', 1)`;
    return { sourceId: source?.id, articleId: article?.id };
  }

  it("refuses to delete a source whose articles have feedback", async () => {
    await inRollback(async (tx) => {
      const { sourceId } = await ratedArticle(tx);
      await expect(tx`delete from sources where id = ${sourceId}`).rejects.toThrow(
        /violates foreign key constraint/,
      );
    });
  });

  it("only accepts +1 and -1 as feedback labels", async () => {
    await inRollback(async (tx) => {
      const { articleId } = await ratedArticle(tx);
      await expect(
        tx`insert into feedback_events (article_id, gesture, label) values (${articleId}, 'swipeLeft', 0)`,
      ).rejects.toThrow(/feedback_events_label/);
    });
  });

  it("only accepts undo events without a label, and gestures with one", async () => {
    await inRollback(async (tx) => {
      const { articleId } = await ratedArticle(tx);
      await tx`insert into feedback_events (article_id, gesture, label) values (${articleId}, 'undo', null)`;
      await expect(
        tx`insert into feedback_events (article_id, gesture, label) values (${articleId}, 'undo', 1)`,
      ).rejects.toThrow(/feedback_events_undo_unlabelled/);
    });
    await inRollback(async (tx) => {
      const { articleId } = await ratedArticle(tx);
      await expect(
        tx`insert into feedback_events (article_id, gesture, label) values (${articleId}, 'swipeLeft', null)`,
      ).rejects.toThrow(/feedback_events_undo_unlabelled/);
    });
  });

  it("refuses to subscribe to the same feed URL twice", async () => {
    await inRollback(async (tx) => {
      await tx`insert into sources (kind, title, url) values ('feed', 'A', 'https://example.com/feed')`;
      await expect(
        tx`insert into sources (kind, title, url) values ('feed', 'B', 'https://example.com/feed')`,
      ).rejects.toThrow(/sources_url/);
    });
  });
});
