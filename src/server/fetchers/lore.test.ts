import { describe, expect, it } from "vitest";
import { loreSearchFeedUrl } from "./lore.ts";

describe("loreSearchFeedUrl", () => {
  it("builds the Atom search feed of a list", () => {
    const url = new URL(loreSearchFeedUrl("linux-media", "s:widget OR dfn:drivers/media/widget"));
    expect(url.origin).toBe("https://lore.kernel.org");
    expect(url.pathname).toBe("/linux-media/");
    expect(url.searchParams.get("q")).toBe("s:widget OR dfn:drivers/media/widget");
    expect(url.searchParams.get("x")).toBe("A");
  });

  it("escapes the query", () => {
    expect(loreSearchFeedUrl("all", 's:"a&b" OR c#d')).toBe(
      "https://lore.kernel.org/all/?q=s%3A%22a%26b%22+OR+c%23d&x=A",
    );
  });

  it.each([
    ["", "widget"],
    ["../etc", "widget"],
    ["Linux-Media", "widget"],
    ["linux-media/x", "widget"],
    ["linux-media", "   "],
  ])("refuses list %j with query %j", (list, query) => {
    expect(() => loreSearchFeedUrl(list, query)).toThrow();
  });
});
