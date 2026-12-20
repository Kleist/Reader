import { describe, expect, it } from "vitest";
import { extractArticleContent, fetchArticleContent } from "./content.ts";
import type { Fetch } from "./http.ts";

const ARTICLE_HTML = `<!doctype html>
<html>
  <head><title>Synthetic Essay</title></head>
  <body>
    <nav><a href="/home">Home</a><a href="/about">About</a></nav>
    <main>
      <article>
        <h1>Synthetic Essay</h1>
        <p>First paragraph of a synthetic essay that is long enough for Readability to recognize it as real article prose and strip the navigation bar around it.</p>
        <p>Second paragraph with a <a href="/more">relative link</a> and enough extra words to clear the content length heuristic comfortably in tests.</p>
        <p>Third paragraph continuing the synthetic essay with an <img src="/img/diagram.png" alt="Diagram"> so we can confirm image URLs are kept.</p>
      </article>
    </main>
    <footer>Copyright Example</footer>
  </body>
</html>`;

describe("extractArticleContent", () => {
  it("extracts the main article HTML and strips navigation", () => {
    const html = extractArticleContent(ARTICLE_HTML, "https://example.com/posts/essay");
    expect(html).not.toBeNull();
    expect(html).toContain("First paragraph of a synthetic essay");
    expect(html).toContain("Second paragraph");
    expect(html).not.toContain("Copyright Example");
  });

  it("returns null for an empty page", () => {
    expect(extractArticleContent("<html><body></body></html>", "https://example.com")).toBeNull();
  });

  it("resolves relative links against the article URL", () => {
    const html = extractArticleContent(ARTICLE_HTML, "https://example.com/posts/essay");
    expect(html).toContain('href="https://example.com/more"');
    expect(html).toContain('src="https://example.com/img/diagram.png"');
  });

  it("replaces an invalid existing base element", () => {
    const withBadBase = ARTICLE_HTML.replace("<head>", '<head><base href="javascript:alert(1)">');
    const html = extractArticleContent(withBadBase, "https://example.com/posts/essay");
    expect(html).toContain('href="https://example.com/more"');
  });
});

describe("fetchArticleContent", () => {
  it("fetches and extracts HTML article content", async () => {
    const fetchFn: Fetch = async () =>
      new Response(ARTICLE_HTML, { headers: { "Content-Type": "text/html; charset=utf-8" } });
    const html = await fetchArticleContent(fetchFn, "https://example.com/posts/essay");
    expect(html).toContain("First paragraph of a synthetic essay");
  });

  it("decodes HTML using meta charset when Content-Type omits it", async () => {
    const latin1 = Buffer.from(
      ARTICLE_HTML.replace("<head>", '<head><meta charset="iso-8859-1">').replace(
        "<h1>Synthetic Essay</h1>",
        "<h1>Syntetisk æøå</h1>",
      ),
      "latin1",
    );
    const fetchFn: Fetch = async () =>
      new Response(latin1, { headers: { "Content-Type": "text/html" } });
    const html = await fetchArticleContent(fetchFn, "https://example.com/posts/essay");
    expect(html).toContain("Syntetisk æøå");
  });

  it("returns null for non-HTML responses", async () => {
    const fetchFn: Fetch = async () =>
      new Response("%PDF-1.7", { headers: { "Content-Type": "application/pdf" } });
    expect(await fetchArticleContent(fetchFn, "https://example.com/paper.pdf")).toBeNull();
  });

  it("returns null when Content-Type is missing", async () => {
    const fetchFn: Fetch = async () => new Response(ARTICLE_HTML);
    expect(await fetchArticleContent(fetchFn, "https://example.com/no-type")).toBeNull();
  });

  it("returns null on 304 responses", async () => {
    const fetchFn: Fetch = async () => new Response(null, { status: 304 });
    expect(await fetchArticleContent(fetchFn, "https://example.com/unchanged")).toBeNull();
  });

  it("returns null for oversized responses declared via Content-Length", async () => {
    const fetchFn: Fetch = async () =>
      new Response(ARTICLE_HTML, {
        headers: { "Content-Type": "text/html", "Content-Length": String(10 * 1024 * 1024) },
      });
    expect(await fetchArticleContent(fetchFn, "https://example.com/huge")).toBeNull();
  });

  it("returns null when a streamed body exceeds the limit without Content-Length", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const chunk = new Uint8Array(1024 * 1024).fill(97);
        for (let i = 0; i < 6; i += 1) controller.enqueue(chunk);
        controller.close();
      },
    });
    const fetchFn: Fetch = async () =>
      new Response(stream, { headers: { "Content-Type": "text/html" } });
    expect(await fetchArticleContent(fetchFn, "https://example.com/stream")).toBeNull();
  });

  it("follows public redirects and resolves relative links against the final URL", async () => {
    const fetchFn: Fetch = async (input) => {
      if (String(input) === "https://example.com/old") {
        return new Response(null, {
          status: 302,
          headers: { Location: "https://cdn.example.org/new/post" },
        });
      }
      return new Response(ARTICLE_HTML, { headers: { "Content-Type": "text/html" } });
    };
    const html = await fetchArticleContent(fetchFn, "https://example.com/old");
    expect(html).toContain('href="https://cdn.example.org/more"');
  });

  it("blocks redirects to private or internal hosts", async () => {
    const requested: string[] = [];
    const fetchFn: Fetch = async (input) => {
      requested.push(String(input));
      return new Response(null, {
        status: 302,
        headers: { Location: "http://169.254.169.254/latest/meta-data/" },
      });
    };
    expect(await fetchArticleContent(fetchFn, "https://example.com/bounce")).toBeNull();
    expect(requested).toEqual(["https://example.com/bounce"]);
  });

  it("returns null for non-http(s), loopback, private, and internal URLs without fetching", async () => {
    let called = false;
    const fetchFn: Fetch = async () => {
      called = true;
      return new Response(ARTICLE_HTML, { headers: { "Content-Type": "text/html" } });
    };
    for (const url of [
      "javascript:alert(1)",
      "http://localhost/admin",
      "http://127.0.0.1/secret",
      "http://10.0.0.1/internal",
      "http://192.168.1.1/router",
      "http://169.254.169.254/latest/meta-data/",
      "http://[::1]/local",
      "http://app.internal/metrics",
    ]) {
      expect(await fetchArticleContent(fetchFn, url)).toBeNull();
    }
    expect(called).toBe(false);
  });

  it("returns null when the HTTP request fails", async () => {
    const fetchFn: Fetch = async () => new Response("Forbidden", { status: 403 });
    expect(await fetchArticleContent(fetchFn, "https://example.com/blocked")).toBeNull();
  });

  it("returns null when fetch throws", async () => {
    const fetchFn: Fetch = async () => {
      throw new Error("network down");
    };
    expect(await fetchArticleContent(fetchFn, "https://example.com/down")).toBeNull();
  });
});
