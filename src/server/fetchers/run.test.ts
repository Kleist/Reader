import { readFileSync } from "node:fs";
import { format } from "node:util";
import { eq, inArray } from "drizzle-orm";
import { afterAll, describe, expect, it, vi } from "vitest";
import { createDb } from "../../db/client.ts";
import { inRollback } from "../../db/rollback.ts";
import { articles, sources } from "../../db/schema.ts";
import type { Fetch } from "./http.ts";
import { fetchAllSources, fetchSource, type Logger } from "./run.ts";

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

      await fetchAllSources(tx, fetchFn, log);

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

      await tx.transaction((nested) => fetchAllSources(nested, fetchFn, log)).catch(() => {});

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

      await fetchAllSources(tx, fetchFn, log);
      await fetchAllSources(tx, fetchFn, log);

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

      await fetchSource(tx, fetchFn, source);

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

      await fetchSource(tx, fetchFn, source);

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

      expect(await fetchSource(tx, fetchFn, source)).toBe(1);
      expect(await fetchSource(tx, fetchFn, source)).toBe(0);
      expect(requested.filter((entry) => entry === pageUrl)).toHaveLength(1);
      const [stored] = await tx
        .select({ contentHtml: articles.contentHtml })
        .from(articles)
        .where(eq(articles.sourceId, source.id));
      expect(stored?.contentHtml).toContain("First paragraph of a synthetic linked article");
    });
  });
});
