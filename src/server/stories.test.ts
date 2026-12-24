import { inArray } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { createDb, type Tx } from "../db/client.ts";
import { inRollback } from "../db/rollback.ts";
import { articleEmbeddings, articles, EMBEDDING_DIMENSIONS, sources } from "../db/schema.ts";
import { groupStories, linkKey } from "./stories.ts";

describe("linkKey", () => {
  it("ignores what does not change the page", () => {
    const key = linkKey("https://example.com/a?id=1");
    expect(linkKey("http://www.example.com/a/?utm_source=feed&id=1&fbclid=x#top")).toBe(key);
  });

  it("tells pages apart", () => {
    const key = linkKey("https://example.com/a?id=1");
    expect(linkKey("https://example.com/a?id=2")).not.toBe(key);
    expect(linkKey("https://example.com/b?id=1")).not.toBe(key);
    expect(linkKey("https://example.org/a?id=1")).not.toBe(key);
  });

  it("is null for a front page, no link and an invalid one", () => {
    expect(linkKey("https://example.com/?utm_source=x")).toBeNull();
    expect(linkKey(null)).toBeNull();
    expect(linkKey("not a url")).toBeNull();
  });
});

const url = process.env.DATABASE_URL;
const log = { info: () => {}, error: () => {} };

/** A unit vector at an angle, so two of them are cos(difference) alike. */
function atAngle(degrees: number): number[] {
  const radians = (degrees * Math.PI) / 180;
  return Array.from({ length: EMBEDDING_DIMENSIONS }, (_, i) =>
    i === 0 ? Math.cos(radians) : i === 1 ? Math.sin(radians) : 0,
  );
}

