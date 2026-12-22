import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { createDb } from "../../db/client.ts";
import { inRollback } from "../../db/rollback.ts";
import { articles, sources } from "../../db/schema.ts";
import { type FetchedArticle, storeArticles } from "./store.ts";

const url = process.env.DATABASE_URL;

function article(externalId: string, title = `Title ${externalId}`): FetchedArticle {
  return {
    externalId,
    title,
    url: `https://example.com/${externalId}`,
    author: null,
    contentHtml: "<p>Synthetic</p>",
    publishedAt: new Date("2026-01-01T00:00:00Z"),
  };
}

describe.runIf(url)("storeArticles", () => {
  const { db, sql } = createDb(url ?? "");
  afterAll(() => sql.end());

  it("adds new articles once and leaves stored ones untouched on re-fetch", async () => {
    await inRollback(db, async (tx) => {
      const [source] = await tx
        .insert(sources)
        .values({ kind: "feed", title: "Test", url: "https://example.com/store-test" })
        .returning({ id: sources.id });
      if (!source) throw new Error("no source");

      expect(await storeArticles(tx, source.id, [article("a"), article("b")])).toBe(2);
      const readAt = new Date("2026-02-01T00:00:00Z");
      await tx
        .update(articles)
        .set({ readAt, readLater: true })
        .where(eq(articles.externalId, "a"));

      const again = [article("a", "Edited title"), article("b"), article("c"), article("c")];
      expect(await storeArticles(tx, source.id, again)).toBe(1);

      const rows = await tx
        .select()
        .from(articles)
        .where(eq(articles.sourceId, source.id))
        .orderBy(articles.externalId);
      expect(rows.map((r) => r.externalId)).toEqual(["a", "b", "c"]);
      expect(rows[0]).toMatchObject({ title: "Title a", readAt, readLater: true });
    });
  });

  it("stores an article with NUL characters, without them", async () => {
    await inRollback(db, async (tx) => {
      const [source] = await tx
        .insert(sources)
        .values({ kind: "feed", title: "Test", url: "https://example.com/store-nul" })
        .returning({ id: sources.id });
      if (!source) throw new Error("no source");
      const broken = { ...article("a", "Ti\0tle"), author: "A\0B", contentHtml: "<p>Te\0xt</p>" };

      expect(await storeArticles(tx, source.id, [broken, article("b")])).toBe(2);

      const [stored] = await tx
        .select()
        .from(articles)
        .where(eq(articles.sourceId, source.id))
        .orderBy(articles.externalId);
      expect(stored).toMatchObject({ title: "Title", author: "AB", contentHtml: "<p>Text</p>" });
    });
  });

  it("stores nothing for an empty fetch", async () => {
    expect(await storeArticles(db, 1, [])).toBe(0);
  });
});
