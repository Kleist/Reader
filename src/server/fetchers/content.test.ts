import { describe, expect, it } from "vitest";
import { extractArticleContent, fetchArticleContent } from "./content.ts";
import type { Fetch } from "./http.ts";
import type { HostLookup } from "./publicUrl.ts";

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

const publicLookup: HostLookup = async () => [{ address: "93.184.216.34", family: 4 }];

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

  it("preserves and resolves a relative existing base element", () => {
    const withRelativeBase = ARTICLE_HTML.replace(
      "<head>",
      '<head><base href="/subpath/">',
    ).replace('href="/more"', 'href="more"');
    const html = extractArticleContent(withRelativeBase, "https://example.com/posts/essay");
    expect(html).toContain('href="https://example.com/subpath/more"');
  });

  it("replaces an invalid existing base element", () => {
    const withBadBase = ARTICLE_HTML.replace("<head>", '<head><base href="javascript:alert(1)">');
    const html = extractArticleContent(withBadBase, "https://example.com/posts/essay");
    expect(html).toContain('href="https://example.com/more"');
  });

  it("keeps only the page's own article when it leads a stream of others", () => {
    const others = Array.from(
      { length: 5 },
      (_, i) =>
        `<li><article><h2>Other ${i}</h2><div itemProp="articleBody"><p>Unrelated brief number ${i}, with enough words in it to look just as much like article prose as the one that was asked for.</p></div></article></li>`,
    ).join("");
    const page = `<!doctype html><html><body><main>
      <article itemScope="" itemType="https://schema.org/NewsArticle"><h1>Own brief</h1>
        <div itemProp="articleBody"><p>The brief that this page is about, which is only a sentence or two long.</p></div>
      </article>
      <ol>${others}</ol></main></body></html>`;
    const html = extractArticleContent(page, "https://example.com/briefs/own");
    expect(html).toContain("The brief that this page is about");
    expect(html).not.toContain("Unrelated brief");
  });

  it.each([
    [
      "a marked-up comment inside it",
      (prose: string) =>
        `<article>${prose}<article itemscope itemtype="https://schema.org/Comment"><p itemprop="articleBody">A reader's comment.</p></article></article>`,
    ],
    [
      "a marked-up card after it",
      (prose: string) =>
        `<article>${prose}</article><aside><article itemscope itemtype="https://schema.org/BlogPosting"><p itemprop="articleBody">Another post.</p></article></aside>`,
    ],
    [
      "its body outside the marked-up article",
      (prose: string) =>
        `<article itemscope itemtype="https://schema.org/NewsArticle"><h1>Title</h1><p>Lead.</p></article><div>${prose}</div><article><p>Other.</p></article>`,
    ],
  ])("keeps the main prose of a page with %s", (_, body) => {
    const prose = `<p>${"The main prose of the page, in a sentence of ordinary length. ".repeat(12)}</p>`;
    const page = `<!doctype html><html><body><main>${body(prose)}</main></body></html>`;
    expect(extractArticleContent(page, "https://example.com/post")).toContain("The main prose");
  });
});

