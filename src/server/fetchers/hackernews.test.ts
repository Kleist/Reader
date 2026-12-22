import { describe, expect, it } from "vitest";
import { fetchHackerNews } from "./hackernews.ts";
import type { Fetch } from "./http.ts";
import type { HostLookup } from "./publicUrl.ts";

const API = "https://hacker-news.firebaseio.com/v0";
const publicLookup: HostLookup = async () => [{ address: "93.184.216.34", family: 4 }];

const ARTICLE_HTML = `<!doctype html>
<html>
  <head><title>Synthetic Link</title></head>
  <body>
    <article>
      <h1>Synthetic Link</h1>
      <p>First paragraph of a synthetic linked article that is long enough for Readability to extract cleanly.</p>
      <p>Second paragraph with enough prose to comfortably exceed the extraction threshold used by Readability.</p>
    </article>
  </body>
</html>`;

/** A fake of the HN API and linked pages, serving JSON bodies or HTML strings by URL. */
function fakeApi(
  bodies: Record<string, unknown>,
  pages: Record<string, string> = {},
): { fetchFn: Fetch; requested: string[] } {
  const requested: string[] = [];
  const fetchFn: Fetch = async (input) => {
    const url = String(input);
    requested.push(url);
    if (url in pages) {
      return new Response(pages[url], { headers: { "Content-Type": "text/html; charset=utf-8" } });
    }
    if (!(url in bodies)) return new Response("not found", { status: 404 });
    return Response.json(bodies[url]);
  };
  return { fetchFn, requested };
}

