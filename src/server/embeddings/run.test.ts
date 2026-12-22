import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { createDb, type Executor } from "../../db/client.ts";
import { inRollback } from "../../db/rollback.ts";
import { articleEmbeddings, articles, EMBEDDING_DIMENSIONS, sources } from "../../db/schema.ts";
import { embedPendingArticles } from "./run.ts";
import { type Embed, EmbedRejectedError } from "./voyage.ts";

const url = process.env.DATABASE_URL;
const silent = { info: () => {}, error: () => {} };

/** A fake model: every text becomes a vector filled with its length, so tests can tell them apart. */
function fakeEmbed() {
  const seen: string[][] = [];
  const embed: Embed = async (texts) => {
    seen.push([...texts]);
    return texts.map((text) => Array.from({ length: EMBEDDING_DIMENSIONS }, () => text.length));
  };
  return { embed, seen };
}

async function addSource(db: Executor, title: string, enabled = true) {
  const [source] = await db
    .insert(sources)
    .values({ kind: "feed", title, url: `https://example.com/embed/${title}`, enabled })
    .returning({ id: sources.id });
  if (!source) throw new Error("no source");
  return source.id;
}

async function addArticles(db: Executor, sourceId: number, count: number) {
  const rows = await db
    .insert(articles)
    .values(
      Array.from({ length: count }, (_, i) => ({
        sourceId,
        externalId: `embed-${sourceId}-${i}`,
        title: `Article ${"x".repeat(i)}`,
        contentHtml: "<p>Synthetic</p>",
      })),
    )
    .returning({ id: articles.id });
  return rows.map((row) => row.id);
}

describe.runIf(url)("embedPendingArticles", () => {
  const { db, sql: client } = createDb(url ?? "");
  afterAll(() => client.end());

  it("embeds each article from an enabled source once, in batches", async () => {
    await inRollback(db, async (tx) => {
      // Embed whatever an earlier test run or dev data left pending, so only ours remain.
      await embedPendingArticles(tx, fakeEmbed().embed, silent, { model: "old", maxBatches: 1000 });
      const on = await addArticles(tx, await addSource(tx, "on"), 5);
      const off = await addArticles(tx, await addSource(tx, "off", false), 2);

      const { embed, seen } = fakeEmbed();
      const embedded = await embedPendingArticles(tx, embed, silent, {
        model: "fake-model",
        batchSize: 2,
      });
      expect(embedded).toBe(5);
      expect(seen.map((batch) => batch.length)).toEqual([2, 2, 1]);
      expect(seen[0]?.[0]).toBe("Article xxxx\non\n\nSynthetic");

      const rows = await tx
        .select()
        .from(articleEmbeddings)
        .where(inArray(articleEmbeddings.articleId, [...on, ...off]));
      expect(rows.map((r) => r.articleId).sort()).toEqual([...on].sort());
      const first = rows.find((r) => r.articleId === on[0]);
      expect(first?.model).toBe("fake-model");
      expect(first?.embedding).toHaveLength(EMBEDDING_DIMENSIONS);
      expect(first?.embedding[0]).toBe("Article \non\n\nSynthetic".length);

      const again = fakeEmbed();
      expect(await embedPendingArticles(tx, again.embed, silent, { model: "fake-model" })).toBe(0);
      expect(again.seen).toEqual([]);
    });
  });

  it("embeds an article again once its text has changed, keeping the old one until then", async () => {
    await inRollback(db, async (tx) => {
      await embedPendingArticles(tx, fakeEmbed().embed, silent, { model: "old", maxBatches: 1000 });
      const [id = 0] = await addArticles(tx, await addSource(tx, "changed"), 1);
      const options = { model: "fake-model" };
      await embedPendingArticles(tx, fakeEmbed().embed, silent, options);
      const stored = async () =>
        (await tx.select().from(articleEmbeddings).where(eq(articleEmbeddings.articleId, id)))[0]
          ?.embedding[0];
      const before = await stored();

      await tx
        .update(articles)
        .set({ contentHtml: "<p>Much longer text</p>", contentChangedAt: sql`clock_timestamp()` })
        .where(eq(articles.id, id));
      const failing: Embed = async () => {
        throw new Error("down");
      };
      await expect(embedPendingArticles(tx, failing, silent, options)).rejects.toThrow("down");
      expect(await stored()).toBe(before);

      expect(await embedPendingArticles(tx, fakeEmbed().embed, silent, options)).toBe(1);
      expect(await stored()).toBe("Article \nchanged\n\nMuch longer text".length);
      expect(await embedPendingArticles(tx, fakeEmbed().embed, silent, options)).toBe(0);
    });
  });

  it("refuses a reply with the wrong number of embeddings", async () => {
    await inRollback(db, async (tx) => {
      await embedPendingArticles(tx, fakeEmbed().embed, silent, { model: "old", maxBatches: 1000 });
      await addArticles(tx, await addSource(tx, "short"), 2);
      const short: Embed = async (texts) => (await fakeEmbed().embed(texts)).slice(1);
      await expect(
        embedPendingArticles(tx, short, silent, { model: "fake-model" }),
      ).rejects.toThrow("Got 1 embeddings for 2 articles");
    });
  });

  it("stops after maxBatches, leaving the rest for the next run", async () => {
    await inRollback(db, async (tx) => {
      await embedPendingArticles(tx, fakeEmbed().embed, silent, { model: "old", maxBatches: 1000 });
      await addArticles(tx, await addSource(tx, "backlog"), 5);
      const options = { model: "fake-model", batchSize: 2, maxBatches: 1 };
      expect(await embedPendingArticles(tx, fakeEmbed().embed, silent, options)).toBe(2);
      expect(await embedPendingArticles(tx, fakeEmbed().embed, silent, options)).toBe(2);
    });
  });

  it("skips an article the model refuses, and embeds the rest of its batch", async () => {
    await inRollback(db, async (tx) => {
      await embedPendingArticles(tx, fakeEmbed().embed, silent, { model: "old", maxBatches: 1000 });
      const ids = await addArticles(tx, await addSource(tx, "refused"), 3);
      const { embed: good } = fakeEmbed();
      // Refuses any request that contains the article titled "Article x".
      const picky: Embed = async (texts) => {
        if (texts.some((text) => text.startsWith("Article x\n"))) {
          throw new EmbedRejectedError("Voyage HTTP 400: bad input");
        }
        return good(texts);
      };
      const skip = new Set<number>();
      const options = { model: "fake-model", skip };
      expect(await embedPendingArticles(tx, picky, silent, options)).toBe(2);
      expect([...skip]).toEqual([ids[1]]);
      // The next run neither retries it nor gets stuck on it.
      expect(await embedPendingArticles(tx, picky, silent, options)).toBe(0);
    });
  });

  it("stores nothing when the model fails", async () => {
    await inRollback(db, async (tx) => {
      await embedPendingArticles(tx, fakeEmbed().embed, silent, { model: "old", maxBatches: 1000 });
      const ids = await addArticles(tx, await addSource(tx, "failing"), 1);
      const failing: Embed = async () => {
        throw new Error("Voyage HTTP 500");
      };
      await expect(
        embedPendingArticles(tx, failing, silent, { model: "fake-model" }),
      ).rejects.toThrow("Voyage HTTP 500");
      const [id] = ids;
      if (id === undefined) throw new Error("no article");
      const rows = await tx
        .select()
        .from(articleEmbeddings)
        .where(eq(articleEmbeddings.articleId, id));
      expect(rows).toEqual([]);
    });
  });
});
