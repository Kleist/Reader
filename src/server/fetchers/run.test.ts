import { readFileSync } from "node:fs";
import { format } from "node:util";
import { eq, inArray } from "drizzle-orm";
import { afterAll, describe, expect, it, vi } from "vitest";
import { createDb } from "../../db/client.ts";
import { inRollback } from "../../db/rollback.ts";
import { articles, sources } from "../../db/schema.ts";
import type { Fetch } from "./http.ts";
import type { HostLookup } from "./publicUrl.ts";
import { fetchAllSources, fetchSource, type Logger } from "./run.ts";

const publicLookup: HostLookup = async () => [{ address: "93.184.216.34", family: 4 }];
const url = process.env.DATABASE_URL;
const atom = readFileSync(new URL("fixtures/atom.xml", import.meta.url), "utf8");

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
      expect(fetchedAt.map((s) => s.lastFetchedAt !== null)).toEqual([false, true, false]);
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
});
