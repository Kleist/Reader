import { describe, expect, it } from "vitest";
import { type ArticleCard, SignedOutError } from "../shared/reader.ts";
import { createHttpReaderClient } from "./httpReaderClient.ts";

const article: ArticleCard = {
  id: 7,
  title: "Synthetic",
  sourceId: 3,
  sourceTitle: "Example feed",
  author: null,
  url: "https://example.com/7",
  publishedAt: "2026-12-01T10:00:00.000Z",
  rating: null,
  score: null,
  contentHtml: "<p>Text</p>",
};

function fakeFetch(response: Response) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const fetchFn = async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return response;
  };
  return { fetchFn, calls };
}

describe("createHttpReaderClient", () => {
  it("reads an article from the API", async () => {
    const { fetchFn, calls } = fakeFetch(Response.json({ article }));
    expect(await createHttpReaderClient(fetchFn).fetchArticle(7)).toEqual(article);
    expect(calls[0]?.url).toBe("/api/articles/7");
  });

  it("rejects an article response of the wrong shape", async () => {
    const { fetchFn } = fakeFetch(Response.json({ article: { id: "7" } }));
    await expect(createHttpReaderClient(fetchFn).fetchArticle(7)).rejects.toThrow();
  });

  it("fails when the article request fails", async () => {
    const notFound = fakeFetch(Response.json({ error: "Unknown article" }, { status: 404 }));
    await expect(createHttpReaderClient(notFound.fetchFn).fetchArticle(7)).rejects.toThrow("404");
    const serverError = fakeFetch(Response.json({ error: "Oops" }, { status: 500 }));
    await expect(createHttpReaderClient(serverError.fetchFn).fetchArticle(7)).rejects.toThrow(
      "500",
    );
  });

  it("reads the queue from the API", async () => {
    const { fetchFn, calls } = fakeFetch(Response.json({ articles: [article] }));
    expect(await createHttpReaderClient(fetchFn).fetchQueue()).toEqual([article]);
    expect(calls[0]?.url).toBe("/api/queue");
  });

  it("reads Explore from the API", async () => {
    const found = { ...article, found: { reason: "liked" as const, viaTitle: "Way here" } };
    const { fetchFn, calls } = fakeFetch(Response.json({ articles: [found] }));
    expect(await createHttpReaderClient(fetchFn).fetchExplore()).toEqual([found]);
    expect(calls[0]?.url).toBe("/api/explore");
  });

  it("rejects a queue response of the wrong shape", async () => {
    const { fetchFn } = fakeFetch(Response.json({ articles: [{ id: "7" }] }));
    await expect(createHttpReaderClient(fetchFn).fetchQueue()).rejects.toThrow();
  });

  it("fails when the queue request fails", async () => {
    const { fetchFn } = fakeFetch(Response.json({ error: "Oops" }, { status: 500 }));
    await expect(createHttpReaderClient(fetchFn).fetchQueue()).rejects.toThrow("500");
  });

  it("reads the reading list from the API", async () => {
    const { contentHtml: _, ...headline } = article;
    const { fetchFn, calls } = fakeFetch(Response.json({ articles: [headline] }));
    expect(await createHttpReaderClient(fetchFn).fetchReadingList()).toEqual([headline]);
    expect(calls[0]?.url).toBe("/api/reading-list");
  });

  it("rejects a reading list response of the wrong shape", async () => {
    const { fetchFn } = fakeFetch(Response.json({ articles: [{ id: "7" }] }));
    await expect(createHttpReaderClient(fetchFn).fetchReadingList()).rejects.toThrow();
  });

  it("fails when the reading list request fails", async () => {
    const { fetchFn } = fakeFetch(Response.json({ error: "Oops" }, { status: 500 }));
    await expect(createHttpReaderClient(fetchFn).fetchReadingList()).rejects.toThrow("500");
  });

  it("reads the history and the loved articles from the API", async () => {
    const { contentHtml: _, ...headline } = article;
    const loved = { ...headline, rating: "love" as const };
    const history = fakeFetch(Response.json({ articles: [loved] }));
    expect(await createHttpReaderClient(history.fetchFn).fetchHistory()).toEqual([loved]);
    expect(history.calls[0]?.url).toBe("/api/history");
    const lovedOnly = fakeFetch(Response.json({ articles: [loved] }));
    expect(await createHttpReaderClient(lovedOnly.fetchFn).fetchHistory({ loved: true })).toEqual([
      loved,
    ]);
    expect(lovedOnly.calls[0]?.url).toBe("/api/loved");
  });

  it("asks for one source's articles when a list is filtered", async () => {
    const urls: string[] = [];
    const client = createHttpReaderClient(async (url) => {
      urls.push(url);
      return Response.json({ articles: [] });
    });
    await client.fetchQueue({ sourceId: 3 });
    await client.fetchReadingList({ sourceId: 3 });
    await client.fetchHistory({ sourceId: 3 });
    await client.fetchHistory({ loved: true, sourceId: 3 });
    expect(urls).toEqual([
      "/api/queue?source=3",
      "/api/reading-list?source=3",
      "/api/history?source=3",
      "/api/loved?source=3",
    ]);
  });

  it("reads a list's counts per source", async () => {
    const counts = { counts: [{ sourceId: 3, count: 12 }], total: 12 };
    const { fetchFn, calls } = fakeFetch(Response.json(counts));
    expect(await createHttpReaderClient(fetchFn).fetchSourceCounts("reading-list")).toEqual(counts);
    expect(calls[0]?.url).toBe("/api/source-counts?list=reading-list");
  });

  it("reports a lost session as signed out", async () => {
    const signedOut = () => Response.json({ error: "Not signed in" }, { status: 401 });
    const client = createHttpReaderClient(async () => signedOut());
    await expect(client.fetchArticle(7)).rejects.toBeInstanceOf(SignedOutError);
    await expect(client.fetchQueue()).rejects.toBeInstanceOf(SignedOutError);
    await expect(client.fetchReadingList()).rejects.toBeInstanceOf(SignedOutError);
    await expect(client.fetchHistory()).rejects.toBeInstanceOf(SignedOutError);
    await expect(client.fetchSourceCounts("queue")).rejects.toBeInstanceOf(SignedOutError);
    await expect(
      client.sendFeedback({ articleId: 7, gesture: "swipeLeft" }),
    ).rejects.toBeInstanceOf(SignedOutError);
    await expect(client.undoFeedback({ articleId: 7 })).rejects.toBeInstanceOf(SignedOutError);
  });

  it("posts feedback as JSON", async () => {
    const { fetchFn, calls } = fakeFetch(new Response(null, { status: 204 }));
    await createHttpReaderClient(fetchFn).sendFeedback({ articleId: 7, gesture: "swipeLeft" });
    expect(calls[0]?.url).toBe("/api/feedback");
    expect(calls[0]?.init?.method).toBe("POST");
    expect(calls[0]?.init?.body).toBe(JSON.stringify({ articleId: 7, gesture: "swipeLeft" }));
  });

  it("fails when the server refuses feedback", async () => {
    const { fetchFn } = fakeFetch(Response.json({ error: "Unknown article" }, { status: 404 }));
    await expect(
      createHttpReaderClient(fetchFn).sendFeedback({ articleId: 7, gesture: "swipeRight" }),
    ).rejects.toThrow("404");
  });

  it("posts an undo as JSON", async () => {
    const { fetchFn, calls } = fakeFetch(new Response(null, { status: 204 }));
    await createHttpReaderClient(fetchFn).undoFeedback({ articleId: 7 });
    expect(calls[0]?.url).toBe("/api/feedback/undo");
    expect(calls[0]?.init?.method).toBe("POST");
    expect(calls[0]?.init?.body).toBe(JSON.stringify({ articleId: 7 }));
  });

  it("fails when the server refuses an undo", async () => {
    const { fetchFn } = fakeFetch(Response.json({ error: "Unknown article" }, { status: 404 }));
    await expect(createHttpReaderClient(fetchFn).undoFeedback({ articleId: 7 })).rejects.toThrow(
      "404",
    );
  });
});
