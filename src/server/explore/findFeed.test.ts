import { describe, expect, it } from "vitest";
import type { Fetch } from "../fetchers/http.ts";
import type { HostLookup } from "../fetchers/publicUrl.ts";
import { findFeed } from "./findFeed.ts";

const publicLookup: HostLookup = async () => [{ address: "93.184.216.34", family: 4 }];

const rss = (title: string, ...dates: Date[]) => `<?xml version="1.0"?>
<rss version="2.0"><channel><title>${title}</title>
${dates.map((date, i) => `<item><title>Post ${i}</title><link>https://blog.example/${i}</link><pubDate>${date.toUTCString()}</pubDate></item>`).join("")}
</channel></rss>`;

const page = (...links: string[]) => `<!doctype html><html><head>${links.join("")}</head></html>`;
const feedLink = (href: string, title = "Posts") =>
  `<link rel="alternate" type="application/rss+xml" title="${title}" href="${href}">`;

/** Serves `pages` by URL, 404 for the rest, and records what was asked for. */
function site(pages: Record<string, string>) {
  const requested: string[] = [];
  const fetchFn: Fetch = async (input) => {
    const url = String(input);
    requested.push(url);
    const body = pages[url];
    return body === undefined ? new Response("", { status: 404 }) : new Response(body);
  };
  return { fetchFn, requested };
}

const now = new Date();
const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000);

describe("findFeed", () => {
  it("reads a URL that is itself a feed, newest article first", async () => {
    const { fetchFn } = site({ "https://blog.example/feed": rss("Blog", daysAgo(9), daysAgo(1)) });
    const found = await findFeed(fetchFn, "https://blog.example/feed", publicLookup);
    expect(found).toMatchObject({ url: "https://blog.example/feed", title: "Blog" });
    expect(found?.articles.map((article) => article.title)).toEqual(["Post 1", "Post 0"]);
  });

  it("follows the feed an article's page advertises, not its comments feed", async () => {
    const { fetchFn } = site({
      "https://blog.example/post": page(
        feedLink("/post/feed", "Blog » Comments Feed"),
        feedLink("/feed"),
      ),
      "https://blog.example/feed": rss("Blog", now),
    });
    const found = await findFeed(fetchFn, "https://blog.example/post", publicLookup);
    expect(found?.url).toBe("https://blog.example/feed");
  });

  it("tries the next advertised feed when the first is empty", async () => {
    const { fetchFn } = site({
      "https://blog.example/post": page(feedLink("/post/feed"), feedLink("/feed")),
      "https://blog.example/post/feed": rss("Post"),
      "https://blog.example/feed": rss("Blog", now),
    });
    const found = await findFeed(fetchFn, "https://blog.example/post", publicLookup);
    expect(found?.url).toBe("https://blog.example/feed");
  });

  it("knows the site a feed on a shared host belongs to", async () => {
    const xml = rss("Blog", now).replace("<title>", "<link>https://home.example/</link><title>");
    const { fetchFn } = site({ "https://feeds.example/blog": xml });
    const found = await findFeed(fetchFn, "https://feeds.example/blog", publicLookup);
    expect(found?.homeUrl).toBe("https://home.example/");
  });

  it("falls back to the front page", async () => {
    const { fetchFn } = site({
      "https://blog.example/post": page(),
      "https://blog.example/": page(feedLink("feed")),
      "https://blog.example/feed": rss("Blog", now),
    });
    const found = await findFeed(fetchFn, "https://blog.example/post", publicLookup);
    expect(found?.url).toBe("https://blog.example/feed");
  });

  it("finds nothing on a site without a feed", async () => {
    const { fetchFn } = site({ "https://blog.example/": page() });
    expect(await findFeed(fetchFn, "https://blog.example/post", publicLookup)).toBeNull();
  });

  it("skips empty and abandoned feeds", async () => {
    const { fetchFn } = site({
      "https://blog.example/empty": rss("Empty"),
      "https://blog.example/old": rss("Old", daysAgo(400)),
    });
    expect(await findFeed(fetchFn, "https://blog.example/empty", publicLookup)).toBeNull();
    expect(await findFeed(fetchFn, "https://blog.example/old", publicLookup)).toBeNull();
  });

  it("does not follow a page to a private host", async () => {
    const { fetchFn, requested } = site({
      "https://blog.example/": page(feedLink("http://127.0.0.1/feed")),
    });
    expect(await findFeed(fetchFn, "https://blog.example/", publicLookup)).toBeNull();
    expect(requested).toEqual(["https://blog.example/"]);
  });
});
