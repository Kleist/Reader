import { format } from "node:util";
import { eq, sql as raw } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { createDb, type Tx } from "../../db/client.ts";
import { inRollback } from "../../db/rollback.ts";
import { articles, sources, suggestions } from "../../db/schema.ts";
import type { Fetch } from "../fetchers/http.ts";
import type { HostLookup } from "../fetchers/publicUrl.ts";
import { recordFeedback, undoFeedback } from "../queue.ts";
import { SMALL_WEB_URL, sameSite } from "./candidates.ts";
import { findSuggestions, OPEN_PER_REASON, VISITS_PER_REASON } from "./findSuggestions.ts";

const url = process.env.DATABASE_URL;
const publicLookup: HostLookup = async () => [{ address: "93.184.216.34", family: 4 }];

const feedXml = (title: string) => `<?xml version="1.0"?>
<rss version="2.0"><channel><title>${title}</title>
${[1, 2, 3, 4].map((n) => `<item><title>${title} ${n}</title><link>https://posts.example/${n}</link></item>`).join("")}
</channel></rss>`;

/**
 * The web as the tests see it: every page advertises /feed on its own host,
 * except on hosts named in `without`. `smallWeb` is the directory's lines.
 */
function web({ smallWeb = [], without = [] }: { smallWeb?: string[]; without?: string[] } = {}) {
  const requested: string[] = [];
  const fetchFn: Fetch = async (input) => {
    const target = new URL(String(input));
    requested.push(target.href);
    if (target.href === SMALL_WEB_URL) return new Response(smallWeb.join("\n"));
    if (target.pathname === "/feed") return new Response(feedXml(target.hostname));
    if (without.includes(target.hostname)) return new Response("<html></html>");
    return new Response(
      `<html><head><link rel="alternate" type="application/rss+xml" href="/feed"></head></html>`,
    );
  };
  return { fetchFn, requested };
}

const quiet = { info: () => {}, error: () => {} };

describe("sameSite", () => {
  it("matches subdomains either way, but not lookalikes or siblings", () => {
    expect(sameSite("feeds.site.example", "site.example")).toBe(true);
    expect(sameSite("site.example", "feeds.site.example")).toBe(true);
    expect(sameSite("othersite.example", "site.example")).toBe(false);
    expect(sameSite("ann.host.example", "bob.host.example")).toBe(false);
  });
});

describe.runIf(url)("findSuggestions", () => {
  const { db, sql } = createDb(url ?? "");
  afterAll(() => sql.end());

  /** The suggestions of a development database would get in the way. */
  const inEmptyExplore = (fn: (tx: Tx) => Promise<void>) =>
    inRollback(db, async (tx) => {
      await tx.delete(suggestions);
      await fn(tx);
    });

  let count = 0;
  async function addArticle(
    tx: Tx,
    kind: "feed" | "hackernews",
    article: { url: string; contentHtml?: string; title?: string },
  ) {
    count += 1;
    const [source] = await tx
      .insert(sources)
      .values({
        kind,
        title: "s",
        url: kind === "feed" ? `https://own${count}.example/feed` : null,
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

  const rowsFor = (tx: Tx, reason: "random" | "liked" | "hackernews") =>
    tx.select().from(suggestions).where(eq(suggestions.reason, reason)).orderBy(suggestions.id);

  it("suggests sites that liked articles link to, with a taste of each", async () => {
    await inEmptyExplore(async (tx) => {
      const html = `<a href="https://own.example/more">own</a> <a href="https://github.com/x/y">code</a>
        <a class="x" href='https://www.friend.example/unsubscribe/token?a=1'>friend</a> <a href="/x">rel</a>`;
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
      await findSuggestions(tx, fetchFn, quiet, publicLookup);

      // The link itself is never opened.
      expect(requested).toEqual([
        SMALL_WEB_URL,
        "https://www.friend.example/",
        "https://www.friend.example/feed",
      ]);
      const rows = await rowsFor(tx, "liked");
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        site: "friend.example",
        status: "open",
        viaTitle: "Liked one",
        title: "www.friend.example",
        feedUrl: "https://www.friend.example/feed",
      });
      expect(rows[0]?.latest).toHaveLength(3);
    });
  });

  it("suggests Hacker News sites, liked ones first, and none that are disliked", async () => {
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
      await findSuggestions(tx, web().fetchFn, quiet, publicLookup);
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
      await findSuggestions(tx, fetchFn, quiet, publicLookup);
      expect(await rowsFor(tx, "random")).toMatchObject([
        { site: "stranger.example", status: "open", viaTitle: null },
      ]);
    });
  });

  it("does not suggest a followed site, or revisit one it knows", async () => {
    await inEmptyExplore(async (tx) => {
      await tx
        .insert(sources)
        .values({ kind: "feed", title: "f", url: "https://feeds.followed.example/rss" });
      await addArticle(tx, "hackernews", { url: "https://followed.example/a" });
      await addArticle(tx, "hackernews", { url: "https://feedless.example/a" });
      await addArticle(tx, "hackernews", { url: "https://dismissed.example/a" });
      await tx.insert(suggestions).values({
        site: "dismissed.example",
        status: "dismissed",
        reason: "liked",
        title: "Dismissed",
      });

      const { fetchFn, requested } = web({ without: ["feedless.example"] });
      await findSuggestions(tx, fetchFn, quiet, publicLookup);
      expect(await rowsFor(tx, "hackernews")).toMatchObject([
        { site: "feedless.example", status: "unusable", feedUrl: null },
      ]);
      const visits = () => requested.filter((target) => target !== SMALL_WEB_URL).length;
      const before = visits();
      await findSuggestions(tx, fetchFn, quiet, publicLookup);
      expect(visits()).toBe(before);

      // Some days later the site gets another chance.
      await tx
        .update(suggestions)
        .set({ checkedAt: new Date(Date.now() - 8 * 86_400_000) })
        .where(eq(suggestions.site, "feedless.example"));
      await findSuggestions(tx, web().fetchFn, quiet, publicLookup);
      expect(await rowsFor(tx, "hackernews")).toMatchObject([
        { site: "feedless.example", status: "open" },
      ]);
    });
  });

  it("stops at the number Explore holds, and visits few sites per run", async () => {
    await inEmptyExplore(async (tx) => {
      const hosts = Array.from({ length: 3 * VISITS_PER_REASON }, (_, i) => `site${i}.example`);
      for (const host of hosts) await addArticle(tx, "hackernews", { url: `https://${host}/a` });
      const feedless = web({ without: hosts });
      await findSuggestions(tx, feedless.fetchFn, quiet, publicLookup);
      expect(await rowsFor(tx, "hackernews")).toHaveLength(VISITS_PER_REASON);

      const { fetchFn } = web();
      await findSuggestions(tx, fetchFn, quiet, publicLookup);
      await findSuggestions(tx, fetchFn, quiet, publicLookup);
      const open = (await rowsFor(tx, "hackernews")).filter((row) => row.status === "open");
      expect(open).toHaveLength(OPEN_PER_REASON);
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
      await findSuggestions(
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

  it("does not log what the owner reads when storing fails", async () => {
    await inEmptyExplore(async (tx) => {
      await addArticle(tx, "hackernews", { url: "https://private.example/a" });
      // Makes the insert, and only the insert, fail.
      await tx.execute(raw`alter table suggestions drop column title`);
      const logged: string[] = [];
      const log = { ...quiet, error: (...args: unknown[]) => logged.push(format(...args)) };
      await tx
        .transaction((nested) => findSuggestions(nested, web().fetchFn, log, publicLookup))
        .catch(() => {});
      expect(logged.join("\n")).toContain("hackernews suggestions failed");
      expect(logged.join("\n")).not.toContain("private.example/feed");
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
      await findSuggestions(tx, down, log, publicLookup);
      expect(errors).toEqual(["explore: looking for random suggestions failed:"]);
      expect(await rowsFor(tx, "hackernews")).toHaveLength(1);
    });
  });
});
