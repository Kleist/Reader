import { describe, expect, it } from "vitest";
import { httpUrl } from "./url.ts";

describe("httpUrl", () => {
  it.each(["https://example.org/a?b=1&c=2", "http://example.org/"])("keeps %s", (url) => {
    expect(httpUrl(url)).toBe(url);
  });

  it.each([
    undefined,
    "",
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "/relative/path",
    "ftp://example.org/file",
  ])("refuses %j", (url) => {
    expect(httpUrl(url)).toBeNull();
  });
});
