import { describe, expect, it } from "vitest";
import type { Gesture } from "../shared/feedback.ts";
import type { StoryArticle } from "../shared/reader.ts";
import { seenBefore, storyNote } from "./story.ts";

function other(id: number, rating: Gesture | null): StoryArticle {
  return {
    id,
    title: `Article ${id}`,
    sourceTitle: "Example feed",
    author: null,
    url: null,
    publishedAt: null,
    rating,
  };
}

describe("seenBefore", () => {
  it("says what was done with the story, saving it above all", () => {
    expect(seenBefore([other(1, null)])).toBeNull();
    expect(seenBefore([other(1, "swipeLeft"), other(2, null)])).toBe("skipped");
    expect(seenBefore([other(1, "swipeLeft"), other(2, "swipeRight")])).toBe("saved");
    expect(seenBefore([other(1, "swipeRight"), other(2, "scrolledToEnd")])).toBe("saved");
    expect(seenBefore([other(1, "love")])).toBe("read");
  });
});

describe("storyNote", () => {
  it("counts the unrated articles and tells if the story was seen", () => {
    expect(storyNote(undefined)).toBeNull();
    expect(storyNote([other(1, null)])).toBe("1 more article on this story");
    expect(storyNote([other(1, "love")])).toBe("More on a story you read");
    expect(storyNote([other(1, "love"), other(2, null), other(3, null)])).toBe(
      "More on a story you read · 2 more articles on this story",
    );
  });
});
