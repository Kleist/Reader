import { readFileSync } from "node:fs";
import { format } from "node:util";
import { eq, inArray } from "drizzle-orm";
import { afterAll, describe, expect, it, vi } from "vitest";
import { createDb, type Tx } from "../../db/client.ts";
import { inRollback } from "../../db/rollback.ts";
import { articles, sources } from "../../db/schema.ts";
import type { Fetch } from "./http.ts";
import type { HostLookup } from "./publicUrl.ts";
import { fetchAllSources, fetchSource, type Logger } from "./run.ts";

const publicLookup: HostLookup = async () => [{ address: "93.184.216.34", family: 4 }];
const url = process.env.DATABASE_URL;
const atom = readFileSync(new URL("fixtures/atom.xml", import.meta.url), "utf8");

/** A Lemmy community's feed with one post, as Lemmy 0.19 writes it. */
const lemmyFeed = (guid: string, link: string, body = "") => `<?xml version="1.0"?>
<rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel><title>Moss</title><item>
<title>About moss</title><link>https://lemmy.example/post/1</link><guid>${guid}</guid>
<description><![CDATA[submitted by <a href="https://home.example/u/ann">ann</a> to <a href="https://lemmy.example/c/moss">moss</a><br>5 points | <a href="https://lemmy.example/post/1">2 comments</a><br><a href="${link}">${link}</a>${body}]]></description>
<enclosure url="${link}" type="text/html" length="0"/>
<dc:creator>https://home.example/u/ann</dc:creator></item></channel></rss>`;

