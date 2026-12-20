import { describe, expect, it } from "vitest";
import { createSourceRequestSchema, sourceSchema, updateSourceRequestSchema } from "./sources.ts";

describe("sourceSchema", () => {
  it("parses a feed source row", () => {
    expect(
      sourceSchema.parse({
        id: 1,
        kind: "feed",
        title: "Example Feed",
        url: "https://example.com/feed.xml",
        enabled: true,
        lastFetchedAt: "2026-12-20T12:00:00.000Z",
      }),
    ).toEqual({
      id: 1,
      kind: "feed",
      title: "Example Feed",
      url: "https://example.com/feed.xml",
      enabled: true,
      lastFetchedAt: "2026-12-20T12:00:00.000Z",
    });
  });
});

describe("createSourceRequestSchema", () => {
  it("accepts a valid feed source and trims fields", () => {
    expect(
      createSourceRequestSchema.parse({
        kind: "feed",
        title: "  Synthetic Blog  ",
        url: "  https://example.com/feed.xml  ",
      }),
    ).toEqual({
      kind: "feed",
      title: "Synthetic Blog",
      url: "https://example.com/feed.xml",
    });
  });

  it("accepts a hackernews source without a URL", () => {
    expect(createSourceRequestSchema.parse({ kind: "hackernews", title: "Hacker News" })).toEqual({
      kind: "hackernews",
      title: "Hacker News",
    });
  });

  it("rejects non-http(s) URLs and blank titles", () => {
    expect(
      createSourceRequestSchema.safeParse({
        kind: "feed",
        title: "Bad URL",
        url: "javascript:alert(1)",
      }).success,
    ).toBe(false);
    expect(
      createSourceRequestSchema.safeParse({
        kind: "feed",
        title: "   ",
        url: "https://example.com/feed.xml",
      }).success,
    ).toBe(false);
    expect(
      createSourceRequestSchema.safeParse({
        kind: "feed",
        title: "Too long",
        url: `https://example.com/${"a".repeat(2048)}`,
      }).success,
    ).toBe(false);
  });
});

describe("updateSourceRequestSchema", () => {
  it("accepts partial updates", () => {
    expect(updateSourceRequestSchema.parse({ enabled: false })).toEqual({ enabled: false });
    expect(
      updateSourceRequestSchema.parse({ title: "  Renamed  ", url: "https://example.org/atom" }),
    ).toEqual({ title: "Renamed", url: "https://example.org/atom" });
  });

  it("rejects an empty update or non-http(s) URL", () => {
    expect(updateSourceRequestSchema.safeParse({}).success).toBe(false);
    expect(updateSourceRequestSchema.safeParse({ url: "ftp://example.com/feed" }).success).toBe(
      false,
    );
  });
});