describe.runIf(url)("groupStories", () => {
  const { db, sql } = createDb(url ?? "");
  afterAll(() => sql.end());

  async function addSource(
    tx: Tx,
    title: string,
    values: { followed?: boolean; url?: string } = {},
  ) {
    const [source] = await tx
      .insert(sources)
      .values({ kind: "feed", title, url: `https://example.com/${title}`, ...values })
      .returning({ id: sources.id });
    if (!source) throw new Error("no source");
    return source.id;
  }

  type Options = {
    daysAgo?: number;
    angle?: number;
    url?: string;
    inReplyTo?: string;
    model?: string;
  };
  let count = 0;
  async function addArticle(
    tx: Tx,
    sourceId: number,
    { daysAgo = 0, angle, url = undefined, inReplyTo, model = "fake" }: Options,
  ) {
    const externalId = `story-${count++}`;
    const [article] = await tx
      .insert(articles)
      .values({
        sourceId,
        externalId,
        title: externalId,
        url: url ?? null,
        inReplyTo: inReplyTo ?? null,
        publishedAt: new Date(Date.now() - daysAgo * 86_400_000),
      })
      .returning({ id: articles.id });
    if (!article) throw new Error("no article");
    if (angle !== undefined) {
      await tx
        .insert(articleEmbeddings)
        .values({ articleId: article.id, model, embedding: atAngle(angle) });
    }
    return article.id;
  }

  async function storiesOf(tx: Tx, ids: number[]) {
    const rows = await tx
      .select({ id: articles.id, storyId: articles.storyId })
      .from(articles)
      .where(inArray(articles.id, ids));
    return ids.map((id) => rows.find((row) => row.id === id)?.storyId);
  }

  it("groups articles that are alike, and keeps others apart", async () => {
    await inRollback(db, async (tx) => {
      const [a, b] = [await addSource(tx, "a"), await addSource(tx, "b")];
      const first = await addArticle(tx, a, { daysAgo: 1, angle: 0 });
      const same = await addArticle(tx, b, { angle: 10 });
      const other = await addArticle(tx, b, { angle: 90 });
      expect(await groupStories(tx, log)).toBe(1);
      expect(await storiesOf(tx, [first, same, other])).toEqual([first, first, other]);
    });
  });

  it("asks for more likeness within one site, whatever the source, than across sites", async () => {
    await inRollback(db, async (tx) => {
      const [a, b] = [await addSource(tx, "a"), await addSource(tx, "b")];
      const on = (site: string, daysAgo: number, angle: number) => ({
        url: `https://${site}/${daysAgo}`,
        daysAgo,
        angle,
      });
      const first = await addArticle(tx, a, on("WWW.One.example", 0.3, 0));
      // 40° apart is a similarity of 0.77: enough for another site, not for the same one.
      const sameSite = await addArticle(tx, b, on("one.example", 0.2, 40));
      const otherSite = await addArticle(tx, b, on("two.example", 0.1, -40));
      await groupStories(tx, log);
      expect(await storiesOf(tx, [first, sameSite, otherSite])).toEqual([first, sameSite, first]);
    });
  });

  it("adds later articles to a story from an earlier run", async () => {
    await inRollback(db, async (tx) => {
      const source = await addSource(tx, "a");
      const first = await addArticle(tx, source, { daysAgo: 2, angle: 0 });
      await groupStories(tx, log);
      const later = await addArticle(tx, source, { angle: 5 });
      await groupStories(tx, log);
      expect(await storiesOf(tx, [first, later])).toEqual([first, first]);
    });
  });

  it("does not join articles that are too far apart in time", async () => {
    await inRollback(db, async (tx) => {
      const source = await addSource(tx, "a");
      const old = await addArticle(tx, source, { daysAgo: 5, angle: 0 });
      const now = await addArticle(tx, source, { angle: 0 });
      await groupStories(tx, log);
      expect(await storiesOf(tx, [old, now])).toEqual([old, now]);
    });
  });

  it("compares with the story as a whole, so a chain does not grow without end", async () => {
    await inRollback(db, async (tx) => {
      const source = await addSource(tx, "a");
      const first = await addArticle(tx, source, { daysAgo: 0.3, angle: 0 });
      const second = await addArticle(tx, source, { daysAgo: 0.2, angle: 30 });
      // 30° from the second, but 60° from the first.
      const third = await addArticle(tx, source, { daysAgo: 0.1, angle: 60 });
      await groupStories(tx, log);
      expect(await storiesOf(tx, [first, second, third])).toEqual([first, first, third]);
    });
  });

  it("does not compare embeddings from different models", async () => {
    await inRollback(db, async (tx) => {
      const source = await addSource(tx, "a");
      const first = await addArticle(tx, source, { daysAgo: 1, angle: 0, model: "old" });
      const second = await addArticle(tx, source, { angle: 0 });
      await groupStories(tx, log);
      expect(await storiesOf(tx, [first, second])).toEqual([first, second]);
    });
  });

  it("groups the same link from two sources, also without embeddings", async () => {
    await inRollback(db, async (tx) => {
      const [a, b] = [await addSource(tx, "a"), await addSource(tx, "b")];
      const blog = await addArticle(tx, a, { daysAgo: 6, url: "https://blog.example/post" });
      const shared = await addArticle(tx, b, {
        url: "https://www.blog.example/post/?utm_medium=x",
      });
      const alone = await addArticle(tx, b, { url: "https://blog.example/other" });
      expect(await groupStories(tx, log)).toBe(1);
      const [blogStory, sharedStory, aloneStory] = await storiesOf(tx, [blog, shared, alone]);
      expect(blogStory).not.toBeNull();
      expect(sharedStory).toBe(blogStory);
      expect(aloneStory).toBeNull();
    });
  });

  it("does not group a source whose items all link to one page", async () => {
    await inRollback(db, async (tx) => {
      const source = await addSource(tx, "a");
      const url = "https://example.com/changelog";
      const first = await addArticle(tx, source, { url, angle: 0 });
      const second = await addArticle(tx, source, { url, angle: 90 });
      await groupStories(tx, log);
      expect(await storiesOf(tx, [first, second])).toEqual([first, second]);
    });
  });

  it("leaves out mailing lists and Explore", async () => {
    await inRollback(db, async (tx) => {
      const list = await addSource(tx, "list");
      const explore = await addSource(tx, "explore", { followed: false });
      const patches = await addSource(tx, "patches", { url: "https://lore.kernel.org/x/?x=A" });
      const ids = [
        await addArticle(tx, list, { angle: 0 }),
        await addArticle(tx, list, { angle: 0, inReplyTo: "parent" }),
        await addArticle(tx, explore, { angle: 0 }),
        await addArticle(tx, patches, { angle: 0 }),
        await addArticle(tx, patches, { angle: 0 }),
      ];
      expect(await groupStories(tx, log)).toBe(0);
      expect(await storiesOf(tx, ids)).toEqual([null, null, null, null, null]);
    });
  });
});