describe("fetchArticleContent", () => {
  it("fetches and extracts HTML article content", async () => {
    const fetchFn: Fetch = async () =>
      new Response(ARTICLE_HTML, { headers: { "Content-Type": "text/html; charset=utf-8" } });
    const html = await fetchArticleContent(
      fetchFn,
      "https://example.com/posts/essay",
      publicLookup,
    );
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
    const html = await fetchArticleContent(
      fetchFn,
      "https://example.com/posts/essay",
      publicLookup,
    );
    expect(html).toContain("Syntetisk æøå");
  });

  it("returns null for non-HTML responses", async () => {
    const fetchFn: Fetch = async () =>
      new Response("%PDF-1.7", { headers: { "Content-Type": "application/pdf" } });
    expect(
      await fetchArticleContent(fetchFn, "https://example.com/paper.pdf", publicLookup),
    ).toBeNull();
  });

  it("embeds web-renderable image responses without reading the body", async () => {
    let canceled = false;
    let read = false;
    const stream = new ReadableStream<Uint8Array>(
      {
        pull() {
          read = true;
        },
        cancel() {
          canceled = true;
        },
      },
      { highWaterMark: 0 },
    );
    const fetchFn: Fetch = async () =>
      new Response(stream, {
        headers: { "Content-Type": "image/webp; charset=binary", "Content-Length": "999999999" },
      });
    const html = await fetchArticleContent(fetchFn, "https://example.com/photo.webp", publicLookup);
    expect(html).toBe('<img src="https://example.com/photo.webp" alt="">');
    expect(canceled).toBe(true);
    expect(read).toBe(false);
  });

  it("resolves redirects and escapes query parameters in image URLs", async () => {
    const fetchFn: Fetch = async (input) => {
      if (String(input) === "https://example.com/image") {
        return new Response(null, {
          status: 302,
          headers: { Location: "https://cdn.example.org/pic.png?a=1&b=2" },
        });
      }
      return new Response("png", { headers: { "Content-Type": "image/png" } });
    };
    const html = await fetchArticleContent(fetchFn, "https://example.com/image", publicLookup);
    expect(html).toBe('<img src="https://cdn.example.org/pic.png?a=1&amp;b=2" alt="">');
  });

  it("returns null for non-web image types", async () => {
    const fetchFn: Fetch = async () =>
      new Response("tiff", { headers: { "Content-Type": "image/tiff" } });
    expect(
      await fetchArticleContent(fetchFn, "https://example.com/scan.tiff", publicLookup),
    ).toBeNull();
  });

  it("handles uppercase Content-Type for svg+xml and escapes HTML attribute characters", async () => {
    const fetchFn: Fetch = async () => {
      const response = new Response("<svg/>", { headers: { "Content-Type": "IMAGE/SVG+XML" } });
      Object.defineProperty(response, "url", {
        value: 'https://cdn.example.org/chart.svg?a=1&b="2"&c=<3>',
      });
      return response;
    };
    const html = await fetchArticleContent(fetchFn, "https://example.com/chart.svg", publicLookup);
    expect(html).toBe(
      '<img src="https://cdn.example.org/chart.svg?a=1&amp;b=&quot;2&quot;&amp;c=&lt;3&gt;" alt="">',
    );
  });

  it("returns null on 204 and 205 image responses", async () => {
    for (const status of [204, 205]) {
      const fetchFn: Fetch = async () =>
        new Response(null, { status, headers: { "Content-Type": "image/png" } });
      expect(
        await fetchArticleContent(fetchFn, "https://example.com/empty.png", publicLookup),
      ).toBeNull();
    }
  });

  it("blocks redirects to private or internal hosts serving images", async () => {
    const requested: string[] = [];
    const fetchFn: Fetch = async (input) => {
      requested.push(String(input));
      if (String(input) === "https://example.com/img-bounce") {
        return new Response(null, {
          status: 302,
          headers: { Location: "http://127.0.0.1/secret.png" },
        });
      }
      return new Response("png", { headers: { "Content-Type": "image/png" } });
    };
    expect(
      await fetchArticleContent(fetchFn, "https://example.com/img-bounce", publicLookup),
    ).toBeNull();
    expect(requested).toEqual(["https://example.com/img-bounce"]);
  });

  it("returns null when Content-Type is missing", async () => {
    const fetchFn: Fetch = async () => new Response(ARTICLE_HTML);
    expect(
      await fetchArticleContent(fetchFn, "https://example.com/no-type", publicLookup),
    ).toBeNull();
  });

  it("returns null on 304 responses", async () => {
    const fetchFn: Fetch = async () => new Response(null, { status: 304 });
    expect(
      await fetchArticleContent(fetchFn, "https://example.com/unchanged", publicLookup),
    ).toBeNull();
  });

  it("returns null for oversized responses declared via Content-Length", async () => {
    const fetchFn: Fetch = async () =>
      new Response(ARTICLE_HTML, {
        headers: { "Content-Type": "text/html", "Content-Length": String(10 * 1024 * 1024) },
      });
    expect(await fetchArticleContent(fetchFn, "https://example.com/huge", publicLookup)).toBeNull();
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
    expect(
      await fetchArticleContent(fetchFn, "https://example.com/stream", publicLookup),
    ).toBeNull();
  });

  it("follows public redirects, shares one timeout signal, and resolves links against final URL", async () => {
    const signals: (AbortSignal | null | undefined)[] = [];
    const fetchFn: Fetch = async (input, init) => {
      signals.push(init?.signal);
      if (String(input) === "https://example.com/old") {
        return new Response(null, {
          status: 302,
          headers: { Location: "https://cdn.example.org/new/post" },
        });
      }
      return new Response(ARTICLE_HTML, { headers: { "Content-Type": "text/html" } });
    };
    const html = await fetchArticleContent(fetchFn, "https://example.com/old", publicLookup);
    expect(html).toContain('href="https://cdn.example.org/more"');
    expect(signals).toHaveLength(2);
    expect(signals[0]).toBe(signals[1]);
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
    expect(
      await fetchArticleContent(fetchFn, "https://example.com/bounce", publicLookup),
    ).toBeNull();
    expect(requested).toEqual(["https://example.com/bounce"]);
  });

  it("blocks hostnames that resolve to private or loopback IPs", async () => {
    let called = false;
    const fetchFn: Fetch = async () => {
      called = true;
      return new Response(ARTICLE_HTML, { headers: { "Content-Type": "text/html" } });
    };
    const privateDns: HostLookup = async () => [{ address: "127.0.0.1", family: 4 }];
    expect(
      await fetchArticleContent(fetchFn, "https://localtest.example/admin", privateDns),
    ).toBeNull();
    const mappedDns: HostLookup = async () => [{ address: "::ffff:169.254.169.254", family: 6 }];
    expect(await fetchArticleContent(fetchFn, "https://rebind.example/meta", mappedDns)).toBeNull();
    expect(called).toBe(false);
  });

  it("returns null when DNS lookup fails or returns no addresses", async () => {
    let called = false;
    const fetchFn: Fetch = async () => {
      called = true;
      return new Response(ARTICLE_HTML, { headers: { "Content-Type": "text/html" } });
    };
    const failingDns: HostLookup = async () => {
      throw new Error("ENOTFOUND");
    };
    const emptyDns: HostLookup = async () => [];
    expect(await fetchArticleContent(fetchFn, "https://missing.example/", failingDns)).toBeNull();
    expect(await fetchArticleContent(fetchFn, "https://empty.example/", emptyDns)).toBeNull();
    expect(called).toBe(false);
  });

  it("returns null for non-http(s), loopback, private, IPv4-embedded IPv6, and internal URLs", async () => {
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
      "http://[::ffff:127.0.0.1]/local",
      "http://[::ffff:169.254.169.254]/latest/meta-data/",
      "http://[::ffff:10.0.0.1]/internal",
      "http://[0:0:0:0:0:ffff:127.0.0.1]/local",
      "http://[::127.0.0.1]/compat",
      "http://[64:ff9b::127.0.0.1]/nat64",
      "http://[2002:7f00:0001::]/6to4",
      "http://app.internal/metrics",
    ]) {
      expect(await fetchArticleContent(fetchFn, url, publicLookup)).toBeNull();
    }
    expect(called).toBe(false);
  });

  it("returns null when the HTTP request fails", async () => {
    const fetchFn: Fetch = async () => new Response("Forbidden", { status: 403 });
    expect(
      await fetchArticleContent(fetchFn, "https://example.com/blocked", publicLookup),
    ).toBeNull();
  });

  it("returns null when fetch throws", async () => {
    const fetchFn: Fetch = async () => {
      throw new Error("network down");
    };
    expect(await fetchArticleContent(fetchFn, "https://example.com/down", publicLookup)).toBeNull();
  });
});
