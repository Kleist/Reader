import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { createDb, type Tx } from "../../db/client.ts";
import { inRollback } from "../../db/rollback.ts";
import {
  articleEmbeddings,
  articles,
  EMBEDDING_DIMENSIONS,
  feedbackEvents,
  preferenceModels,
  sources,
} from "../../db/schema.ts";
import { sigmoid } from "./logistic.ts";
import { loadPredictions, measureQuality, PERIOD_SIZE, type Prediction } from "./quality.ts";

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute));

const predict = (score: number, liked: boolean, count: number): Prediction[] =>
  Array.from({ length: count }, () => ({ score, liked, ratedAt: at(0) }));

describe("measureQuality", () => {
  it("is perfect when every like scored above every dislike", () => {
    const { ordering } = measureQuality([...predict(0.6, true, 10), ...predict(0.55, false, 10)]);
    expect(ordering?.rate).toBe(1);
    // Twenty cards don't prove it.
    expect(ordering?.margin).toBeGreaterThan(0.05);
  });

  it("is a coin toss when all score the same, however lopsided the ratings", () => {
    const { ordering } = measureQuality([...predict(0.9, true, 90), ...predict(0.9, false, 10)]);
    expect(ordering?.rate).toBe(0.5);
    expect(ordering?.margin).toBeGreaterThan(0.1);
  });

  it("counts the pairs in the right order", () => {
    // Half of the likes are above all dislikes, the others below.
    const { ordering } = measureQuality([
      ...predict(0.9, true, 10),
      ...predict(0.5, false, 10),
      ...predict(0.1, true, 30),
    ]);
    expect(ordering?.rate).toBe(0.25);
  });

  it("does not judge the order from a handful of dislikes", () => {
    const quality = measureQuality([...predict(0.9, true, 50), ...predict(0.1, false, 9)]);
    expect(quality.ordering).toBeNull();
    expect(quality).toMatchObject({ total: 59, liked: 50 });
  });

  it("puts a score in the band of its rounded percentage", () => {
    const { bands } = measureQuality([
      ...predict(0.796, true, 1),
      ...predict(0.794, false, 1),
      ...predict(0, false, 2),
    ]);
    expect(bands).toEqual([
      { from: 80, total: 1, liked: 1 },
      { from: 60, total: 1, liked: 0 },
      { from: 40, total: 0, liked: 0 },
      { from: 20, total: 0, liked: 0 },
      { from: 0, total: 2, liked: 0 },
    ]);
  });

  it("measures each full period on its own, newest first", () => {
    const half = PERIOD_SIZE / 2;
    const { periods } = measureQuality([
      ...predict(0.9, true, half),
      ...predict(0.1, false, half),
      ...predict(0.1, true, half),
      ...predict(0.9, false, half),
      ...predict(0.9, true, PERIOD_SIZE - 1),
    ]);
    expect(periods.map((p) => p.ordering?.rate)).toEqual([1, 0]);
  });
});

const url = process.env.DATABASE_URL;
const MODEL = "fake";
const axis = (i: number, length = 1) =>
  Array.from({ length: EMBEDDING_DIMENSIONS }, (_, j) => (j === i ? length : 0));

/** A model that scores topic 0 at `weight`, trained at a minute. */
async function addModel(tx: Tx, weight: number, minute: number, sourceBias = {}) {
  await tx.insert(preferenceModels).values({
    trainedAt: at(minute),
    lastFeedbackEventId: 0,
    exampleCount: 10,
    ratedEmbeddedCount: 10,
    embeddingModel: MODEL,
    weights: axis(0, weight),
    bias: 0.5,
    sourceBias,
  });
}

let created = 0;

async function addSource(tx: Tx) {
  created += 1;
  const [source] = await tx
    .insert(sources)
    .values({ kind: "feed", title: "Quality", url: `https://example.com/quality/${created}` })
    .returning({ id: sources.id });
  if (!source) throw new Error("no source");
  return source.id;
}

/** An article embedded on topic 0, as strongly as `strength` says. */
async function addArticle(
  tx: Tx,
  sourceId: number,
  {
    model = MODEL,
    strength = 1,
    ...values
  }: Partial<typeof articles.$inferInsert> & {
    model?: string;
    strength?: number;
  } = {},
) {
  created += 1;
  const [article] = await tx
    .insert(articles)
    .values({ sourceId, externalId: `quality-${created}`, title: "An article", ...values })
    .returning({ id: articles.id });
  if (!article) throw new Error("no article");
  await tx
    .insert(articleEmbeddings)
    .values({ articleId: article.id, model, embedding: axis(0, strength) });
  return article.id;
}

async function rate(tx: Tx, articleId: number, label: 1 | -1 | null, minute: number) {
  const gesture = label === null ? "undo" : label === 1 ? "swipeRight" : "swipeLeft";
  await tx.insert(feedbackEvents).values({ articleId, gesture, label, createdAt: at(minute) });
}

