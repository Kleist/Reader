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
    [["podcast", "Show", "https://example.com"]],
  ])("refuses %j", (args) => {
    expect(parseNewSource(args)).toBeNull();
  });
});
