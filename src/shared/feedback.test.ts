import { describe, expect, it } from "vitest";
import { feedbackFor } from "./feedback.ts";

describe("feedbackFor", () => {
  it("swipe right likes the article and saves it for later", () => {
    expect(feedbackFor("swipeRight")).toEqual({ label: 1, readLater: true, markRead: false });
  });

  it("swipe left dislikes the article and removes it from the queue", () => {
    expect(feedbackFor("swipeLeft")).toEqual({ label: -1, readLater: false, markRead: true });
  });

  it("scrolling to the end marks the article read and liked", () => {
    expect(feedbackFor("scrolledToEnd")).toEqual({ label: 1, readLater: false, markRead: true });
  });

  it("love marks the article read and liked", () => {
    expect(feedbackFor("love")).toEqual({ label: 1, readLater: false, markRead: true });
  });
});
