import { describe, expect, it } from "vitest";
import { webUrl } from "./url.ts";

describe("webUrl", () => {
  it("keeps http and https links", () => {
    expect(webUrl("https://example.com/a?b=c")).toBe("https://example.com/a?b=c");
    expect(webUrl("http://example.com/")).toBe("http://example.com/");
  });

  it("drops other schemes", () => {
    expect(webUrl("javascript:alert(1)")).toBeNull();
    expect(webUrl("data:text/html,<script>alert(1)</script>")).toBeNull();
    expect(webUrl("file:///etc/passwd")).toBeNull();
  });

  it("drops missing and unparsable URLs", () => {
    expect(webUrl(null)).toBeNull();
    expect(webUrl("")).toBeNull();
    expect(webUrl("not a url")).toBeNull();
  });
});
