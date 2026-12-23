import { format } from "node:util";
import { eq, sql as raw } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { createDb, type Tx } from "../../db/client.ts";
import { inRollback } from "../../db/rollback.ts";
import { articles, exploredSites, sources } from "../../db/schema.ts";
import type { ExploreReason } from "../../shared/explore.ts";
import type { Fetch } from "../fetchers/http.ts";
import type { HostLookup } from "../fetchers/publicUrl.ts";
import { recordFeedback, undoFeedback } from "../queue.ts";
import { SMALL_WEB_URL, sameSite } from "./candidates.ts";
import { findSites, POSTS_PER_SITE, SITES_PER_REASON, VISITS_PER_REASON } from "./findSites.ts";

const url = process.env.DATABASE_URL;
const publicLookup: HostLookup = async () => [{ address: "93.184.216.34", family: 4 }];

const feedXml = (title: string) => `<?xml version="1.0"?>
<rss version="2.0"><channel><title>${title}</title>
${[1, 2, 3, 4].map((n) => `<item><title>${title} ${n}</title><link>https://posts.example/${n}</link></item>`).join("")}
</channel></rss>`;

const postHtml = `<h1>A post</h1>${"<p>The post itself, long enough to be taken for an article rather than a menu or a notice.</p>".repeat(10)}`;

/**
 * The web as the tests see it: every page advertises /feed on its own host,
 * except on hosts named in `without`. `smallWeb` is the directory's lines,
 * and `lemmy` the communities on every page of the list of them.
 */
function web({
  smallWeb = [],
  without = [],
  lemmy = [],
}: {
  smallWeb?: string[];
  without?: string[];
  lemmy?: unknown[];
} = {}) {
  const requested: string[] = [];
  const fetchFn: Fetch = async (input) => {
    const target = new URL(String(input));
    if (target.pathname === "/api/v3/community/list") {
      return Response.json({ communities: lemmy.map((community) => ({ community })) });
    }
    requested.push(target.href);
    if (target.href === SMALL_WEB_URL) return new Response(smallWeb.join("\n"));
    if (target.hostname === "posts.example") {
      return new Response(`<html><body><article>${postHtml}</article></body></html>`, {
        headers: { "content-type": "text/html" },
      });
    }
    if (target.pathname === "/feed") return new Response(feedXml(target.hostname));
    if (without.includes(target.hostname)) return new Response("<html></html>");
    return new Response(
      `<html><head><link rel="alternate" type="application/rss+xml" href="/feed"></head></html>`,
    );
  };
  return { fetchFn, requested };
}

/** Random, so Postgres can't compress it to fit an index. */
const longText = (length: number) =>
  Array.from({ length }, () => Math.floor(Math.random() * 36).toString(36)).join("");

const quiet = { info: () => {}, error: () => {} };

describe("sameSite", () => {
  it("matches subdomains either way, but not lookalikes or siblings", () => {
    expect(sameSite("feeds.site.example", "site.example")).toBe(true);
    expect(sameSite("site.example", "feeds.site.example")).toBe(true);
    expect(sameSite("othersite.example", "site.example")).toBe(false);
    expect(sameSite("ann.host.example", "bob.host.example")).toBe(false);
  });
});

describe.runIf(url)("findSites", () => {
  const { db, sql } = createDb(url ?? "");
  afterAll(() => sql.end());

  /** The sites of a development database would get in the way. */
  const inEmptyExplore = (fn: (tx: Tx) => Promise<void>) =>
    inRollback(db, async (tx) => {
      await tx.delete(exploredSites);
      await fn(tx);
    });

  let count = 0;
  async function addArticle(
    tx: Tx,
    kind: "feed" | "hackernews",
    {
      feedUrl,
      ...article
    }: { url: string; contentHtml?: string; title?: string; feedUrl?: string },
  ) {
    count += 1;
    const [source] = await tx
      .insert(sources)
      .values({
        kind,
        title: "s",
        url: kind === "feed" ? (feedUrl ?? `https://own${count}.example/feed`) : null,
      })
      .returning({ id: sources.id });
    if (!source) throw new Error("no source");
    const [row] = await tx
      .insert(articles)
      .values({ sourceId: source.id, externalId: `x${count}`, title: "Via", ...article })
      .returning({ id: articles.id });
    if (!row) throw new Error("no article");
    return row.id;
  }

  /** The sites looked at for a reason, with the source each one got, if any. */
  const rowsFor = (tx: Tx, reason: ExploreReason) =>
    tx
      .select({
        site: exploredSites.site,
        viaTitle: exploredSites.viaTitle,
        sourceId: exploredSites.sourceId,
        title: sources.title,
        url: sources.url,
        followed: sources.followed,
      })
      .from(exploredSites)
      .leftJoin(sources, eq(sources.id, exploredSites.sourceId))
      .where(eq(exploredSites.reason, reason))
      .orderBy(exploredSites.id);

  const postsOf = (tx: Tx, sourceId: number | null | undefined) =>
    tx
      .select({ id: articles.id, title: articles.title, contentHtml: articles.contentHtml })
      .from(articles)
      .where(eq(articles.sourceId, sourceId ?? 0))
      .orderBy(articles.id);

  it("finds sites that liked articles link to, with their newest posts", async () => {
    await inEmptyExplore(async (tx) => {
      const html = `<a href="https://own.example/more">own</a> <a href="https://github.com/x/y">code</a>
        <a class="x" href='https://www.friend.example/unsubscribe/token?a=1'>friend</a> <a href="/x">rel</a>
        submitted by <a href="https://lemmy.example/u/ann">ann</a> to <a href="https://lemmy.example/c/moss">moss</a>`;
      const liked = await addArticle(tx, "feed", {
        url: "https://own.example/1",
        contentHtml: html,
        title: "Liked one",
      });
      await recordFeedback(tx, { articleId: liked, gesture: "swipeRight" });
      await addArticle(tx, "feed", {
        url: "https://own.example/2",
        contentHtml: `<a href="https://unrated.example/">x</a>`,
      });
      const undone = await addArticle(tx, "feed", {
        url: "https://own.example/3",
        contentHtml: `<a href="https://undone.example/">x</a>`,
      });
      await recordFeedback(tx, { articleId: undone, gesture: "swipeRight" });
      await undoFeedback(tx, { articleId: undone });

      const { fetchFn, requested } = web();
      await findSites(tx, fetchFn, quiet, publicLookup);

      // The link itself is never opened.
      expect(requested).toEqual([
        SMALL_WEB_URL,
        "https://www.friend.example/",
        "https://www.friend.example/feed",
        ...[1, 2, 3].map((n) => `https://posts.example/${n}`),
      ]);
      const rows = await rowsFor(tx, "liked");
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        site: "friend.example",
        viaTitle: "Liked one",
        title: "www.friend.example",
        url: "https://www.friend.example/feed",
        followed: false,
      });
      const posts = await postsOf(tx, rows[0]?.sourceId);
      expect(posts).toHaveLength(POSTS_PER_SITE);
      // The feed has only headlines, so the posts' own pages are read.
      expect(posts[0]?.contentHtml).toContain("The post itself");
    });
  });

  it("finds the site a liked Lemmy post links to, not the server it is on", async () => {
    await inEmptyExplore(async (tx) => {
      const liked = await addArticle(tx, "feed", {
        feedUrl: "https://lemmy.example/feeds/c/moss.xml",
        url: "https://linked.example/moss",
        contentHtml: `<a href="https://lemmy.example/post/1">2 comments</a>`,
      });
      await recordFeedback(tx, { articleId: liked, gesture: "love" });
      await findSites(tx, web().fetchFn, quiet, publicLookup);
      expect((await rowsFor(tx, "liked")).map((row) => row.site)).toEqual(["linked.example"]);
    });
  });

  it("finds Hacker News sites, liked ones first, and none that are disliked", async () => {
    await inEmptyExplore(async (tx) => {
      for (const [host, gesture] of [
        ["once", null],
        ["twice", null],
        ["twice", null],
        ["liked", "love"],
        ["disliked", "swipeLeft"],
      ] as const) {
        const articleId = await addArticle(tx, "hackernews", { url: `https://${host}.example/a` });
        if (gesture) await recordFeedback(tx, { articleId, gesture });
      }
      await findSites(tx, web().fetchFn, quiet, publicLookup);
      expect((await rowsFor(tx, "hackernews")).map((row) => row.site)).toEqual([
        "liked.example",
        "twice.example",
        "once.example",
      ]);
    });
  });

  it("picks at random from the directory, without any taste to go by", async () => {
    await inEmptyExplore(async (tx) => {
      const { fetchFn } = web({ smallWeb: ["https://stranger.example/feed"] });
      await findSites(tx, fetchFn, quiet, publicLookup);
      expect(await rowsFor(tx, "random")).toMatchObject([
        { site: "stranger.example", followed: false, viaTitle: null },
      ]);
    });
  });

  it("finds Lemmy communities by their own server's feed", async () => {
    await inEmptyExplore(async (tx) => {
      const community = (name: string, address: string, nsfw = false) => ({
        name,
        title: `The ${name}`,
        nsfw,
        actor_id: address,
      });
      const { fetchFn, requested } = web({
        lemmy: [
          community("moss", "https://one.example/c/moss"),
          community("radio", "https://one.example/c/radio"),
          community("gone", "https://gone.example/c/gone"),
          community("adult", "https://one.example/c/adult", true),
          community("plain", "http://one.example/c/plain"),
          community("kbin", "https://other.example/m/kbin"),
        ],
      });
      const lemmyWeb: Fetch = async (input, init) => {
        const target = new URL(String(input));
        const served = await fetchFn(input, init);
        return target.host === "one.example" && target.pathname.startsWith("/feeds/c/")
          ? new Response(feedXml("One - community"))
          : served;
      };
      await findSites(tx, lemmyWeb, quiet, publicLookup);

      const rows = (await rowsFor(tx, "lemmy")).sort((a, b) => a.site.localeCompare(b.site));
      expect(rows).toMatchObject([
        // Its front page advertises a feed, but not the community's.
        { site: "gone.example/c/gone", sourceId: null },
        {
          site: "one.example/c/moss",
          title: "The moss (one.example)",
          url: "https://one.example/feeds/c/moss.xml",
          followed: false,
        },
        { site: "one.example/c/radio", followed: false },
      ]);
      expect(requested).not.toContain("https://gone.example/");
    });
  });

  it("does not look at a followed site, or revisit one it knows", async () => {
    await inEmptyExplore(async (tx) => {
      await tx
        .insert(sources)
        .values({ kind: "feed", title: "f", url: "https://feeds.followed.example/rss" });
      await addArticle(tx, "hackernews", { url: "https://followed.example/a" });
      await addArticle(tx, "hackernews", { url: "https://feedless.example/a" });
      await addArticle(tx, "hackernews", { url: "https://rated.example/a" });
      const [rated] = await tx
        .insert(sources)
        .values({ kind: "feed", title: "r", url: "https://elsewhere.example/r", followed: false })
        .returning({ id: sources.id });
      await tx
        .insert(exploredSites)
        .values({ site: "rated.example", reason: "liked", sourceId: rated?.id });

      const { fetchFn, requested } = web({ without: ["feedless.example"] });
      await findSites(tx, fetchFn, quiet, publicLookup);
      expect(await rowsFor(tx, "hackernews")).toMatchObject([
        { site: "feedless.example", sourceId: null },
      ]);
      const visits = () => requested.filter((target) => target !== SMALL_WEB_URL).length;
      const before = visits();
      await findSites(tx, fetchFn, quiet, publicLookup);
      expect(visits()).toBe(before);

      // Some days later the site gets another chance.
      await tx
        .update(exploredSites)
        .set({ checkedAt: new Date(Date.now() - 8 * 86_400_000) })
        .where(eq(exploredSites.site, "feedless.example"));
      await findSites(tx, web().fetchFn, quiet, publicLookup);
      expect(await rowsFor(tx, "hackernews")).toMatchObject([
        { site: "feedless.example", followed: false },
      ]);
    });
  });

  it("stops at the number Explore holds, and visits few sites per run", async () => {
    await inEmptyExplore(async (tx) => {
      const hosts = Array.from({ length: 3 * VISITS_PER_REASON }, (_, i) => `site${i}.example`);
      for (const host of hosts) await addArticle(tx, "hackernews", { url: `https://${host}/a` });
      const feedless = web({ without: hosts });
      await findSites(tx, feedless.fetchFn, quiet, publicLookup);
      expect(await rowsFor(tx, "hackernews")).toHaveLength(VISITS_PER_REASON);

      const { fetchFn } = web();
      await findSites(tx, fetchFn, quiet, publicLookup);
      await findSites(tx, fetchFn, quiet, publicLookup);
      const open = (await rowsFor(tx, "hackernews")).filter((row) => row.sourceId !== null);
      expect(open).toHaveLength(SITES_PER_REASON);
    });
  });

  it("makes room for another site once a site's posts are all rated", async () => {
    await inEmptyExplore(async (tx) => {
      const { fetchFn } = web();
      const found = async () => {
        await findSites(tx, fetchFn, quiet, publicLookup);
        return (await rowsFor(tx, "hackernews")).length;
      };
      for (let i = 0; i < 3 * SITES_PER_REASON; i++) {
        await addArticle(tx, "hackernews", { url: `https://site${i}.example/a` });
      }
      expect(await found()).toBe(SITES_PER_REASON);
      const [first, second] = await rowsFor(tx, "hackernews");
      const [post, ...others] = await postsOf(tx, first?.sourceId);
      if (!post) throw new Error("no post");
      await recordFeedback(tx, { articleId: post.id, gesture: "swipeLeft" });
      expect(await found()).toBe(SITES_PER_REASON);
      for (const { id } of others) {
        await recordFeedback(tx, { articleId: id, gesture: "swipeLeft" });
      }
      expect(await found()).toBe(SITES_PER_REASON + 1);
      // So does a site that is followed, whatever it still has unrated.
      const [liked] = await postsOf(tx, second?.sourceId);
      if (!liked) throw new Error("no post");
      await recordFeedback(tx, { articleId: liked.id, gesture: "love" });
      expect(await found()).toBe(SITES_PER_REASON + 2);
    });
  });

  it("does not add a feed twice when another host name leads to it", async () => {
    await inEmptyExplore(async (tx) => {
      await addArticle(tx, "hackernews", { url: "https://alias.example/a" });
      await tx
        .insert(sources)
        .values({ kind: "feed", title: "f", url: "https://main.example/feed" });
      const { fetchFn } = web();
      const aliased: Fetch = async (input, init) =>
        new URL(String(input)).hostname === "alias.example"
          ? new Response(
              `<link rel="alternate" type="application/rss+xml" href="https://main.example/feed">`,
            )
          : fetchFn(input, init);
      await findSites(tx, aliased, quiet, publicLookup);
      expect(await rowsFor(tx, "hackernews")).toMatchObject([
        { site: "alias.example", sourceId: null },
      ]);
    });
  });

  it("copes with a feed Postgres can't store as it is", async () => {
    await inEmptyExplore(async (tx) => {
      await addArticle(tx, "hackernews", { url: "https://broken.example/a" });
      await addArticle(tx, "hackernews", { url: "https://fine.example/a" });
      const { fetchFn } = web();
      const errors: unknown[] = [];
      const broken: Fetch = async (input, init) =>
        String(input) === "https://broken.example/feed"
          ? new Response(feedXml("Bro\0ken"))
          : fetchFn(input, init);
      await findSites(
        tx,
        broken,
        { ...quiet, error: (...args: unknown[]) => errors.push(args) },
        publicLookup,
      );
      expect(errors).toEqual([]);
      expect((await rowsFor(tx, "hackernews")).map((row) => row.title)).toEqual([
        "fine.example",
        "Broken",
      ]);
    });
  });

  it("gives up on a site it can't store, and goes on with the next", async () => {
    await inEmptyExplore(async (tx) => {
      await addArticle(tx, "hackernews", { url: "https://fine.example/a" });
      const { fetchFn } = web();
      const errors: unknown[] = [];
      const bad: Fetch = async (input, init) =>
        String(input) === "https://bad.example/feed"
          ? new Response(feedXml("Bad").replace("<item>", `<item><guid>${longText(20_000)}</guid>`))
          : fetchFn(input, init);
      // The latest story comes first.
      await addArticle(tx, "hackernews", { url: "https://bad.example/a" });
      const log = { ...quiet, error: (line: unknown) => errors.push(line) };
      await findSites(tx, bad, log, publicLookup);
      expect(errors).toEqual(["explore: a site could not be stored:"]);
      expect(await rowsFor(tx, "hackernews")).toMatchObject([
        { site: "bad.example", sourceId: null },
        { site: "fine.example", followed: false },
      ]);
    });
  });

  it("does not log what the owner reads when storing fails", async () => {
    await inEmptyExplore(async (tx) => {
      await addArticle(tx, "hackernews", { url: "https://private.example/a" });
      // Makes the insert, and only the insert, fail.
      await tx.execute(raw`alter table articles drop column author`);
      const logged: string[] = [];
      const log = { ...quiet, error: (...args: unknown[]) => logged.push(format(...args)) };
      await tx
        .transaction((nested) => findSites(nested, web().fetchFn, log, publicLookup))
        .catch(() => {});
      expect(logged.join("\n")).toContain("a site could not be stored");
      expect(logged.join("\n")).not.toContain("private.example");
      expect(logged.join("\n")).not.toContain("posts.example");
    });
  });

  it("logs a failing directory and still looks elsewhere", async () => {
    await inEmptyExplore(async (tx) => {
      await addArticle(tx, "hackernews", { url: "https://news.example/a" });
      const { fetchFn } = web();
      const errors: unknown[] = [];
      const down: Fetch = async (input, init) =>
        String(input) === SMALL_WEB_URL ? new Response("", { status: 503 }) : fetchFn(input, init);
      const log = { ...quiet, error: (line: unknown) => errors.push(line) };
      await findSites(tx, down, log, publicLookup);
      expect(errors).toEqual(["explore: looking for random sites failed:"]);
      expect(await rowsFor(tx, "hackernews")).toHaveLength(1);
    });
  });
});
