import { eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { afterAll, describe, expect, it } from "vitest";
import { createDb, type Executor, type Tx } from "../db/client.ts";
import { inRollback } from "../db/rollback.ts";
import {
  articleEmbeddings,
  articles,
  EMBEDDING_DIMENSIONS,
  feedbackEvents,
  preferenceModels,
  sources,
} from "../db/schema.ts";
import {
  articleResponseSchema,
  queueResponseSchema,
  readingListResponseSchema,
  sourceCountsResponseSchema,
} from "../shared/reader.ts";
import { createApp } from "./app.ts";
import type { AuthConfig } from "./env.ts";
import {
  loadArticle,
  loadHistory,
  loadQueue,
  loadReadingList,
  loadSourceCounts,
  QUEUE_LIMIT,
  recordFeedback,
  undoFeedback,
} from "./queue.ts";
import { startSession } from "./session.ts";

const url = process.env.DATABASE_URL;

const auth: AuthConfig = {
  githubClientId: "test-client-id",
  githubClientSecret: "test-client-secret",
  sessionSecret: "s".repeat(32),
  allowedGithubUserId: 583231,
  secureCookies: true,
};

/** A valid session cookie for the allowed account, made the way the login callback makes one. */
async function sessionCookie(): Promise<string> {
  const res = await new Hono()
    .get("/", async (c) => {
      await startSession(
        c,
        { id: auth.allowedGithubUserId, login: "owner" },
        {
          secret: auth.sessionSecret,
          secure: true,
        },
      );
      return c.body(null);
    })
    .request("/");
  return res.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ");
}

async function addSource(db: Executor, title: string, enabled = true) {
  const [source] = await db
    .insert(sources)
    .values({ kind: "feed", title, url: `https://example.com/${title}`, enabled })
    .returning({ id: sources.id });
  if (!source) throw new Error("no source");
  return source.id;
}

async function addArticle(
  db: Executor,
  sourceId: number,
  externalId: string,
  publishedAt: Date | null,
) {
  const [article] = await db
    .insert(articles)
    .values({ sourceId, externalId, title: `Title ${externalId}`, publishedAt })
    .returning({ id: articles.id });
  if (!article) throw new Error("no article");
  return article.id;
}

describe.runIf(url)("reading queue", () => {
  const { db, sql } = createDb(url ?? "");
  afterAll(() => sql.end());

  // Dated in the future so other rows in a shared dev database can't push these past the limit.
  it("lists unrated articles from enabled sources, newest first", async () => {
    await inRollback(db, async (tx) => {
      const on = await addSource(tx, "queue-on");
      const off = await addSource(tx, "queue-off", false);
      const old = await addArticle(tx, on, "old", new Date("2099-01-01T00:00:00Z"));
      const recent = await addArticle(tx, on, "new", new Date("2099-03-01T00:00:00Z"));
      const rated = await addArticle(tx, on, "rated", new Date("2099-02-01T00:00:00Z"));
      await addArticle(tx, off, "disabled", new Date("2099-04-01T00:00:00Z"));
      await recordFeedback(tx, { articleId: rated, gesture: "swipeLeft" });

      const queue = await loadQueue(tx, { limit: 3 });
      expect(queue.map((a) => a.id).slice(0, 2)).toEqual([recent, old]);
      expect(queue.some((a) => a.title === "Title disabled")).toBe(false);
      expect(queue[0]).toMatchObject({
        sourceTitle: "queue-on",
        publishedAt: "2099-03-01T00:00:00.000Z",
      });
    });
  });

  it("ranks by the latest model's score, with an age penalty", async () => {
    await inRollback(db, async (tx) => {
      await tx.delete(preferenceModels);
      const axis = (i: number) =>
        Array.from({ length: EMBEDDING_DIMENSIONS }, (_, j) => (j === i ? 1 : 0));
      const source = await addSource(tx, "ranked");
      const day = 86_400_000;
      const now = Date.now();
      const likedOld = await addArticle(tx, source, "liked-old", new Date(now - 30 * day));
      const likedToday = await addArticle(tx, source, "liked-today", new Date(now - day / 24));
      const dislikedToday = await addArticle(
        tx,
        source,
        "disliked-today",
        new Date(now - day / 48),
      );
      const unembedded = await addArticle(tx, source, "unembedded", new Date(now - 2 * day));
      const otherModel = await addArticle(tx, source, "other-model", new Date(now - 3 * day));
      const stale = await addArticle(tx, source, "stale", new Date(now - 365 * day));
      await tx.insert(articleEmbeddings).values([
        { articleId: otherModel, model: "older-model", embedding: axis(0) },
        { articleId: stale, model: "fake", embedding: axis(0) },
        { articleId: likedOld, model: "fake", embedding: axis(0) },
        { articleId: likedToday, model: "fake", embedding: axis(0) },
        { articleId: dislikedToday, model: "fake", embedding: axis(1) },
      ]);
      // Likes topic 0 (+10, clamped to +4), dislikes topic 1 (-3); this source is neutral.
      const weights = axis(0).map((x, j) => (j === 1 ? -3 : 10 * x));
      await tx.insert(preferenceModels).values({
        lastFeedbackEventId: 0,
        exampleCount: 0,
        ratedEmbeddedCount: 0,
        embeddingModel: "fake",
        weights,
        bias: 0,
        sourceBias: { [String(source)]: 0 },
      });

      const queue = await loadQueue(tx, { limit: 10_000 });
      const ours = [likedOld, likedToday, dislikedToday, unembedded, otherModel, stale];
      const order = queue.map((a) => a.id).filter((id) => ours.includes(id));
      // Clamped score minus ln(1 + age in days): liked today ≈ 4, liked a month ago
      // ≈ 4 - 3.4, not embedded 2 days ago ≈ 0 - 1.1, embedded by another model
      // 3 days ago ≈ 0 - 1.4, liked a year ago ≈ 4 - 5.9 (10 - 5.9 unclamped would
      // come second), disliked today ≈ -3.
      expect(order).toEqual([likedToday, likedOld, unembedded, otherModel, stale, dislikedToday]);
    });
  });

  it("stores each gesture with its label and applies it to the article", async () => {
    await inRollback(db, async (tx) => {
      const source = await addSource(tx, "feedback");
      const liked = await addArticle(tx, source, "liked", null);
      const disliked = await addArticle(tx, source, "disliked", null);
      const read = await addArticle(tx, source, "read", null);
      const loved = await addArticle(tx, source, "loved", null);

      expect(await recordFeedback(tx, { articleId: liked, gesture: "swipeRight" })).toBe(true);
      expect(await recordFeedback(tx, { articleId: disliked, gesture: "swipeLeft" })).toBe(true);
      expect(await recordFeedback(tx, { articleId: read, gesture: "scrolledToEnd" })).toBe(true);
      expect(await recordFeedback(tx, { articleId: loved, gesture: "love" })).toBe(true);

      const events = await tx
        .select({
          articleId: feedbackEvents.articleId,
          gesture: feedbackEvents.gesture,
          label: feedbackEvents.label,
        })
        .from(feedbackEvents)
        .innerJoin(articles, eq(articles.id, feedbackEvents.articleId))
        .where(eq(articles.sourceId, source));
      expect(events).toHaveLength(4);
      expect(events).toContainEqual({ articleId: liked, gesture: "swipeRight", label: 1 });
      expect(events).toContainEqual({ articleId: disliked, gesture: "swipeLeft", label: -1 });
      expect(events).toContainEqual({ articleId: read, gesture: "scrolledToEnd", label: 1 });
      expect(events).toContainEqual({ articleId: loved, gesture: "love", label: 1 });

      const rows = await tx
        .select({ id: articles.id, readAt: articles.readAt, readLater: articles.readLater })
        .from(articles)
        .where(eq(articles.sourceId, source));
      const byId = new Map(rows.map((r) => [r.id, r]));
      expect(byId.get(liked)).toMatchObject({ readAt: null, readLater: true });
      expect(byId.get(disliked)?.readAt).toBeInstanceOf(Date);
      expect(byId.get(read)).toMatchObject({ readLater: false });
      expect(byId.get(read)?.readAt).toBeInstanceOf(Date);
      expect(byId.get(loved)).toMatchObject({ readLater: false });
      expect(byId.get(loved)?.readAt).toBeInstanceOf(Date);
    });
  });

  it("stores nothing for an unknown article", async () => {
    await inRollback(db, async (tx) => {
      expect(await recordFeedback(tx, { articleId: 2 ** 40, gesture: "swipeRight" })).toBe(false);
    });
  });

  it("undo puts a rated article back in the queue, unread and not saved", async () => {
    await inRollback(db, async (tx) => {
      const source = await addSource(tx, "undo");
      const id = await addArticle(tx, source, "undo", new Date("2099-05-01T00:00:00Z"));
      await recordFeedback(tx, { articleId: id, gesture: "swipeRight" });
      expect((await loadQueue(tx)).some((a) => a.id === id)).toBe(false);

      expect(await undoFeedback(tx, { articleId: id })).toBe(true);
      expect((await loadQueue(tx)).some((a) => a.id === id)).toBe(true);
      const [row] = await tx
        .select({ readAt: articles.readAt, readLater: articles.readLater })
        .from(articles)
        .where(eq(articles.id, id));
      expect(row).toEqual({ readAt: null, readLater: false });

      // Rated again after the undo, it leaves the queue again.
      await recordFeedback(tx, { articleId: id, gesture: "scrolledToEnd" });
      expect((await loadQueue(tx)).some((a) => a.id === id)).toBe(false);

      const events = await tx
        .select({ gesture: feedbackEvents.gesture, label: feedbackEvents.label })
        .from(feedbackEvents)
        .where(eq(feedbackEvents.articleId, id))
        .orderBy(feedbackEvents.id);
      expect(events).toEqual([
        { gesture: "swipeRight", label: 1 },
        { gesture: "undo", label: null },
        { gesture: "scrolledToEnd", label: 1 },
      ]);
    });
  });

  it("undo stores nothing when there is no rating to undo", async () => {
    await inRollback(db, async (tx) => {
      const source = await addSource(tx, "undo-twice");
      const unrated = await addArticle(tx, source, "unrated", null);
      const rated = await addArticle(tx, source, "rated", null);
      await recordFeedback(tx, { articleId: rated, gesture: "swipeLeft" });

      expect(await undoFeedback(tx, { articleId: unrated })).toBe(true);
      expect(await undoFeedback(tx, { articleId: rated })).toBe(true);
      expect(await undoFeedback(tx, { articleId: rated })).toBe(true);
      expect(await undoFeedback(tx, { articleId: 2 ** 40 })).toBe(false);

      const events = await tx
        .select({ articleId: feedbackEvents.articleId, gesture: feedbackEvents.gesture })
        .from(feedbackEvents)
        .innerJoin(articles, eq(articles.id, feedbackEvents.articleId))
        .where(eq(articles.sourceId, source));
      expect(events).toEqual([
        { articleId: rated, gesture: "swipeLeft" },
        { articleId: rated, gesture: "undo" },
      ]);
    });
  });

  it("serves the queue and takes feedback over the API when signed in", async () => {
    const cookie = await sessionCookie();
    await inRollback(db, async (tx) => {
      const app = createApp({ auth, db: tx });
      const source = await addSource(tx, "api");
      const id = await addArticle(tx, source, "api", new Date("2099-01-01T00:00:00Z"));

      const queue = await app.request("/api/queue", { headers: { cookie } });
      expect(queue.status).toBe(200);
      const body = queueResponseSchema.parse(await queue.json());
      expect(body.articles[0]?.id).toBe(id);

      const post = (payload: unknown) =>
        app.request("/api/feedback", {
          method: "POST",
          headers: { cookie, "content-type": "application/json" },
          body: JSON.stringify(payload),
        });
      expect((await post({ articleId: id, gesture: "swipeRight" })).status).toBe(204);
      expect((await post({ articleId: id, gesture: "shrug" })).status).toBe(400);
      expect((await post({ articleId: 2 ** 40, gesture: "swipeLeft" })).status).toBe(404);

      const after = queueResponseSchema.parse(
        await (await app.request("/api/queue", { headers: { cookie } })).json(),
      );
      expect(after.articles.some((a) => a.id === id)).toBe(false);

      const undo = (payload: unknown) =>
        app.request("/api/feedback/undo", {
          method: "POST",
          headers: { cookie, "content-type": "application/json" },
          body: JSON.stringify(payload),
        });
      expect((await undo({ articleId: id })).status).toBe(204);
      expect((await undo({ articleId: "x" })).status).toBe(400);
      expect((await undo({ articleId: 2 ** 40 })).status).toBe(404);
      const undone = queueResponseSchema.parse(
        await (await app.request("/api/queue", { headers: { cookie } })).json(),
      );
      expect(undone.articles.some((a) => a.id === id)).toBe(true);
    });
  });

  it("loads all read-later articles, most likely interesting first", async () => {
    await inRollback(db, async (tx) => {
      await tx.delete(preferenceModels);
      const axis = (i: number) =>
        Array.from({ length: EMBEDDING_DIMENSIONS }, (_, j) => (j === i ? 1 : 0));
      const source = await addSource(tx, "reading-list");
      const day = 86_400_000;
      const now = Date.now();
      const likedOld = await addArticle(tx, source, "saved-liked-old", new Date(now - 60 * day));
      const neutralNew = await addArticle(tx, source, "saved-neutral-new", new Date(now - day));
      const dislikedNew = await addArticle(
        tx,
        source,
        "saved-disliked-new",
        new Date(now - day / 2),
      );
      const skipped = await addArticle(tx, source, "skipped", new Date(now));
      const read = await addArticle(tx, source, "read", new Date(now));
      await tx.insert(articleEmbeddings).values([
        { articleId: likedOld, model: "fake", embedding: axis(0) },
        { articleId: dislikedNew, model: "fake", embedding: axis(1) },
      ]);
      const weights = Array.from({ length: EMBEDDING_DIMENSIONS }, (_, j) =>
        j === 0 ? 3 : j === 1 ? -3 : 0,
      );
      await tx.insert(preferenceModels).values({
        lastFeedbackEventId: 0,
        exampleCount: 10,
        ratedEmbeddedCount: 10,
        embeddingModel: "fake",
        weights,
        bias: 0,
        sourceBias: {},
      });
      await recordFeedback(tx, { articleId: likedOld, gesture: "swipeRight" });
      await recordFeedback(tx, { articleId: neutralNew, gesture: "swipeRight" });
      await recordFeedback(tx, { articleId: dislikedNew, gesture: "swipeRight" });
      await recordFeedback(tx, { articleId: skipped, gesture: "swipeLeft" });
      await recordFeedback(tx, { articleId: read, gesture: "scrolledToEnd" });

      const list = await loadReadingList(tx);
      const mine = list.filter((a) => a.sourceTitle === "reading-list").map((a) => a.id);
      expect(mine).toEqual([likedOld, neutralNew, dislikedNew]);
    });
  });

  it("removes saved articles from the reading list when marked read or dismissed", async () => {
    await inRollback(db, async (tx) => {
      const source = await addSource(tx, "reading-list-actions");
      const now = Date.now();
      const markedRead = await addArticle(tx, source, "marked-read", new Date(now));
      const dismissed = await addArticle(tx, source, "dismissed", new Date(now - 1000));
      const kept = await addArticle(tx, source, "kept", new Date(now - 2000));
      await recordFeedback(tx, { articleId: markedRead, gesture: "swipeRight" });
      await recordFeedback(tx, { articleId: dismissed, gesture: "swipeRight" });
      await recordFeedback(tx, { articleId: kept, gesture: "swipeRight" });

      await recordFeedback(tx, { articleId: markedRead, gesture: "scrolledToEnd" });
      await recordFeedback(tx, { articleId: dismissed, gesture: "swipeLeft" });

      const list = await loadReadingList(tx);
      const mine = list.filter((a) => a.sourceTitle === "reading-list-actions").map((a) => a.id);
      expect(mine).toEqual([kept]);
    });
  });

  it("lists rated articles with their latest rating, most recently rated first", async () => {
    await inRollback(db, async (tx) => {
      const source = await addSource(tx, "history");
      const now = Date.now();
      const loved = await addArticle(tx, source, "loved", new Date(now));
      const disliked = await addArticle(tx, source, "disliked", new Date(now));
      const undone = await addArticle(tx, source, "undone", new Date(now));
      const unrated = await addArticle(tx, source, "unrated", new Date(now));
      await recordFeedback(tx, { articleId: loved, gesture: "swipeRight" });
      await recordFeedback(tx, { articleId: disliked, gesture: "swipeLeft" });
      await recordFeedback(tx, { articleId: undone, gesture: "swipeRight" });
      await undoFeedback(tx, { articleId: undone });
      await recordFeedback(tx, { articleId: loved, gesture: "love" });

      const mine = (list: { sourceTitle: string; id: number; rating: string | null }[]) =>
        list.filter((a) => a.sourceTitle === "history").map((a) => [a.id, a.rating]);
      expect(mine(await loadHistory(tx))).toEqual([
        [loved, "love"],
        [disliked, "swipeLeft"],
      ]);
      expect(mine(await loadHistory(tx, { loved: true }))).toEqual([[loved, "love"]]);
      expect((await loadArticle(tx, disliked))?.rating).toBe("swipeLeft");
      expect((await loadArticle(tx, unrated))?.rating).toBeNull();
      expect((await loadQueue(tx)).find((a) => a.id === undone)?.rating).toBeNull();
    });
  });

  it("scores articles with the model's predicted chance of a like", async () => {
    await inRollback(db, async (tx) => {
      await tx.delete(preferenceModels);
      const source = await addSource(tx, "scores");
      const embedded = await addArticle(tx, source, "embedded", new Date("2099-02-01T00:00:00Z"));
      const plain = await addArticle(tx, source, "plain", new Date("2099-02-01T00:00:00Z"));
      expect((await loadArticle(tx, embedded))?.score).toBeNull();

      const embedding = Array.from({ length: EMBEDDING_DIMENSIONS }, (_, j) => (j === 0 ? 1 : 0));
      await tx.insert(articleEmbeddings).values({ articleId: embedded, model: "fake", embedding });
      await tx.insert(preferenceModels).values({
        lastFeedbackEventId: 0,
        exampleCount: 10,
        ratedEmbeddedCount: 10,
        embeddingModel: "fake",
        weights: Array.from({ length: EMBEDDING_DIMENSIONS }, (_, j) => (j === 0 ? 2 : 0)),
        bias: -1,
        sourceBias: {},
      });

      const queue = await loadQueue(tx);
      expect(queue.find((a) => a.id === embedded)?.score).toBeCloseTo(1 / (1 + Math.exp(-1)));
      expect(queue.find((a) => a.id === plain)?.score).toBeNull();
    });
  });

  it("serves the history and loved articles over the API when signed in", async () => {
    const cookie = await sessionCookie();
    await inRollback(db, async (tx) => {
      const app = createApp({ auth, db: tx });
      const source = await addSource(tx, "api-history");
      const id = await addArticle(tx, source, "loved", new Date("2099-01-01T00:00:00Z"));
      await recordFeedback(tx, { articleId: id, gesture: "love" });

      for (const path of ["/api/history", "/api/loved"]) {
        const res = await app.request(path, { headers: { cookie } });
        expect(res.status).toBe(200);
        const body = readingListResponseSchema.parse(await res.json());
        expect(body.articles.find((a) => a.id === id)?.rating).toBe("love");
      }
      expect((await app.request("/api/history")).status).toBe(401);
    });
  });

  it("filters every list by source over the API", async () => {
    const cookie = await sessionCookie();
    await inRollback(db, async (tx) => {
      const app = createApp({ auth, db: tx });
      const wanted = await addSource(tx, "filter-wanted");
      const other = await addSource(tx, "filter-other");
      const add = async (source: number, name: string) => {
        const ids = {
          unrated: await addArticle(
            tx,
            source,
            `${name}-unrated`,
            new Date("2098-01-01T00:00:00Z"),
          ),
          saved: await addArticle(tx, source, `${name}-saved`, null),
          loved: await addArticle(tx, source, `${name}-loved`, null),
        };
        await recordFeedback(tx, { articleId: ids.saved, gesture: "swipeRight" });
        await recordFeedback(tx, { articleId: ids.loved, gesture: "love" });
        return ids;
      };
      const mine = await add(wanted, "wanted");
      await add(other, "other");
      // A full page of better-placed articles from the other source must not hide this one's.
      await tx.insert(articles).values(
        Array.from({ length: QUEUE_LIMIT }, (_, i) => ({
          sourceId: other,
          externalId: `crowd-${i}`,
          title: `Crowd ${i}`,
          publishedAt: new Date("2099-01-01T00:00:00Z"),
        })),
      );

      const get = (path: string) => app.request(path, { headers: { cookie } });
      const ids = async (path: string) => {
        const res = await get(`${path}?source=${wanted}`);
        expect(res.status).toBe(200);
        return readingListResponseSchema.parse(await res.json()).articles.map((a) => a.id);
      };
      expect(await ids("/api/queue")).toEqual([mine.unrated]);
      expect(await ids("/api/reading-list")).toEqual([mine.saved]);
      expect(await ids("/api/history")).toEqual([mine.loved, mine.saved]);
      expect(await ids("/api/loved")).toEqual([mine.loved]);

      for (const path of ["/api/queue", "/api/reading-list", "/api/history", "/api/loved"]) {
        for (const bad of ["abc", "0", "", "9".repeat(30)]) {
          expect((await get(`${path}?source=${bad}`)).status).toBe(400);
        }
      }
    });
  });

  it("counts each source's articles in a list, beyond the list's cap", async () => {
    const cookie = await sessionCookie();
    await inRollback(db, async (tx) => {
      const app = createApp({ auth, db: tx });
      const source = await addSource(tx, "counted");
      const off = await addSource(tx, "counted-off", false);
      const empty = await addSource(tx, "counted-empty");
      await tx.insert(articles).values(
        Array.from({ length: QUEUE_LIMIT + 5 }, (_, i) => ({
          sourceId: source,
          externalId: `unrated-${i}`,
          title: `Unrated ${i}`,
        })),
      );
      await addArticle(tx, off, "off-unrated", null);
      const gestures = ["swipeRight", "swipeRight", "swipeLeft", "love"] as const;
      for (const [i, gesture] of gestures.entries()) {
        const id = await addArticle(tx, source, `rated-${i}`, null);
        await recordFeedback(tx, { articleId: id, gesture });
      }
      const savedOff = await addArticle(tx, off, "off-saved", null);
      await recordFeedback(tx, { articleId: savedOff, gesture: "swipeRight" });
      const undone = await addArticle(tx, source, "undone", null);
      await recordFeedback(tx, { articleId: undone, gesture: "love" });
      await undoFeedback(tx, { articleId: undone });

      const get = (query: string) =>
        app.request(`/api/source-counts${query}`, { headers: { cookie } });
      const counts = async (list: string) => {
        const res = await get(`?list=${list}`);
        expect(res.status).toBe(200);
        const body = sourceCountsResponseSchema.parse(await res.json());
        return [source, off, empty].map(
          (id) => body.counts.find((row) => row.sourceId === id)?.count ?? 0,
        );
      };
      expect(await counts("queue")).toEqual([QUEUE_LIMIT + 6, 0, 0]);
      expect(await counts("reading-list")).toEqual([2, 1, 0]);
      expect(await counts("history")).toEqual([4, 1, 0]);
      expect(await counts("loved")).toEqual([1, 0, 0]);
      expect((await get("?list=logs")).status).toBe(400);
      expect((await get("")).status).toBe(400);
      expect((await app.request("/api/source-counts?list=queue")).status).toBe(401);
    });
  });

  it("counts a mailing-list thread as the one card it is in the queue", async () => {
    await inRollback(db, async (tx) => {
      const source = await addSource(tx, "counted-threads");
      const mail = async (externalId: string, title: string, inReplyTo: string | null = null) => {
        const [row] = await tx
          .insert(articles)
          .values({ sourceId: source, externalId, title, inReplyTo })
          .returning({ id: articles.id });
        if (!row) throw new Error("no article");
        return row.id;
      };
      await mail("cover", "[PATCH 0/1] Cover");
      await mail("patch", "[PATCH 1/1] Change", "cover");
      const read = await mail("reply", "Re: [PATCH 1/1] Change", "patch");
      await mail("reply-to-reply", "Re: [PATCH 1/1] Change", "reply");
      await mail("reply-to-lost", "Re: Something older", "lost");
      await mail("sibling-to-lost", "Re: Something older", "lost");
      await mail("alone", "A question");
      await recordFeedback(tx, { articleId: read, gesture: "swipeLeft" });

      const cards = await loadQueue(tx, { sourceId: source });
      expect(cards).toHaveLength(3);
      const { counts } = await loadSourceCounts(tx, "queue");
      expect(counts.find((row) => row.sourceId === source)?.count).toBe(cards.length);
    });
  });

  describe("stories", () => {
    /** Two articles about one story, from two sources, and an unrelated older one. */
    async function addStory(tx: Tx) {
      const [a, b] = [await addSource(tx, "story-a"), await addSource(tx, "story-b")];
      const first = await addArticle(tx, a, "first", new Date("2099-03-01T00:00:00Z"));
      const second = await addArticle(tx, b, "second", new Date("2099-03-02T00:00:00Z"));
      const alone = await addArticle(tx, a, "alone", new Date("2099-01-01T00:00:00Z"));
      await tx
        .update(articles)
        .set({ storyId: first })
        .where(inArray(articles.id, [first, second]));
      return { a, b, first, second, alone };
    }

    it("shows a story as one card, led by its best unrated article", async () => {
      await inRollback(db, async (tx) => {
        const { a, first, second, alone } = await addStory(tx);
        const queue = await loadQueue(tx, { limit: 2 });
        expect(queue.map((card) => card.id)).toEqual([second, alone]);
        expect(queue[0]?.story).toMatchObject([
          { id: first, sourceTitle: "story-a", rating: null },
        ]);
        expect(queue[1]?.story).toBeUndefined();
        expect(queueResponseSchema.safeParse({ articles: queue }).success).toBe(true);

        // Narrowed to one source, that source's article leads.
        const filtered = await loadQueue(tx, { sourceId: a });
        expect(filtered.map((card) => card.id)).toEqual([first, alone]);
        expect(filtered[0]?.story).toMatchObject([{ id: second }]);
      });
    });

    it("shows a later article with the rated ones of its story", async () => {
      await inRollback(db, async (tx) => {
        const { first, second } = await addStory(tx);
        await recordFeedback(tx, { articleId: first, gesture: "scrolledToEnd" });
        const [card] = await loadQueue(tx, { limit: 1 });
        expect(card?.id).toBe(second);
        expect(card?.story).toMatchObject([{ id: first, rating: "scrolledToEnd" }]);
      });
    });

    it("lists all unrated articles of a story, but only the latest few rated ones", async () => {
      await inRollback(db, async (tx) => {
        const { a, first } = await addStory(tx);
        const later = [];
        for (let day = 1; day <= 8; day++) {
          const id = await addArticle(tx, a, `later-${day}`, new Date(`2099-04-0${day}`));
          await tx.update(articles).set({ storyId: first }).where(eq(articles.id, id));
          if (day < 8) await recordFeedback(tx, { articleId: id, gesture: "scrolledToEnd" });
          later.push(id);
        }
        const [card] = await loadQueue(tx, { limit: 1 });
        expect(card?.id).toBe(later[7]);
        expect(card?.story?.filter((other) => other.rating)).toHaveLength(5);
        expect(card?.story?.filter((other) => !other.rating)).toHaveLength(2);
      });
    });

    it("leaves out unrated articles from disabled sources, but keeps rated ones", async () => {
      await inRollback(db, async (tx) => {
        const { a, first, second } = await addStory(tx);
        await tx.update(sources).set({ enabled: false }).where(eq(sources.id, a));
        expect((await loadQueue(tx, { limit: 1 }))[0]?.story).toBeUndefined();
        await recordFeedback(tx, { articleId: first, gesture: "love" });
        const [card] = await loadQueue(tx, { limit: 1 });
        expect(card).toMatchObject({ id: second, story: [{ id: first, rating: "love" }] });
      });
    });

    it("counts a story once per source", async () => {
      await inRollback(db, async (tx) => {
        const { a, b, first } = await addStory(tx);
        const third = await addArticle(tx, b, "third", new Date("2099-03-03T00:00:00Z"));
        await tx.update(articles).set({ storyId: first }).where(eq(articles.id, third));
        const { counts, total } = await loadSourceCounts(tx, "queue");
        const countOf = (id: number) => counts.find((row) => row.sourceId === id)?.count;
        expect([countOf(a), countOf(b)]).toEqual([2, 1]);
        // The story is one card for both sources, next to the unrelated article.
        expect(total).toBe(2);
      });
    });
  });

  it("serves the reading list over the API when signed in", async () => {
    const cookie = await sessionCookie();
    await inRollback(db, async (tx) => {
      const app = createApp({ auth, db: tx });
      const source = await addSource(tx, "api-list");
      const id = await addArticle(tx, source, "saved", new Date("2099-01-01T00:00:00Z"));
      await recordFeedback(tx, { articleId: id, gesture: "swipeRight" });

      const res = await app.request("/api/reading-list", { headers: { cookie } });
      expect(res.status).toBe(200);
      const body = readingListResponseSchema.parse(await res.json());
      expect(body.articles.some((a) => a.id === id)).toBe(true);
    });
  });

  it("loads a single article with contentHtml even from a disabled source", async () => {
    await inRollback(db, async (tx) => {
      const off = await addSource(tx, "article-off", false);
      const [inserted] = await tx
        .insert(articles)
        .values({
          sourceId: off,
          externalId: "single",
          title: "Saved from disabled",
          publishedAt: new Date("2099-01-02T00:00:00Z"),
          contentHtml: "<p>Full body</p>",
        })
        .returning({ id: articles.id });
      if (!inserted) throw new Error("no article");

      expect(await loadArticle(tx, inserted.id)).toMatchObject({
        id: inserted.id,
        title: "Saved from disabled",
        sourceTitle: "article-off",
        publishedAt: "2099-01-02T00:00:00.000Z",
        contentHtml: "<p>Full body</p>",
      });
      expect(await loadArticle(tx, 2 ** 40)).toBeNull();
    });
  });

  it("serves a single article over the API when signed in", async () => {
    const cookie = await sessionCookie();
    await inRollback(db, async (tx) => {
      const app = createApp({ auth, db: tx });
      const source = await addSource(tx, "api-article");
      const [inserted] = await tx
        .insert(articles)
        .values({
          sourceId: source,
          externalId: "api-single",
          title: "Single API article",
          publishedAt: new Date("2099-01-03T00:00:00Z"),
          contentHtml: "<p>Hello</p>",
        })
        .returning({ id: articles.id });
      if (!inserted) throw new Error("no article");

      const res = await app.request(`/api/articles/${inserted.id}`, { headers: { cookie } });
      expect(res.status).toBe(200);
      const body = articleResponseSchema.parse(await res.json());
      expect(body.article).toMatchObject({
        id: inserted.id,
        contentHtml: "<p>Hello</p>",
      });

      expect((await app.request("/api/articles/abc", { headers: { cookie } })).status).toBe(400);
      expect((await app.request("/api/articles/0", { headers: { cookie } })).status).toBe(400);
      expect((await app.request(`/api/articles/${2 ** 40}`, { headers: { cookie } })).status).toBe(
        404,
      );
    });
  });

  it("keeps the queue and feedback private", async () => {
    const app = createApp({ auth, db });
    expect((await app.request("/api/articles/1")).status).toBe(401);
    expect((await app.request("/api/queue")).status).toBe(401);
    expect((await app.request("/api/reading-list")).status).toBe(401);
    const res = await app.request("/api/feedback", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ articleId: 1, gesture: "swipeRight" }),
    });
    expect(res.status).toBe(401);
    const undo = await app.request("/api/feedback/undo", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ articleId: 1 }),
    });
    expect(undo.status).toBe(401);
  });

  it("groups a patch series and its replies onto one card, apart from its next version", async () => {
    await inRollback(db, async (tx) => {
      const source = await addSource(tx, "lkml-series");
      const [cover, patch1, patch2, reply1, reply2, next] = await tx
        .insert(articles)
        .values([
          {
            sourceId: source,
            externalId: "series-0",
            title: "[PATCH 0/2] Series cover",
            publishedAt: new Date("2099-05-01T10:00:00Z"),
          },
          {
            sourceId: source,
            externalId: "series-1",
            inReplyTo: "series-0",
            title: "[PATCH 1/2] First patch",
            publishedAt: new Date("2099-05-01T10:01:00Z"),
          },
          {
            sourceId: source,
            externalId: "series-2",
            inReplyTo: "series-0",
            title: "[PATCH 2/2] Second patch",
            publishedAt: new Date("2099-05-01T10:02:00Z"),
          },
          {
            sourceId: source,
            externalId: "series-1-re1",
            inReplyTo: "series-1",
            title: "Re: [PATCH 1/2] First patch",
            publishedAt: new Date("2099-05-01T11:00:00Z"),
          },
          {
            sourceId: source,
            externalId: "series-1-re2",
            inReplyTo: "series-1-re1",
            title: "Re: [PATCH 1/2] First patch",
            publishedAt: new Date("2099-05-01T12:00:00Z"),
          },
          {
            sourceId: source,
            externalId: "series-v2-0",
            inReplyTo: "series-0",
            title: "[PATCH v2 0/2] Series cover",
            publishedAt: new Date("2099-05-01T09:00:00Z"),
          },
        ])
        .returning({ id: articles.id });
      if (!cover || !patch1 || !patch2 || !reply1 || !reply2 || !next)
        throw new Error("missing articles");

      const queue = await loadQueue(tx, { limit: 10 });
      const mine = queue.filter((a) => a.sourceTitle === "lkml-series");
      expect(mine.map((a) => a.title)).toEqual([
        "[PATCH 0/2] Series cover",
        "[PATCH v2 0/2] Series cover",
      ]);
      expect(mine[0]?.messages?.map((m) => m.id)).toEqual([
        cover.id,
        patch1.id,
        patch2.id,
        reply1.id,
        reply2.id,
      ]);
      expect(mine[1]?.messages).toBeUndefined();

      // Patches that are already read are still loaded with a new reply's card.
      for (const { id } of [cover, patch1, patch2, reply1]) {
        await recordFeedback(tx, { articleId: id, gesture: "scrolledToEnd" });
      }
      const [later] = await loadQueue(tx, { sourceId: source });
      expect(later?.title).toBe("[PATCH 0/2] Series cover");
      expect(later?.messages?.map((m) => m.read)).toEqual([true, true, true, true, false]);
    });
  });

  it("fills the queue when one series has more patches than the first candidates", async () => {
    await inRollback(db, async (tx) => {
      const source = await addSource(tx, "lkml-long-series");
      const patch = (n: number) => ({
        sourceId: source,
        externalId: `long-${n}`,
        inReplyTo: n === 0 ? null : "long-0",
        title: `[PATCH ${n}/150] Long series`,
        publishedAt: new Date("2099-05-02T10:00:00Z"),
      });
      const older = (n: number) => ({
        sourceId: source,
        externalId: `older-${n}`,
        title: `[PATCH] Older ${n}`,
        publishedAt: new Date("2099-05-01T10:00:00Z"),
      });
      await tx
        .insert(articles)
        .values([
          ...Array.from({ length: 151 }, (_, n) => patch(n)),
          ...Array.from({ length: 5 }, (_, n) => older(n)),
        ]);

      const queue = await loadQueue(tx, { sourceId: source });

      expect(queue).toHaveLength(6);
      expect(queue[0]?.messages).toHaveLength(151);
      const { counts } = await loadSourceCounts(tx, "queue");
      expect(counts.find((row) => row.sourceId === source)?.count).toBe(6);
    });
  });

  it("shows the read patches of a series whose cover letter was not fetched", async () => {
    await inRollback(db, async (tx) => {
      const source = await addSource(tx, "lkml-lost-cover");
      const [first] = await tx
        .insert(articles)
        .values([
          { sourceId: source, externalId: "a", inReplyTo: "lost", title: "[PATCH 1/2] A" },
          { sourceId: source, externalId: "b", inReplyTo: "lost", title: "[PATCH 2/2] B" },
        ])
        .returning({ id: articles.id });
      if (!first) throw new Error("no article");
      await recordFeedback(tx, { articleId: first.id, gesture: "scrolledToEnd" });

      const [card] = await loadQueue(tx, { sourceId: source });
      expect(card?.messages?.map((m) => m.read)).toEqual([true, false]);
    });
  });

  it("includes a previously read patch as read: true when a new reply arrives", async () => {
    await inRollback(db, async (tx) => {
      const source = await addSource(tx, "lkml-read-parent");
      const [patch1, reply] = await tx
        .insert(articles)
        .values([
          {
            sourceId: source,
            externalId: "read-patch-1",
            title: "[PATCH 1/2] Widget fix",
            publishedAt: new Date("2099-06-01T10:00:00Z"),
          },
          {
            sourceId: source,
            externalId: "read-patch-1-reply",
            inReplyTo: "read-patch-1",
            title: "Re: [PATCH 1/2] Widget fix",
            publishedAt: new Date("2099-06-01T11:00:00Z"),
          },
        ])
        .returning({ id: articles.id });
      if (!patch1 || !reply) throw new Error("missing articles");

      await recordFeedback(tx, { articleId: patch1.id, gesture: "scrolledToEnd" });

      const queue = await loadQueue(tx, { limit: 10 });
      const mine = queue.filter((a) => a.sourceTitle === "lkml-read-parent");
      expect(mine).toHaveLength(1);
      expect(mine[0]?.id).toBe(reply.id);
      expect(mine[0]?.messages?.map((m) => ({ id: m.id, read: m.read }))).toEqual([
        { id: patch1.id, read: true },
        { id: reply.id, read: false },
      ]);

      await recordFeedback(tx, { articleId: reply.id, gesture: "scrolledToEnd" });
      const after = await loadQueue(tx, { limit: 10 });
      expect(after.filter((a) => a.sourceTitle === "lkml-read-parent")).toHaveLength(0);
    });
  });

  it("keeps threads isolated across sources even with identical externalId and inReplyTo", async () => {
    await inRollback(db, async (tx) => {
      const sourceA = await addSource(tx, "lkml-src-a");
      const sourceB = await addSource(tx, "lkml-src-b");
      const [aRoot, aRe1, aRe2, bRoot, bRe] = await tx
        .insert(articles)
        .values([
          {
            sourceId: sourceA,
            externalId: "shared-id-1",
            title: "[PATCH] Source A patch",
            publishedAt: new Date("2099-07-01T10:00:00Z"),
          },
          {
            sourceId: sourceA,
            externalId: "shared-re-1",
            inReplyTo: "shared-id-1",
            title: "Re: [PATCH] Source A patch",
            publishedAt: new Date("2099-07-01T11:00:00Z"),
          },
          {
            sourceId: sourceA,
            externalId: "shared-re-2",
            inReplyTo: "shared-id-1",
            title: "Re: [PATCH] Source A patch",
            publishedAt: new Date("2099-07-01T12:00:00Z"),
          },
          {
            sourceId: sourceB,
            externalId: "shared-id-1",
            title: "[PATCH] Source B patch",
            publishedAt: new Date("2099-07-01T10:05:00Z"),
          },
          {
            sourceId: sourceB,
            externalId: "shared-re-1",
            inReplyTo: "shared-id-1",
            title: "Re: [PATCH] Source B patch",
            publishedAt: new Date("2099-07-01T11:05:00Z"),
          },
        ])
        .returning({ id: articles.id });
      if (!aRoot || !aRe1 || !aRe2 || !bRoot || !bRe) throw new Error("missing articles");

      const queue = await loadQueue(tx, { limit: 10 });
      const cardA = queue.find((a) => a.sourceTitle === "lkml-src-a");
      const cardB = queue.find((a) => a.sourceTitle === "lkml-src-b");
      expect(cardA?.messages?.map((m) => m.id)).toEqual([aRoot.id, aRe1.id, aRe2.id]);
      expect(cardB?.messages?.map((m) => m.id)).toEqual([bRoot.id, bRe.id]);
    });
  });
});
