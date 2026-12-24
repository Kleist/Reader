import { describe, expect, it } from "vitest";
import { type ArticleCard, createMemoryReaderClient, feedbackForCard } from "./reader.ts";

function article(id: number, sourceId = 1): ArticleCard {
  return {
    id,
    title: `Article ${id}`,
    sourceId,
    sourceTitle: "Example feed",
    author: null,
    url: null,
    publishedAt: null,
    rating: null,
    score: null,
    contentHtml: "<p>Text</p>",
  };
}

describe("feedbackForCard", () => {
  const { sourceId: _, score: __, contentHtml: ___, ...other } = article(2);
  const card: ArticleCard = {
    ...article(1),
    story: [other, { ...other, id: 3, rating: "swipeLeft" }],
  };

  it("saves or loves only the article shown, and likes the rest of its story", () => {
    for (const gesture of ["swipeRight", "love"] as const) {
      expect(feedbackForCard(card, gesture)).toEqual([
        { articleId: 1, gesture },
        { articleId: 2, gesture: "scrolledToEnd" },
      ]);
    }
  });

  it("dislikes the whole story", () => {
    expect(feedbackForCard(card, "swipeLeft")).toEqual([
      { articleId: 1, gesture: "swipeLeft" },
      { articleId: 2, gesture: "swipeLeft" },
    ]);
  });
});

describe("createMemoryReaderClient", () => {
  it("returns the articles in their given order", async () => {
    const { client } = createMemoryReaderClient([article(2), article(1)]);
    expect((await client.fetchQueue()).map((a) => a.id)).toEqual([2, 1]);
  });

  it("filters every list by source", async () => {
    const { client } = createMemoryReaderClient([1, 2, 3, 4].map((id) => article(id, id % 2)));
    await client.sendFeedback({ articleId: 1, gesture: "swipeRight" });
    await client.sendFeedback({ articleId: 2, gesture: "swipeRight" });
    const filter = { sourceId: 1 };
    expect((await client.fetchQueue(filter)).map((a) => a.id)).toEqual([3]);
    expect((await client.fetchReadingList(filter)).map((a) => a.id)).toEqual([1]);
    expect((await client.fetchHistory(filter)).map((a) => a.id)).toEqual([1]);
  });

  it("returns a full article by id and rejects unknown ids", async () => {
    const first = article(1);
    const { client } = createMemoryReaderClient([first, article(2)]);
    expect(await client.fetchArticle(1)).toEqual(first);
    await expect(client.fetchArticle(9)).rejects.toThrow("Unknown article 9");
  });

  it("records feedback and drops rated articles from the queue", async () => {
    const { client, sent } = createMemoryReaderClient([article(1), article(2)]);
    await client.sendFeedback({ articleId: 1, gesture: "swipeLeft" });
    expect(sent).toEqual([{ articleId: 1, gesture: "swipeLeft" }]);
    expect((await client.fetchQueue()).map((a) => a.id)).toEqual([2]);
  });

  it("puts an undone article back in the queue", async () => {
    const { client, undone } = createMemoryReaderClient([article(1), article(2)]);
    await client.sendFeedback({ articleId: 1, gesture: "swipeLeft" });
    await client.undoFeedback({ articleId: 1 });
    expect(undone).toEqual([{ articleId: 1 }]);
    expect((await client.fetchQueue()).map((a) => a.id)).toEqual([1, 2]);
  });

  it("rejects feedback for an unknown article", async () => {
    const { client, sent } = createMemoryReaderClient([article(1)]);
    await expect(client.sendFeedback({ articleId: 9, gesture: "swipeRight" })).rejects.toThrow(
      "Unknown article 9",
    );
    expect(sent).toEqual([]);
  });

  it("returns saved read-later headlines and drops undone ones", async () => {
    const { client } = createMemoryReaderClient([article(1), article(2), article(3)]);
    await client.sendFeedback({ articleId: 1, gesture: "swipeRight" });
    await client.sendFeedback({ articleId: 2, gesture: "swipeLeft" });
    await client.sendFeedback({ articleId: 3, gesture: "scrolledToEnd" });
    const list = await client.fetchReadingList();
    expect(list.map((a) => a.id)).toEqual([1]);
    expect("contentHtml" in (list[0] ?? {})).toBe(false);
    await client.undoFeedback({ articleId: 1 });
    expect(await client.fetchReadingList()).toEqual([]);
  });

  it("removes saved articles from the reading list when marked read or dismissed", async () => {
    const { client } = createMemoryReaderClient([article(1), article(2), article(3)]);
    await client.sendFeedback({ articleId: 1, gesture: "swipeRight" });
    await client.sendFeedback({ articleId: 2, gesture: "swipeRight" });
    await client.sendFeedback({ articleId: 3, gesture: "swipeRight" });

    await client.sendFeedback({ articleId: 1, gesture: "scrolledToEnd" });
    await client.sendFeedback({ articleId: 2, gesture: "swipeLeft" });

    expect((await client.fetchReadingList()).map((a) => a.id)).toEqual([3]);
  });

  it("lists rated articles, latest rating first, with their rating", async () => {
    const { client } = createMemoryReaderClient([article(1), article(2), article(3)]);
    await client.sendFeedback({ articleId: 1, gesture: "love" });
    await client.sendFeedback({ articleId: 2, gesture: "swipeLeft" });
    await client.sendFeedback({ articleId: 3, gesture: "swipeRight" });
    await client.undoFeedback({ articleId: 3 });
    await client.sendFeedback({ articleId: 1, gesture: "love" });

    const history = await client.fetchHistory();
    expect(history.map((a) => [a.id, a.rating])).toEqual([
      [1, "love"],
      [2, "swipeLeft"],
    ]);
    expect((await client.fetchHistory({ loved: true })).map((a) => a.id)).toEqual([1]);
    expect((await client.fetchArticle(2)).rating).toBe("swipeLeft");
  });
});
