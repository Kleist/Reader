import { describe, expect, it } from "vitest";
import { isImageUrl, siteName, webUrl } from "./url.ts";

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

describe("isImageUrl", () => {
  it("accepts web-renderable image extensions regardless of case, query, or hash", () => {
    for (const url of [
      "https://example.com/a.png",
      "https://example.com/a.jpg",
      "https://example.com/a.jpeg",
      "https://example.com/a.gif",
      "https://example.com/a.webp",
      "https://example.com/a.avif",
      "https://example.com/a.svg",
      "https://example.com/a.bmp",
      "https://example.com/a.apng",
      "http://example.com/PHOTO.JPG",
      "https://example.com/shot.Png?w=800#top",
    ]) {
      expect(isImageUrl(url), url).toBe(true);
    }
  });

  it("rejects non-image paths, query-only extensions, non-web schemes, and unsupported types", () => {
    for (const url of [
      null,
      "",
      "not a url",
      "https://example.com/post",
      "https://example.com/view?img=a.png",
      "https://example.com/scan.tiff",
      "https://example.com/paper.pdf",
      "javascript:alert(1)//a.png",
      "data:image/png;base64,abc",
    ]) {
      expect(isImageUrl(url), String(url)).toBe(false);
    }
  });
});

describe("siteName", () => {
  it("gives the host without www, keeping other subdomains", () => {
    expect(siteName("https://www.example.com/a?b=c")).toBe("example.com");
    expect(siteName("http://blog.example.org:8080/")).toBe("blog.example.org");
  });

  it("gives nothing for links that are not web links", () => {
    expect(siteName(null)).toBeNull();
    expect(siteName("not a url")).toBeNull();
    expect(siteName("javascript:alert(1)")).toBeNull();
  });
});