describe.runIf(url)("loadPredictions", () => {
  const { db, sql } = createDb(url ?? "");
  afterAll(() => sql.end());

  /** Runs on a source of its own, with no models but the test's. */
  const withSource = (fn: (tx: Tx, sourceId: number) => Promise<void>) =>
    inRollback(db, async (tx) => {
      await tx.delete(preferenceModels);
      await fn(tx, await addSource(tx));
    });

  /** Predictions as [logit, liked]. */
  const load = async (tx: Tx) =>
    (await loadPredictions(tx)).map(({ score, liked }) => [
      Number(Math.log(score / (1 - score)).toFixed(3)),
      liked,
    ]);

  it("scores each article by the model in use when it was rated", async () => {
    await withSource(async (tx, sourceId) => {
      const early = await addArticle(tx, sourceId);
      const middle = await addArticle(tx, sourceId);
      const late = await addArticle(tx, sourceId);
      await rate(tx, early, 1, 5);
      await addModel(tx, 1, 10);
      await rate(tx, middle, 1, 15);
      await addModel(tx, -2, 20, { [sourceId]: 0.25 });
      await rate(tx, late, -1, 25);
      // Trained on all of them: must not be used for any.
      await addModel(tx, 9, 30);

      expect(await load(tx)).toEqual([
        [-1.25, false],
        [1.5, true],
      ]);
      expect((await loadPredictions(tx))[1]?.score).toBeCloseTo(sigmoid(1.5));
    });
  });

  it("scores an article rated again from before its first rating", async () => {
    await withSource(async (tx, sourceId) => {
      const changedMind = await addArticle(tx, sourceId);
      await addModel(tx, 1, 10);
      await rate(tx, changedMind, 1, 15);
      await rate(tx, changedMind, null, 16);
      await addModel(tx, 9, 20);
      await rate(tx, changedMind, -1, 25);
      expect(await load(tx)).toEqual([[1.5, false]]);
    });
  });

  it("leaves out undone ratings and other embedding models", async () => {
    await withSource(async (tx, sourceId) => {
      await addModel(tx, 1, 10);
      const undone = await addArticle(tx, sourceId);
      await rate(tx, undone, 1, 15);
      await rate(tx, undone, null, 16);
      await rate(tx, await addArticle(tx, sourceId, { model: "other" }), 1, 17);
      expect(await load(tx)).toEqual([]);
    });
  });

  it("counts a story or thread rated with one gesture once, by the score it showed", async () => {
    await withSource(async (tx, sourceId) => {
      await addModel(tx, 1, 10);
      const first = await addArticle(tx, sourceId, { strength: 1 });
      await tx.update(articles).set({ storyId: first }).where(eq(articles.id, first));
      const second = await addArticle(tx, sourceId, { storyId: first, strength: 2 });
      const mail = await addArticle(tx, sourceId, { externalId: "root", strength: 3 });
      const reply = await addArticle(tx, sourceId, { inReplyTo: "root", strength: 4 });
      const single = await addArticle(tx, sourceId, { strength: 5 });
      await rate(tx, first, 1, 15);
      await rate(tx, second, 1, 15);
      await rate(tx, mail, -1, 16);
      await rate(tx, reply, -1, 16);
      await rate(tx, single, -1, 17);
      expect(await load(tx)).toEqual([
        [5.5, false],
        [4.5, false],
        [1.5, true],
      ]);
    });
  });

  it("keeps a story together when its lead is rated again later", async () => {
    await withSource(async (tx, sourceId) => {
      await addModel(tx, 1, 10);
      const lead = await addArticle(tx, sourceId);
      await tx.update(articles).set({ storyId: lead }).where(eq(articles.id, lead));
      const other = await addArticle(tx, sourceId, { storyId: lead, strength: 2 });
      const single = await addArticle(tx, sourceId, { strength: 5 });
      await rate(tx, lead, 1, 15);
      await rate(tx, other, 1, 15);
      await rate(tx, single, 1, 16);
      await rate(tx, lead, -1, 17);
      expect(await load(tx)).toEqual([
        [5.5, true],
        [1.5, false],
      ]);
    });
  });

  it("follows a thread through mails that were rated before the first model", async () => {
    await withSource(async (tx, sourceId) => {
      const root = await addArticle(tx, sourceId, { externalId: "root" });
      const early = await addArticle(tx, sourceId, { externalId: "early", inReplyTo: "root" });
      await rate(tx, root, 1, 5);
      await rate(tx, early, 1, 5);
      await addModel(tx, 1, 10);
      const toRoot = await addArticle(tx, sourceId, { inReplyTo: "root" });
      const toEarly = await addArticle(tx, sourceId, { inReplyTo: "early", strength: 2 });
      await rate(tx, toRoot, 1, 15);
      await rate(tx, toEarly, 1, 15);
      expect(await load(tx)).toEqual([[2.5, true]]);
    });
  });
});
