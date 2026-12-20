import { describe, expect, it } from "vitest";
import { fetchHackerNews } from "./hackernews.ts";
import type { Fetch } from "./http.ts";

const API = "https://hacker-news.firebaseio.com/v0";

/** A fake of the HN API, serving the given JSON bodies by URL. */
function fakeApi(bodies: Record<string, unknown>): { fetchFn: Fetch; requested: string[] } {
  const requested: string[] = [];
  const fetchFn: Fetch = async (input) => {
    const url = String(input);
    requested.push(url);
    if (!(url in bodies)) return new Response("not found", { status: 404 });
    return Response.json(bodies[url]);
  };
  return { fetchFn, requested };
}

describe("fetchHackerNews", () => {
  it("maps the top stories, linking text posts to their HN page", async () => {
    const { fetchFn, requested } = fakeApi({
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
    });

    expect(await fetchHackerNews(fetchFn, 5)).toEqual([
      {
        externalId: "101",
        title: "A synthetic link",
        url: "https://example.com/link",
        author: "alice",
        contentHtml: null,
        publishedAt: new Date(1_800_000_000_000),
      },
      {
        externalId: "102",
        title: "Ask HN: A synthetic question?",
        url: "https://news.ycombinator.com/item?id=102",
        author: "bob",
        contentHtml: "<p>Question text</p>",
        publishedAt: new Date(1_800_000_060_000),
      },
    ]);
    expect(requested).not.toContain(`${API}/item/106.json`);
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
