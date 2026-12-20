import { describe, expect, it } from "vitest";
import { parseNewSource } from "./new-source.ts";

describe("parseNewSource", () => {
  it("reads a feed", () => {
    expect(parseNewSource(["feed", "Blog", "https://blog.example.org/feed"])).toEqual({
      kind: "feed",
      title: "Blog",
      url: "https://blog.example.org/feed",
    });
  });

  it("reads a lore.kernel.org search as a feed of its Atom URL", () => {
    expect(parseNewSource(["lore", "Widgets", "linux-media", "s:widget"])).toEqual({
      kind: "feed",
      title: "Widgets",
      url: "https://lore.kernel.org/linux-media/?q=s%3Awidget&x=A",
    });
  });

  it("reads Hacker News, which has no URL", () => {
    expect(parseNewSource(["hackernews", "Hacker News"])).toEqual({
      kind: "hackernews",
      title: "Hacker News",
      url: null,
    });
  });

  it.each([
    [[]],
    [["feed", "Blog"]],
    [["feed", "Blog", "not a url"]],
    [["feed", "Blog", "file:///etc/passwd"]],
    [["feed", "", "https://blog.example.org/feed"]],
    [["lore", "Widgets", "linux-media"]],
    [["lore", "Widgets", "../etc", "s:widget"]],
    [["lore", "Widgets", "linux-media", " "]],
    [["podcast", "Show", "https://example.com"]],
  ])("refuses %j", (args) => {
    expect(parseNewSource(args)).toBeNull();
  });
});