describe.runIf(url)("fetchAllSources", () => {
  const { db, sql } = createDb(url ?? "");
  afterAll(() => sql.end());

  it("fetches enabled sources and does not let one failure stop the others", async () => {
    await inRollback(db, async (tx) => {
      const rows = await tx
        .insert(sources)
        .values([
          { kind: "feed", title: "Broken", url: "https://broken.example.com/feed" },
          { kind: "feed", title: "Working", url: "https://blog.example.org/feed" },
          { kind: "feed", title: "Off", url: "https://off.example.com/feed", enabled: false },
          { kind: "feed", title: "Trial", url: "https://trial.example.com/feed", followed: false },
        ])
        .returning({ id: sources.id });
      const ids = rows.map((r) => r.id);
      const [brokenId, workingId] = ids;

      const requested: string[] = [];
      const fetchFn: Fetch = async (input) => {
        requested.push(String(input));
        if (String(input) === "https://blog.example.org/feed") return new Response(atom);
        return new Response("Server error", { status: 500 });
      };
      const log = { info: vi.fn<Logger["info"]>(), error: vi.fn<Logger["error"]>() };

      await fetchAllSources(tx, fetchFn, log, publicLookup);

      expect(requested).not.toContain("https://off.example.com/feed");
      expect(requested).not.toContain("https://trial.example.com/feed");
      expect(log.error).toHaveBeenCalledWith(
        `fetch: source ${brokenId} failed:`,
        expect.any(Error),
      );
      const stored = await tx
        .select({ sourceId: articles.sourceId })
        .from(articles)
        .where(inArray(articles.sourceId, ids));
      expect(stored).toEqual([{ sourceId: workingId }, { sourceId: workingId }]);
      const fetchedAt = await tx
        .select({ id: sources.id, lastFetchedAt: sources.lastFetchedAt })
        .from(sources)
        .where(inArray(sources.id, ids))
        .orderBy(sources.id);
      expect(fetchedAt.map((s) => s.lastFetchedAt !== null)).toEqual([false, true, false, false]);
    });
  });

  it("does not log article text when storing fails", async () => {
    await inRollback(db, async (tx) => {
      await tx
        .insert(sources)
        .values({ kind: "feed", title: "Blog", url: "https://blog.example.org/unstorable" });
      // Postgres has no room for a year this late, though JavaScript does.
      const rss = `<rss version="2.0"><channel><title>Blog</title><item><guid>1</guid>
        <title>Private headline</title><pubDate>+275000-01-01T00:00:00.000Z</pubDate></item></channel></rss>`;
      const fetchFn: Fetch = async (input) =>
        String(input) === "https://blog.example.org/unstorable"
          ? new Response(rss)
          : new Response(null, { status: 304 });
      const logged: string[] = [];
      const log: Logger = {
        info: () => {},
        error: (...args: unknown[]) => logged.push(format(...args)),
      };

      await tx
        .transaction((nested) => fetchAllSources(nested, fetchFn, log, publicLookup))
        .catch(() => {});

      expect(logged).toHaveLength(1);
      expect(logged[0]).not.toContain("Private headline");
    });
  });

  it("stores the feed's ETag and sends it back on the next run", async () => {
    await inRollback(db, async (tx) => {
      const [source] = await tx
        .insert(sources)
        .values({ kind: "feed", title: "Blog", url: "https://blog.example.org/etag" })
        .returning({ id: sources.id });
      const conditional: (string | null)[] = [];
      const fetchFn: Fetch = async (input, init) => {
        const ifNoneMatch = new Headers(init?.headers).get("If-None-Match");
        if (String(input) === "https://blog.example.org/etag") conditional.push(ifNoneMatch);
        if (ifNoneMatch === '"v1"') return new Response(null, { status: 304 });
        return new Response(atom, { headers: { ETag: '"v1"' } });
      };
      const log = { info: vi.fn<Logger["info"]>(), error: vi.fn<Logger["error"]>() };

      await fetchAllSources(tx, fetchFn, log, publicLookup);
      await fetchAllSources(tx, fetchFn, log, publicLookup);

      expect(conditional).toEqual([null, '"v1"']);
      const stored = await tx
        .select({ etag: sources.etag })
        .from(sources)
        .where(inArray(sources.id, [source?.id ?? 0]));
      expect(stored).toEqual([{ etag: '"v1"' }]);
    });
  });

  it("a 304 does not write back a source edited during the fetch", async () => {
    await inRollback(db, async (tx) => {
      const [source] = await tx
        .insert(sources)
        .values({ kind: "feed", title: "Blog", url: "https://blog.example.org/304", etag: '"v1"' })
        .returning();
      if (!source) throw new Error("no source");
      // The owner disables and renames the source while its fetch is in flight.
      const fetchFn: Fetch = async () => {
        await tx
          .update(sources)
          .set({ enabled: false, title: "Renamed" })
          .where(eq(sources.id, source.id));
        return new Response(null, { status: 304 });
      };

      await fetchSource(tx, fetchFn, source, publicLookup);

      const [stored] = await tx.select().from(sources).where(eq(sources.id, source.id));
      expect(stored).toMatchObject({ enabled: false, title: "Renamed", etag: '"v1"' });
      expect(stored?.lastFetchedAt).not.toBeNull();
    });
  });

  it("does not write old validators back when a feed URL changes during the fetch", async () => {
    await inRollback(db, async (tx) => {
      const [source] = await tx
        .insert(sources)
        .values({ kind: "feed", title: "Blog", url: "https://blog.example.org/old-url" })
        .returning();
      if (!source) throw new Error("no source");
      const fetchFn: Fetch = async () => {
        await tx
          .update(sources)
          .set({ url: "https://blog.example.org/new-url", etag: null, lastModified: null })
          .where(eq(sources.id, source.id));
        return new Response(atom, { headers: { ETag: '"stale-etag"' } });
      };

      await fetchSource(tx, fetchFn, source, publicLookup);

      const [stored] = await tx.select().from(sources).where(eq(sources.id, source.id));
      expect(stored).toMatchObject({
        url: "https://blog.example.org/new-url",
        etag: null,
        lastModified: null,
        lastFetchedAt: null,
      });
    });
  });

  it("does not re-fetch linked content for already-stored Hacker News stories", async () => {
    await inRollback(db, async (tx) => {
      const [source] = await tx
        .insert(sources)
        .values({ kind: "hackernews", title: "HN" })
        .returning();
      if (!source) throw new Error("no source");

      const pageUrl = "https://example.com/hn-story";
      const pageHtml = `<!doctype html><html><body><article><h1>HN Story</h1><p>First paragraph of a synthetic linked article that is long enough for Readability to extract cleanly.</p><p>Second paragraph with enough prose to comfortably exceed the extraction threshold used by Readability.</p></article></body></html>`;
      const requested: string[] = [];
      const fetchFn: Fetch = async (input) => {
        const target = String(input);
        requested.push(target);
        if (target === "https://hacker-news.firebaseio.com/v0/topstories.json") {
          return Response.json([9001]);
        }
        if (target === "https://hacker-news.firebaseio.com/v0/item/9001.json") {
          return Response.json({
            id: 9001,
            type: "story",
            title: "HN Story",
            url: pageUrl,
            time: 1_800_000_000,
          });
        }
        if (target === pageUrl) {
          return new Response(pageHtml, {
            headers: { "Content-Type": "text/html; charset=utf-8" },
          });
        }
        return new Response("not found", { status: 404 });
      };

      expect(await fetchSource(tx, fetchFn, source, publicLookup)).toBe(1);
      expect(await fetchSource(tx, fetchFn, source, publicLookup)).toBe(0);
      expect(requested.filter((entry) => entry === pageUrl)).toHaveLength(1);
      const [stored] = await tx
        .select({ contentHtml: articles.contentHtml })
        .from(articles)
        .where(eq(articles.sourceId, source.id));
      expect(stored?.contentHtml).toContain("First paragraph of a synthetic linked article");
    });
  });

  it("reads the linked page once for feed articles with at most a teaser", async () => {
    await inRollback(db, async (tx) => {
      const feedUrl = "https://example.org/headlines";
      // The linked page has an IP address for a host, so that the test needs no DNS.
      const [source] = await tx
        .insert(sources)
        .values({ kind: "feed", title: "Headlines", url: feedUrl })
        .returning();
      if (!source) throw new Error("no source");
      const rss = `<?xml version="1.0"?><rss version="2.0"><channel><title>Headlines</title>
        <item><title>Bare</title><link>https://93.184.215.14/bare</link><guid>1</guid></item>
        <item><title>Teaser</title><link>https://93.184.215.14/teaser</link><guid>2</guid>
          <description>One line about it.</description></item>
        <item><title>Gone</title><link>https://93.184.215.14/gone</link><guid>3</guid>
          <description>One line about the lost page.</description></item>
        <item><title>Repeated</title><link>https://93.184.215.14/repeated</link><guid>5</guid>
          <description>Second paragraph with enough prose</description></item>
        <item><title>Full</title><link>https://93.184.215.14/full</link><guid>4</guid>
          <description>&lt;p&gt;Text from the feed&lt;/p&gt;</description></item>
      </channel></rss>`;
      const page = `<!doctype html><html><body><article><h1>Bare</h1><p>First paragraph of a synthetic article page that is long enough for Readability to extract cleanly.</p><p>Second paragraph with enough prose to comfortably exceed the extraction threshold used by Readability.</p></article></body></html>`;
      const requested: string[] = [];
      const fetchFn: Fetch = async (input) => {
        requested.push(String(input));
        if (String(input) === feedUrl) return new Response(rss);
        if (String(input).endsWith("/gone")) return new Response("gone", { status: 410 });
        return new Response(page, { headers: { "Content-Type": "text/html; charset=utf-8" } });
      };

      expect(await fetchSource(tx, fetchFn, source, publicLookup)).toBe(5);
      expect(await fetchSource(tx, fetchFn, source, publicLookup)).toBe(0);

      expect(requested).toEqual([
        feedUrl,
        "https://93.184.215.14/bare",
        "https://93.184.215.14/teaser",
        "https://93.184.215.14/gone",
        "https://93.184.215.14/repeated",
        feedUrl,
      ]);
      const stored = await tx
        .select({ contentHtml: articles.contentHtml })
        .from(articles)
        .where(eq(articles.sourceId, source.id))
        .orderBy(articles.externalId);
      const linked = expect.stringContaining("First paragraph of a synthetic article page");
      expect(stored.map((row) => row.contentHtml)).toEqual([
        linked,
        expect.stringMatching(/^<p>One line about it\.<\/p>.*First paragraph/s),
        "One line about the lost page.",
        "<p>Text from the feed</p>",
        expect.not.stringMatching(/^<p>Second/),
      ]);
    });
  });

  it("reads the pages of the 100 newest teasers, and leaves longer text alone", async () => {
    await inRollback(db, async (tx) => {
      const [source] = await tx
        .insert(sources)
        .values({ kind: "feed", title: "Archive", url: "https://example.org/archive" })
        .returning();
      if (!source) throw new Error("no source");
      const item = (id: number, description: string) =>
        `<item><guid>${id}</guid><title>${id}</title><link>https://93.184.215.14/${id}</link>
          <pubDate>${new Date(Date.UTC(2026, 0, 1, 0, id)).toUTCString()}</pubDate>
          <description>${description}</description></item>`;
      // Oldest first; 0 is an article in full, one character over the longest teaser.
      const items = [item(0, "x".repeat(301))];
      for (let id = 1; id <= 101; id += 1) items.push(item(id, "x".repeat(300)));
      const rss = `<rss version="2.0"><channel><title>Archive</title>${items.join("")}</channel></rss>`;
      const pages: string[] = [];
      const fetchFn: Fetch = async (input) => {
        if (String(input) === "https://example.org/archive") return new Response(rss);
        pages.push(String(input));
        return new Response(null, { status: 404 });
      };

      expect(await fetchSource(tx, fetchFn, source, publicLookup)).toBe(102);

      expect(pages).toHaveLength(100);
      expect(pages[0]).toBe("https://93.184.215.14/101");
      expect(pages).not.toContain("https://93.184.215.14/0");
      expect(pages).not.toContain("https://93.184.215.14/1");
    });
  });

  it("shows a Lemmy post as it is when the page it links to can't be read", async () => {
    await inRollback(db, async (tx) => {
      const [source] = await tx
        .insert(sources)
        .values({ kind: "feed", title: "Moss", url: "https://lemmy.example/feeds/c/moss.xml" })
        .returning();
      if (!source) throw new Error("no source");
      const link = "https://93.184.215.14/moss";
      const fetchFn: Fetch = async (input) =>
        String(input) === source.url
          ? new Response(lemmyFeed("1", link))
          : new Response("no", { status: 403 });
      await fetchSource(tx, fetchFn, source, publicLookup);
      const [post] = await tx.select().from(articles).where(eq(articles.sourceId, source.id));
      expect(post).toMatchObject({ url: link, author: "ann@home.example" });
      expect(post?.contentHtml).toContain(`<a href="${link}">${link}</a>`);
    });
  });

  describe("with articles an older reader version stored", () => {
    const PAGES = "https://93.184.215.14"; // An IP address, so that the tests need no DNS.
    const page = `<!doctype html><html><body><article><p>${"The full text of a synthetic article. ".repeat(20)}</p></article></body></html>`;
    const html = { headers: { "Content-Type": "text/html; charset=utf-8" } };

    async function addOutdated(tx: Tx, source: typeof sources.$inferInsert, names: string[]) {
      const [row] = await tx.insert(sources).values(source).returning();
      if (!row) throw new Error("no source");
      await tx.insert(articles).values(
        names.map((name, i) => ({
          sourceId: row.id,
          externalId: name,
          title: name,
          url: `${PAGES}/${name}`,
          contentHtml: name.startsWith("full") ? "<p>In full</p>" : "Teaser.",
          publishedAt: new Date(Date.UTC(2026, 0, 1, 0, names.length - i)),
        })),
      );
      return row;
    }
    const contents = async (tx: Tx, sourceId: number) =>
      new Map(
        (await tx.select().from(articles).where(eq(articles.sourceId, sourceId))).map((row) => [
          row.externalId,
          row.contentHtml,
        ]),
      );

    it("brings those in the feed and those gone from it up to date, once", async () => {
      await inRollback(db, async (tx) => {
        const feedUrl = "https://example.org/revised";
        const source = await addOutdated(
          tx,
          { kind: "feed", title: "Revised", url: feedUrl, etag: '"v1"' },
          ["listed", "gone", "full-gone"],
        );
        const rss = `<rss version="2.0"><channel><title>Revised</title><item><guid>listed</guid>
          <title>listed</title><link>${PAGES}/listed</link><description>Teaser.</description></item></channel></rss>`;
        const pages: string[] = [];
        const conditional: (string | null)[] = [];
        const fetchFn: Fetch = async (input, init) => {
          if (String(input) !== feedUrl) {
            pages.push(String(input));
            return new Response(page, html);
          }
          const ifNoneMatch = new Headers(init?.headers).get("If-None-Match");
          conditional.push(ifNoneMatch);
          if (ifNoneMatch) return new Response(null, { status: 304 });
          return new Response(rss, { headers: { ETag: '"v1"' } });
        };

        expect(await fetchSource(tx, fetchFn, source, publicLookup)).toBe(0);
        expect(await fetchSource(tx, fetchFn, source, publicLookup)).toBe(0);

        expect(conditional).toEqual([null, '"v1"']);
        expect(pages.toSorted()).toEqual([`${PAGES}/gone`, `${PAGES}/listed`]);
        const stored = await contents(tx, source.id);
        expect(stored.get("listed")).toContain("The full text");
        expect(stored.get("gone")).toMatch(/^<p>Teaser\.<\/p>.*The full text/s);
        expect(stored.get("full-gone")).toBe("<p>In full</p>");
      });
    });

    it("works through more than 100 pages over several runs", async () => {
      await inRollback(db, async (tx) => {
        const names = Array.from({ length: 101 }, (_, i) => `t${i}`);
        const source = await addOutdated(
          tx,
          { kind: "feed", title: "Many", url: "https://example.org/many" },
          names,
        );
        // Half of them are still in the feed, the oldest one included.
        const items = names
          .filter((_, i) => i % 2 === 0)
          .map((name) => `<item><guid>${name}</guid><link>${PAGES}/${name}</link></item>`);
        const pages: string[] = [];
        const conditional: (string | null)[] = [];
        const fetchFn: Fetch = async (input, init) => {
          if (String(input) === source.url) {
            conditional.push(new Headers(init?.headers).get("If-None-Match"));
            return new Response(
              `<rss version="2.0"><channel><title>Many</title>${items.join("")}</channel></rss>`,
              { headers: { ETag: '"v1"' } },
            );
          }
          pages.push(String(input));
          return new Response("gone", { status: 410 });
        };
        const run = async () => {
          const [row] = await tx.select().from(sources).where(eq(sources.id, source.id));
          if (row) await fetchSource(tx, fetchFn, row, publicLookup);
        };
        await run();
        expect(pages).toHaveLength(100);
        await run();
        await run();
        expect(new Set(pages).size).toBe(101);
        expect(pages).toHaveLength(101);
        // In full until nothing is left for a later run.
        expect(conditional).toEqual([null, null, '"v1"']);
        expect((await contents(tx, source.id)).get("t0")).toBe("Teaser.");
      });
    });

    it("reads the pages of Hacker News stories still on the front page again", async () => {
      await inRollback(db, async (tx) => {
        const source = await addOutdated(tx, { kind: "hackernews", title: "HN" }, ["9001", "9002"]);
        const pages: string[] = [];
        const fetchFn: Fetch = async (input) => {
          const target = String(input);
          if (target.endsWith("/topstories.json")) return Response.json([9001]);
          if (target.endsWith("/item/9001.json")) {
            return Response.json({ id: 9001, type: "story", title: "9001", url: `${PAGES}/9001` });
          }
          pages.push(target);
          return new Response(page, html);
        };
        await fetchSource(tx, fetchFn, source, publicLookup);
        await fetchSource(tx, fetchFn, source, publicLookup);
        expect(pages).toEqual([`${PAGES}/9001`]);
        expect((await contents(tx, source.id)).get("9001")).toContain("The full text");
      });
    });

    it("updates the posts of a site on trial once, without adding others", async () => {
      await inRollback(db, async (tx) => {
        const trial = (title: string) => ({
          kind: "feed" as const,
          title,
          url: `https://${title}.example/feed`,
          followed: false,
        });
        const source = await addOutdated(tx, trial("trial"), ["known"]);
        const dead = await addOutdated(tx, trial("dead"), ["known"]);
        // More newer posts than pages are read in a run.
        const names = [...Array.from({ length: 101 }, (_, i) => `other${i}`), "known"];
        const items = names.map(
          (name, i) =>
            `<item><guid>${name}</guid><link>${PAGES}/${name}</link><pubDate>${new Date(Date.UTC(2026, 5, 1, 0, -i)).toUTCString()}</pubDate></item>`,
        );
        const requested: string[] = [];
        const fetchFn: Fetch = async (input) => {
          requested.push(String(input));
          if (String(input) === dead.url) return new Response("gone", { status: 410 });
          return String(input) === source.url
            ? new Response(
                `<rss version="2.0"><channel><title>T</title>${items.join("")}</channel></rss>`,
                { headers: { ETag: '"v1"' } },
              )
            : new Response(page, html);
        };
        const log = { info: () => {}, error: () => {} };
        await fetchAllSources(tx, fetchFn, log, publicLookup);
        await fetchAllSources(tx, fetchFn, log, publicLookup);

        expect(requested.filter((url) => url === source.url)).toHaveLength(1);
        expect(requested.filter((url) => url === dead.url)).toHaveLength(1);
        expect(requested.filter((url) => url.startsWith(PAGES))).toContain(`${PAGES}/known`);
        expect(requested.filter((url) => url.includes("/other"))).toEqual([]);
        const stored = await contents(tx, source.id);
        expect([...stored.keys()]).toEqual(["known"]);
        expect(stored.get("known")).toContain("The full text");
        // Once it is followed, its next fetch must not be answered "not modified".
        const [row] = await tx.select().from(sources).where(eq(sources.id, source.id));
        expect(row?.etag).toBeNull();
      });
    });

    it("adds the linked article to stored Lemmy posts, and keeps it once the page is gone", async () => {
      await inRollback(db, async (tx) => {
        const source = await addOutdated(
          tx,
          { kind: "feed", title: "Moss", url: "https://lemmy.example/feeds/c/moss.xml" },
          ["full-1"],
        );
        const xml = lemmyFeed("full-1", `${PAGES}/moss`, "<p>My own view.</p>");
        let gone = false;
        const fetchFn: Fetch = async (input) =>
          String(input) === source.url
            ? new Response(xml)
            : gone
              ? new Response("gone", { status: 410 })
              : new Response(page, html);
        await fetchSource(tx, fetchFn, source, publicLookup);
        const stored = (await contents(tx, source.id)).get("full-1");
        expect(stored).toMatch(/^submitted by .*My own view\..*<hr>.*The full text/s);

        gone = true;
        await tx.update(articles).set({ readerVersion: 0 }).where(eq(articles.sourceId, source.id));
        await fetchSource(tx, fetchFn, source, publicLookup);
        expect((await contents(tx, source.id)).get("full-1")).toBe(stored);
      });
    });
  });
});
