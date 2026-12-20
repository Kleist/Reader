import { describe, expect, it } from "vitest";
import { articleText, MAX_TEXT_CHARS, plainText } from "./text.ts";

describe("plainText", () => {
  it("drops tags, scripts and styles and decodes entities", () => {
    const html =
      "<h1>Tides</h1><style>p{}</style><p>Fish &amp; chips&nbsp;&lt;3 &#230;bler &#x2014; ok</p><script>alert(1)</script>";
    expect(plainText(html)).toBe("Tides Fish & chips <3 æbler — ok");
  });

  it("keeps a bare < in text and drops comments", () => {
    expect(plainText("<p>a < b and c > d</p><!-- x > y -->")).toBe("a < b and c > d");
  });

  it("leaves unknown entities as they are", () => {
    expect(plainText("a &bogus; b")).toBe("a &bogus; b");
  });
});

describe("articleText", () => {
  it("puts title, source and author before the text", () => {
    const text = articleText({
      title: "Tidal power",
      sourceTitle: "Example Blog",
      author: "Alex",
      contentHtml: "<p>Body</p>",
    });
    expect(text).toBe("Tidal power\nExample Blog · Alex\n\nBody");
  });

  it("works without author or content, and caps the length", () => {
    expect(articleText({ title: "T", sourceTitle: "S", author: null, contentHtml: null })).toBe(
      "T\nS",
    );
    const long = articleText({
      title: "T",
      sourceTitle: "S",
      author: null,
      contentHtml: `<p>${"word ".repeat(5000)}</p>`,
    });
    expect(long).toHaveLength(MAX_TEXT_CHARS);
  });

  it("does not cut an emoji in half at the cap", () => {
    // "T\nS\n\n" is 5 characters, so the emoji's two halves straddle the cap.
    const html = `${"a".repeat(MAX_TEXT_CHARS - 6)}😀`;
    const text = articleText({ title: "T", sourceTitle: "S", author: null, contentHtml: html });
    expect(text).toHaveLength(MAX_TEXT_CHARS - 1);
    expect(text.endsWith("a")).toBe(true);
  });
});
