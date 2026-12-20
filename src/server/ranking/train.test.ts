import { afterAll, describe, expect, it } from "vitest";
import { createDb, type Tx } from "../../db/client.ts";
import { inRollback } from "../../db/rollback.ts";
import {
  articleEmbeddings,
  articles,
  EMBEDDING_DIMENSIONS,
  preferenceModels,
  sources,
} from "../../db/schema.ts";
import { recordFeedback, undoFeedback } from "../queue.ts";
import { latestModel, loadExamples, MIN_PER_CLASS, retrainIfStale } from "./train.ts";

const url = process.env.DATABASE_URL;
const silent = { info: () => {}, error: () => {} };
const MODEL = "fake";

/** A unit vector along axis `i`: articles about topic 0 vs topic 1. */
const axis = (i: number) =>
  Array.from({ length: EMBEDDING_DIMENSIONS }, (_, j) => (j === i ? 1 : 0));

let sourceCount = 0;

/** Articles about `topic`, embedded unless `embedded` is false. */
async function addArticles(tx: Tx, count: number, topic: number, embedded = true) {
  sourceCount += 1;
  const [source] = await tx
    .insert(sources)
    .values({
      kind: "feed",
      title: `train-${topic}`,
      url: `https://example.com/train/${sourceCount}`,
    })
    .returning({ id: sources.id });
  if (!source) throw new Error("no source");
  const rows = await tx
    .insert(articles)
    .values(
      Array.from({ length: count }, (_, i) => ({
        sourceId: source.id,
        externalId: `train-${topic}-${i}`,
        title: `Topic ${topic} #${i}`,
      })),
    )
    .returning({ id: articles.id });
  const ids = rows.map((r) => r.id);
  if (embedded) await embed(tx, ids, topic);
  return ids;
}

async function embed(tx: Tx, ids: number[], topic: number, model = MODEL) {
  await tx
    .insert(articleEmbeddings)
    .values(ids.map((articleId) => ({ articleId, model, embedding: axis(topic) })))
    .onConflictDoUpdate({ target: articleEmbeddings.articleId, set: { model } });
}

async function rate(tx: Tx, ids: readonly number[], gesture: "swipeLeft" | "swipeRight") {
  for (const id of ids) await recordFeedback(tx, { articleId: id, gesture });
}

/** Swipes that make a trainable set: enough of both kinds. */
async function trainable(tx: Tx) {
  await rate(tx, await addArticles(tx, MIN_PER_CLASS, 0), "swipeRight");
  await rate(tx, await addArticles(tx, MIN_PER_CLASS, 1), "swipeLeft");
}

describe.runIf(url)("training", () => {
  const { db, sql } = createDb(url ?? "");
  afterAll(() => sql.end());

  it("labels each article by its latest gesture, most recent first", async () => {
    await inRollback(db, async (tx) => {
      const [changedMind, liked] = await addArticles(tx, 2, 0);
      if (changedMind === undefined || liked === undefined) throw new Error("no articles");
      await recordFeedback(tx, { articleId: changedMind, gesture: "swipeRight" });
      await recordFeedback(tx, { articleId: liked, gesture: "scrolledToEnd" });
      await recordFeedback(tx, { articleId: changedMind, gesture: "swipeLeft" });

      const examples = await loadExamples(tx, MODEL);
      const ours = examples.filter((e) => e.articleId === changedMind || e.articleId === liked);
      expect(ours.map((e) => [e.articleId, e.liked])).toEqual([
        [changedMind, false],
        [liked, true],
      ]);
      expect(ours[0]?.embedding).toHaveLength(EMBEDDING_DIMENSIONS);
      expect((await loadExamples(tx, MODEL, 1)).map((e) => e.articleId)).toEqual([changedMind]);
      expect((await loadExamples(tx, "other-model")).some((e) => e.articleId === liked)).toBe(
        false,
      );
    });
  });

  // Like CI, these assume the test database holds no swipes of its own (real swipes
  // live only in production).
  it("waits for enough likes and dislikes, then trains once", async () => {
    await inRollback(db, async (tx) => {
      await tx.delete(preferenceModels);
      expect(await retrainIfStale(tx, MODEL, silent)).toBe(false);
      await rate(tx, await addArticles(tx, MIN_PER_CLASS, 0), "swipeRight");
      const dislikes = await addArticles(tx, MIN_PER_CLASS, 1);
      await rate(tx, dislikes.slice(1), "swipeLeft");
      expect(await retrainIfStale(tx, MODEL, silent)).toBe(false);

      await rate(tx, dislikes.slice(0, 1), "swipeLeft");
      expect(await retrainIfStale(tx, MODEL, silent)).toBe(true);
      const model = await latestModel(tx);
      expect(model?.embeddingModel).toBe(MODEL);
      expect(model?.weights[0]).toBeGreaterThan(0);
      expect(model?.weights[1]).toBeLessThan(0);
      expect(await retrainIfStale(tx, MODEL, silent)).toBe(false);
    });
  });

  it("retrains after a new swipe", async () => {
    await inRollback(db, async (tx) => {
      await tx.delete(preferenceModels);
      await trainable(tx);
      expect(await retrainIfStale(tx, MODEL, silent)).toBe(true);
      await rate(tx, await addArticles(tx, 1, 0), "swipeRight");
      expect(await retrainIfStale(tx, MODEL, silent)).toBe(true);
    });
  });

  it("retrains when a rated article gets its embedding later", async () => {
    await inRollback(db, async (tx) => {
      await tx.delete(preferenceModels);
      const late = await addArticles(tx, 1, 0, false);
      await rate(tx, late, "swipeRight");
      await trainable(tx);
      expect(await retrainIfStale(tx, MODEL, silent)).toBe(true);
      expect(await retrainIfStale(tx, MODEL, silent)).toBe(false);
      await embed(tx, late, 0);
      expect(await retrainIfStale(tx, MODEL, silent)).toBe(true);
    });
  });

  it("ignores a late embedding on an article whose rating was undone", async () => {
    await inRollback(db, async (tx) => {
      await tx.delete(preferenceModels);
      const undone = await addArticles(tx, 1, 0, false);
      await rate(tx, undone, "swipeRight");
      for (const articleId of undone) await undoFeedback(tx, { articleId });
      await trainable(tx);
      expect(await retrainIfStale(tx, MODEL, silent)).toBe(true);
      await embed(tx, undone, 0);
      expect(await retrainIfStale(tx, MODEL, silent)).toBe(false);
    });
  });

  it("notices a late embedding even past the example cap", async () => {
    await inRollback(db, async (tx) => {
      await tx.delete(preferenceModels);
      const cap = 2 * MIN_PER_CLASS;
      await trainable(tx);
      const late = await addArticles(tx, 1, 0, false);
      await rate(tx, late, "swipeRight");
      expect(await retrainIfStale(tx, MODEL, silent, cap)).toBe(true);
      await embed(tx, late, 0);
      // Training still uses `cap` examples, but one more rated article is embedded.
      expect(await retrainIfStale(tx, MODEL, silent, cap)).toBe(true);
    });
  });

  it("retrains for a new embedding model, on its embeddings only", async () => {
    await inRollback(db, async (tx) => {
      await tx.delete(preferenceModels);
      await trainable(tx);
      expect(await retrainIfStale(tx, MODEL, silent)).toBe(true);
      // Nothing is embedded by the new model yet: too few examples to train on.
      expect(await retrainIfStale(tx, "new-model", silent)).toBe(false);
      expect((await latestModel(tx))?.embeddingModel).toBe(MODEL);
    });
  });
});
