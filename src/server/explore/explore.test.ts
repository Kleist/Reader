import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { createDb, type Tx } from "../../db/client.ts";
import { inRollback } from "../../db/rollback.ts";
import { articles, exploredSites, sources } from "../../db/schema.ts";
import { queueResponseSchema } from "../../shared/reader.ts";
import { createApp } from "../app.ts";
import { loadQueue, loadSourceCounts, recordFeedback, undoFeedback } from "../queue.ts";
import { createSource, listSources, updateSource } from "../sources.ts";
import { exploreRoutes } from "./explore.ts";

const url = process.env.DATABASE_URL;

describe.runIf(url)("Explore API", () => {
  const { db, sql } = createDb(url ?? "");
  afterAll(() => sql.end());

  /** A site on trial with two posts, in a database without other articles. */
  const withTrialSite = (
    fn: (tx: Tx, site: { sourceId: number; first: number; second: number }) => Promise<void>,
  ) =>
    inRollback(db, async (tx) => {
      await tx.update(sources).set({ enabled: false });
      const [source] = await tx
        .insert(sources)
        .values({ kind: "feed", title: "New", url: "https://new.example/feed", followed: false })
        .returning({ id: sources.id });
      if (!source) throw new Error("no source");
      await tx.insert(exploredSites).values({
        site: "new.example",
        reason: "liked",
        viaTitle: "The way here",
        sourceId: source.id,
      });
      const [first, second] = await tx
        .insert(articles)
        .values(
          ["first", "second"].map((title) => ({ sourceId: source.id, externalId: title, title })),
        )
        .returning({ id: articles.id });
      if (!first || !second) throw new Error("no articles");
      await fn(tx, { sourceId: source.id, first: first.id, second: second.id });
    });

  const explored = async (tx: Tx) =>
    queueResponseSchema.parse(await (await exploreRoutes(tx).request("/explore")).json()).articles;
  const ids = (posts: { id: number }[]) => posts.map((post) => post.id).sort((a, b) => a - b);
  const isFollowed = async (tx: Tx, id: number) =>
    (await listSources(tx)).some((source) => source.id === id);

  it("lists posts of sites on trial, and only there", async () => {
    await withTrialSite(async (tx, { sourceId, first, second }) => {
      const posts = await explored(tx);
      expect(ids(posts)).toEqual([first, second]);
      expect(posts[0]).toMatchObject({
        sourceTitle: "New",
        found: { reason: "liked", viaTitle: "The way here" },
      });
      expect(await loadQueue(tx)).toEqual([]);
      expect(await loadSourceCounts(tx, "queue")).toEqual({ counts: [], total: 0 });
      expect(await isFollowed(tx, sourceId)).toBe(false);
    });
  });

  it("only hides a post that is disliked", async () => {
    await withTrialSite(async (tx, { sourceId, first, second }) => {
      await recordFeedback(tx, { articleId: first, gesture: "swipeLeft" });
      expect(ids(await explored(tx))).toEqual([second]);
      expect(await isFollowed(tx, sourceId)).toBe(false);
    });
  });

  it.each(["swipeRight", "scrolledToEnd", "love"] as const)(
    "adds the site to the sources on %s, and moves its other posts to the queue",
    async (gesture) => {
      await withTrialSite(async (tx, { sourceId, first, second }) => {
        await recordFeedback(tx, { articleId: first, gesture });
        expect(await isFollowed(tx, sourceId)).toBe(true);
        expect(await explored(tx)).toEqual([]);
        expect(ids(await loadQueue(tx))).toEqual([second]);
      });
    },
  );

  it("takes the site out of the sources again when the like is undone", async () => {
    await withTrialSite(async (tx, { sourceId, first, second }) => {
      await recordFeedback(tx, { articleId: first, gesture: "swipeRight" });
      await recordFeedback(tx, { articleId: second, gesture: "swipeRight" });
      // The first like is the one that added it.
      await undoFeedback(tx, { articleId: second });
      expect(await isFollowed(tx, sourceId)).toBe(true);
      await undoFeedback(tx, { articleId: first });
      expect(await isFollowed(tx, sourceId)).toBe(false);
      expect(ids(await explored(tx))).toEqual([first, second]);
    });
  });

  it("keeps the site while another of its posts is liked", async () => {
    await withTrialSite(async (tx, { sourceId, first, second }) => {
      await recordFeedback(tx, { articleId: first, gesture: "swipeRight" });
      await recordFeedback(tx, { articleId: second, gesture: "love" });
      await undoFeedback(tx, { articleId: first });
      expect(await isFollowed(tx, sourceId)).toBe(true);
      await undoFeedback(tx, { articleId: second });
      expect(await isFollowed(tx, sourceId)).toBe(false);
    });
  });

  it("keeps a source the owner has edited since", async () => {
    await withTrialSite(async (tx, { sourceId, first }) => {
      await recordFeedback(tx, { articleId: first, gesture: "swipeRight" });
      await updateSource(tx, sourceId, { title: "Renamed" });
      await undoFeedback(tx, { articleId: first });
      expect(await isFollowed(tx, sourceId)).toBe(true);
    });
  });

  it("lets the kinds take turns, however old the random picks are", async () => {
    await withTrialSite(async (tx, { first, second }) => {
      const [source] = await tx
        .insert(sources)
        .values({ kind: "feed", title: "Old", url: "https://old.example/feed", followed: false })
        .returning({ id: sources.id });
      if (!source) throw new Error("no source");
      await tx
        .insert(exploredSites)
        .values({ site: "old.example", reason: "random", sourceId: source.id });
      const [old] = await tx
        .insert(articles)
        .values({
          sourceId: source.id,
          externalId: "old",
          title: "old",
          publishedAt: new Date(Date.now() - 200 * 86_400_000),
        })
        .returning({ id: articles.id });
      expect((await explored(tx)).map((post) => post.id)).toEqual([second, old?.id, first]);
    });
  });

  it("keeps a source the owner added by hand, whatever is undone", async () => {
    await withTrialSite(async (tx, { sourceId, first }) => {
      const added = await createSource(tx, {
        kind: "feed",
        title: "Mine",
        url: "https://new.example/feed",
      });
      expect(added).toMatchObject({ id: sourceId, title: "Mine" });
      await recordFeedback(tx, { articleId: first, gesture: "swipeRight" });
      await undoFeedback(tx, { articleId: first });
      expect(await isFollowed(tx, sourceId)).toBe(true);
      const [site] = await tx
        .select()
        .from(exploredSites)
        .where(eq(exploredSites.sourceId, sourceId));
      expect(site?.followedByArticleId).toBeNull();
    });
  });

  it("is private", async () => {
    const app = createApp({
      auth: {
        githubClientId: "id",
        githubClientSecret: "secret",
        sessionSecret: "s".repeat(32),
        allowedGithubUserId: 1,
        secureCookies: true,
      },
      db,
    });
    expect((await app.request("/api/explore")).status).toBe(401);
  });
});