describe("fetchHackerNews", () => {
  it("maps the top stories, fetching linked page content and keeping text posts", async () => {
    const { fetchFn, requested } = fakeApi(
      {
        [`${API}/topstories.json`]: [101, 102, 103, 104, 105, 106],
        [`${API}/item/101.json`]: {
          id: 101,
          type: "story",
          title: "A synthetic link",
          url: "https://example.com/link",
          by: "alice",
          time: 1_800_000_000,
        },
        [`${API}/item/102.json`]: {
          id: 102,
          type: "story",
          title: "Ask HN: A synthetic question?",
          by: "bob",
          text: "<p>Question text</p>",
          time: 1_800_000_060,
        },
        [`${API}/item/103.json`]: { id: 103, type: "job", title: "Hiring", time: 1_800_000_000 },
        [`${API}/item/104.json`]: { id: 104, type: "story", deleted: true },
        [`${API}/item/105.json`]: null,
      },
      {
        "https://example.com/link": ARTICLE_HTML,
      },
    );

    const stories = await fetchHackerNews(fetchFn, 5, { lookup: publicLookup });
    expect(stories).toHaveLength(2);
    expect(stories[0]).toMatchObject({
      externalId: "101",
      title: "A synthetic link",
      url: "https://example.com/link",
      author: "alice",
      publishedAt: new Date(1_800_000_000_000),
    });
    expect(stories[0]?.contentHtml).toContain("First paragraph of a synthetic linked article");
    expect(stories[1]).toEqual({
      externalId: "102",
      title: "Ask HN: A synthetic question?",
      url: "https://news.ycombinator.com/item?id=102",
      author: "bob",
      contentHtml: "<p>Question text</p>",
      publishedAt: new Date(1_800_000_060_000),
    });
    expect(requested).toContain("https://example.com/link");
    expect(requested).not.toContain(`${API}/item/106.json`);
  });

  it("fetches linked content when story.text is an empty string", async () => {
    const { fetchFn } = fakeApi(
      {
        [`${API}/topstories.json`]: [141],
        [`${API}/item/141.json`]: {
          id: 141,
          type: "story",
          title: "Empty text link",
          url: "https://example.com/empty-text",
          text: "",
          time: 1_800_000_000,
        },
      },
      {
        "https://example.com/empty-text": ARTICLE_HTML,
      },
    );
    const stories = await fetchHackerNews(fetchFn, 1, { lookup: publicLookup });
    expect(stories[0]?.contentHtml).toContain("First paragraph of a synthetic linked article");
  });

  it("embeds a direct image link story as an img tag", async () => {
    const fetchFn: Fetch = async (input) => {
      const url = String(input);
      if (url === `${API}/topstories.json`) return Response.json([142]);
      if (url === `${API}/item/142.json`) {
        return Response.json({
          id: 142,
          type: "story",
          title: "Direct screenshot",
          url: "https://example.com/pic.png",
          time: 1_800_000_000,
        });
      }
      if (url === "https://example.com/pic.png") {
        return new Response("png", { headers: { "Content-Type": "image/png" } });
      }
      return new Response("not found", { status: 404 });
    };
    const stories = await fetchHackerNews(fetchFn, 1, { lookup: publicLookup });
    expect(stories[0]?.contentHtml).toBe('<img src="https://example.com/pic.png" alt="">');
  });

  it("keeps a link story with null content when its page cannot be fetched", async () => {
    const { fetchFn } = fakeApi({
      [`${API}/topstories.json`]: [151],
      [`${API}/item/151.json`]: {
        id: 151,
        type: "story",
        title: "Unreachable link",
        url: "https://example.com/missing",
        time: 1_800_000_000,
      },
    });
    const stories = await fetchHackerNews(fetchFn, 30, { lookup: publicLookup });
    expect(stories).toEqual([
      {
        externalId: "151",
        title: "Unreachable link",
        url: "https://example.com/missing",
        author: null,
        contentHtml: null,
        publishedAt: new Date(1_800_000_000_000),
      },
    ]);
  });

  it("skips fetching linked content for ids returned by skipContent", async () => {
    const { fetchFn, requested } = fakeApi(
      {
        [`${API}/topstories.json`]: [161, 162],
        [`${API}/item/161.json`]: {
          id: 161,
          type: "story",
          title: "Already stored",
          url: "https://example.com/stored",
          time: 1_800_000_000,
        },
        [`${API}/item/162.json`]: {
          id: 162,
          type: "story",
          title: "New link",
          url: "https://example.com/new",
          time: 1_800_000_000,
        },
      },
      {
        "https://example.com/stored": ARTICLE_HTML,
        "https://example.com/new": ARTICLE_HTML,
      },
    );

    const stories = await fetchHackerNews(fetchFn, 2, {
      lookup: publicLookup,
      skipContent: async (ids) => {
        expect(ids).toEqual(["161", "162"]);
        return new Set(["161"]);
      },
    });

    expect(requested).not.toContain("https://example.com/stored");
    expect(requested).toContain("https://example.com/new");
    expect(stories[0]?.contentHtml).toBeNull();
    expect(stories[1]?.contentHtml).toContain("First paragraph of a synthetic linked article");
  });

  it("does not call skipContent when no stories need linked content", async () => {
    const { fetchFn } = fakeApi({
      [`${API}/topstories.json`]: [171],
      [`${API}/item/171.json`]: {
        id: 171,
        type: "story",
        title: "Ask HN: Only text",
        text: "<p>Text</p>",
      },
    });
    let called = false;
    await fetchHackerNews(fetchFn, 1, {
      lookup: publicLookup,
      skipContent: async () => {
        called = true;
        return new Set();
      },
    });
    expect(called).toBe(false);
  });

  it("limits concurrent linked page fetches", async () => {
    const ids = [181, 182, 183, 184, 185, 186, 187, 188];
    let inFlight = 0;
    let maxInFlight = 0;
    const fetchFn: Fetch = async (input) => {
      const url = String(input);
      if (url === `${API}/topstories.json`) return Response.json(ids);
      const match = url.match(/\/item\/(\d+)\.json$/);
      if (match) {
        const id = Number(match[1]);
        return Response.json({
          id,
          type: "story",
          title: `Story ${id}`,
          url: `https://example.com/story/${id}`,
        });
      }
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 10));
      inFlight -= 1;
      return new Response(ARTICLE_HTML, { headers: { "Content-Type": "text/html" } });
    };
    const stories = await fetchHackerNews(fetchFn, ids.length, { lookup: publicLookup });
    expect(stories).toHaveLength(ids.length);
    expect(maxInFlight).toBeGreaterThan(1);
    expect(maxInFlight).toBeLessThanOrEqual(4);
  });

  it("skips items that fail and keeps the rest", async () => {
    const { fetchFn } = fakeApi({
      [`${API}/topstories.json`]: [201, 202, 203],
      [`${API}/item/201.json`]: { id: 201, type: "story", title: "Kept", time: 1_800_000_000 },
      // 202 answers 404, and 203 has the wrong shape.
      [`${API}/item/203.json`]: { id: "203" },
    });
    expect((await fetchHackerNews(fetchFn)).map((story) => story.title)).toEqual(["Kept"]);
  });

  it("fails when every item fails", async () => {
    const { fetchFn } = fakeApi({ [`${API}/topstories.json`]: [301, 302] });
    await expect(fetchHackerNews(fetchFn)).rejects.toThrow(/HTTP 404/);
  });

  it("links to the HN page instead of a link that is not http(s)", async () => {
    const { fetchFn } = fakeApi({
      [`${API}/topstories.json`]: [401],
      [`${API}/item/401.json`]: {
        id: 401,
        type: "story",
        title: "Odd link",
        url: "javascript:alert(1)",
      },
    });
    expect((await fetchHackerNews(fetchFn))[0]?.url).toBe(
      "https://news.ycombinator.com/item?id=401",
    );
  });

  it("rejects a response of the wrong shape", async () => {
    const { fetchFn } = fakeApi({ [`${API}/topstories.json`]: { error: "nope" } });
    await expect(fetchHackerNews(fetchFn)).rejects.toThrow();
  });
});
