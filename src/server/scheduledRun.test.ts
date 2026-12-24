import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { createDb, type Tx } from "../db/client.ts";
import { inRollback } from "../db/rollback.ts";
import {
  articleEmbeddings,
  articles,
  EMBEDDING_DIMENSIONS,
  preferenceModels,
  sources,
} from "../db/schema.ts";
import type { Embed } from "./embeddings/voyage.ts";
import { recordFeedback } from "./queue.ts";
import { MIN_PER_CLASS } from "./ranking/train.ts";
import { createScheduledRun } from "./scheduledRun.ts";

const url = process.env.DATABASE_URL;

/** Every feed answers 304 Not Modified, so fetching adds nothing and needs no network. */
const notModified = async () => new Response(null, { status: 304 });

function recordingLog() {
  const errors: unknown[][] = [];
  return { log: { info: () => {}, error: (...args: unknown[]) => errors.push(args) }, errors };
}

const embed: Embed = async (texts) =>
  texts.map(() => Array.from({ length: EMBEDDING_DIMENSIONS }, () => 0.5));

describe.runIf(url)("createScheduledRun", () => {
  const { db, sql } = createDb(url ?? "");
  afterAll(() => sql.end());

  async function addArticle(tx: Tx) {
    const [source] = await tx
      .insert(sources)
      .values({ kind: "feed", title: "scheduled", url: "https://example.com/scheduled" })
      .returning({ id: sources.id });
    if (!source) throw new Error("no source");
    const [article] = await tx
      .insert(articles)
      .values({ sourceId: source.id, externalId: "scheduled", title: "Scheduled" })
      .returning({ id: articles.id });
    if (!article) throw new Error("no article");
    return article.id;
  }

  const embeddingOf = (tx: Tx, id: number) =>
    tx.select().from(articleEmbeddings).where(eq(articleEmbeddings.articleId, id));

  it("embeds new articles after fetching", async () => {
    await inRollback(db, async (tx) => {
      const id = await addArticle(tx);
      const { log } = recordingLog();
      await createScheduledRun(tx, notModified, { embed, model: "fake" }, log)();
      expect(await embeddingOf(tx, id)).toHaveLength(1);
    });
  });

  it("groups new articles into stories once they are embedded", async () => {
    await inRollback(db, async (tx) => {
      const id = await addArticle(tx);
      const { log } = recordingLog();
      await createScheduledRun(tx, notModified, { embed, model: "fake" }, log)();
      const [article] = await tx.select().from(articles).where(eq(articles.id, id));
      expect(article?.storyId).toBe(id);
    });
  });

  it("only fetches without an embedding key", async () => {
    await inRollback(db, async (tx) => {
      const id = await addArticle(tx);
      const { log } = recordingLog();
      await createScheduledRun(tx, notModified, undefined, log)();
      expect(await embeddingOf(tx, id)).toEqual([]);
    });
  });

  it("looks for sites for Explore, also without an embedding key", async () => {
    await inRollback(db, async (tx) => {
      const { log, errors } = recordingLog();
      await createScheduledRun(tx, notModified, undefined, log)();
      // The directories answer 304 too, which is as far as it gets without a network.
      expect(errors.map(([line]) => line)).toEqual([
        "explore: looking for random sites failed:",
        "explore: looking for lemmy sites failed:",
      ]);
    });
  });

  it("embeds the posts it found for Explore", async () => {
    await inRollback(db, async (tx) => {
      const embedded: string[] = [];
      const recording: Embed = async (texts) => {
        embedded.push(...texts);
        return embed(texts);
      };
      const { log } = recordingLog();
      const found = "Post of a stranger";
      // The directory is read once the sources are fetched and embedded.
      const fetchFn = async (input: string | URL | Request) => {
        if (String(input).includes("smallweb")) {
          const [source] = await tx
            .insert(sources)
            .values({ kind: "feed", title: "s", url: "https://s.example/", followed: false })
            .returning({ id: sources.id });
          await tx
            .insert(articles)
            .values({ sourceId: source?.id ?? 0, externalId: "found", title: found });
        }
        return notModified();
      };
      await createScheduledRun(tx, fetchFn, { embed: recording, model: "fake" }, log)();
      expect(embedded.join("\n")).toContain(found);
    });
  });

  it("logs a failed embed as an embed failure", async () => {
    await inRollback(db, async (tx) => {
      await addArticle(tx);
      const { log, errors } = recordingLog();
      const failing: Embed = async () => {
        throw new Error("Voyage HTTP 503");
      };
      await createScheduledRun(tx, notModified, { embed: failing, model: "fake" }, log)();
      expect(errors).toContainEqual(["embed: run failed:", new Error("Voyage HTTP 503")]);
    });
  });

  it("trains a preference model once there are enough swipes", async () => {
    await inRollback(db, async (tx) => {
      await tx.delete(preferenceModels);
      const [source] = await tx
        .insert(sources)
        .values({ kind: "feed", title: "trained", url: "https://example.com/trained" })
        .returning({ id: sources.id });
      if (!source) throw new Error("no source");
      const rows = await tx
        .insert(articles)
        .values(
          Array.from({ length: 2 * MIN_PER_CLASS }, (_, i) => ({
            sourceId: source.id,
            externalId: `trained-${i}`,
            title: `Trained ${i}`,
          })),
        )
        .returning({ id: articles.id });
      for (const [i, row] of rows.entries()) {
        await recordFeedback(tx, {
          articleId: row.id,
          gesture: i % 2 ? "swipeLeft" : "swipeRight",
        });
      }
      // A different axis per article ("Trained 3" → axis 3), so likes and dislikes differ.
      const spread: Embed = async (texts) =>
        texts.map((text) => {
          const axis = Number(/Trained (\d+)/.exec(text)?.[1] ?? 0);
          return Array.from({ length: EMBEDDING_DIMENSIONS }, (_, j) => (j === axis ? 1 : 0));
        });
      const { log } = recordingLog();
      await createScheduledRun(tx, notModified, { embed: spread, model: "fake" }, log)();
      expect(await tx.select().from(preferenceModels)).toHaveLength(1);
    });
  });
});
