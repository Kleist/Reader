import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { createDb, type Executor } from "../../db/client.ts";
import { inRollback } from "../../db/rollback.ts";
import { articles, sources } from "../../db/schema.ts";
import { loadQueue } from "../queue.ts";
import { type FetchedArticle, READER_VERSION, storeArticles } from "./store.ts";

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

/** Makes the source's articles look stored by an older version of the reading code. */
const outdate = (db: Executor, sourceId: number) =>
  db.update(articles).set({ readerVersion: 0 }).where(eq(articles.sourceId, sourceId));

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

  it("links mails stored without their parent, so their thread becomes one card", async () => {
    await inRollback(db, async (tx) => {
      const [source] = await tx
        .insert(sources)
        .values({ kind: "feed", title: "Test", url: "https://example.com/store-links" })
        .returning({ id: sources.id });
      if (!source) throw new Error("no source");
      const patch = article("patch", "[PATCH] widget: Fix it");
      const reply = article("reply", "Re: [PATCH] widget: Fix it");
      await storeArticles(tx, source.id, [patch, reply]);
      const cards = () => loadQueue(tx, { sourceId: source.id });
      expect(await cards()).toHaveLength(2);

      await outdate(tx, source.id);
      const linked = { ...reply, inReplyTo: "patch" };
      expect(await storeArticles(tx, source.id, [patch, linked])).toBe(0);

      const [card, ...others] = await cards();
      expect(others).toEqual([]);
      expect(card?.messages?.map((m) => m.title)).toEqual([patch.title, reply.title]);

      // A link that is already there is kept.
      await outdate(tx, source.id);
      await storeArticles(tx, source.id, [reply]);
      expect(await cards()).toHaveLength(1);
    });
  });

  it("updates what an older reader version stored, but not what the owner did with it", async () => {
    await inRollback(db, async (tx) => {
      const [source] = await tx
        .insert(sources)
        .values({ kind: "feed", title: "Test", url: "https://example.com/store-revise" })
        .returning({ id: sources.id });
      if (!source) throw new Error("no source");
      const full = "<p>All of it</p>";
      const other = "<p>Please accept cookies</p>";
      const unread = { readAt: null, readLater: false };
      const read = { readAt: new Date("2026-02-01T00:00:00Z"), readLater: false };
      const saved = { readAt: null, readLater: true };
      // Stored content, state, content read again, content kept.
      const cases = {
        "unread teaser": ["Teaser.", unread, full, full],
        "read teaser": ["Teaser.", read, full, full],
        "saved teaser": ["Teaser.", saved, full, full],
        "saved empty": [null, saved, full, full],
        "read empty, as if stripped": [null, read, full, null],
        "unread full": [full, unread, other, other],
        "read full": [full, read, other, full],
        "saved full": [full, saved, other, full],
        "page gone": [full, unread, "Teaser.", full],
        unchanged: [full, unread, full, full],
      } as const;
      for (const [id, [contentHtml, state]] of Object.entries(cases)) {
        await storeArticles(tx, source.id, [{ ...article(id), author: "Ada", contentHtml }]);
        await tx.update(articles).set(state).where(eq(articles.externalId, id));
      }
      await outdate(tx, source.id);

      const again = Object.entries(cases).map(([id, [, , contentHtml]]) => ({
        ...article(id),
        contentHtml,
        url: null,
        publishedAt: new Date(),
      }));
      expect(await storeArticles(tx, source.id, again)).toBe(0);

      const rows = await tx.select().from(articles).where(eq(articles.sourceId, source.id));
      const byId = new Map(rows.map((row) => [row.externalId, row]));
      for (const [id, [before, state, , after]] of Object.entries(cases)) {
        const { url: storedUrl, publishedAt } = article(id);
        const row = byId.get(id);
        expect(row, id).toMatchObject({
          ...state,
          contentHtml: after,
          author: "Ada",
          url: storedUrl,
          publishedAt,
          readerVersion: READER_VERSION,
        });
        expect(row?.contentChangedAt !== null, id).toBe(before !== after);
      }
    });
  });

  it("stores nothing for an empty fetch", async () => {
    expect(await storeArticles(db, 1, [])).toBe(0);
  });
});
