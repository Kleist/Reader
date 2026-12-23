import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { decodeText, fetchFeed, parseFeed, parseTitledFeed } from "./feed.ts";
import type { Fetch } from "./http.ts";
import type { HostLookup } from "./publicUrl.ts";

const publicLookup: HostLookup = async () => [{ address: "93.184.216.34", family: 4 }];

const fixture = (name: string) =>
  readFileSync(new URL(`fixtures/${name}`, import.meta.url), "utf8");

describe("parseTitledFeed", () => {
  it("reads the feed's own title from RSS and Atom", () => {
    expect(parseTitledFeed(fixture("rss.xml")).title).toBe("Example News: Science");
    expect(parseTitledFeed(fixture("atom.xml")).title).toBe("Example Blog");
  });
});

describe("parseFeed", () => {
  it("makes a name of the address Lemmy gives for an author", () => {
    const [article] = parseFeed(`<?xml version="1.0"?>
<rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel><title>Moss</title><item>
<title>A post</title><guid>https://lemmy.example/post/1</guid>
<dc:creator>https://home.example/u/ann</dc:creator></item></channel></rss>`);
    expect(article?.author).toBe("ann@home.example");
  });

  describe("of a Lemmy post", () => {
    const byline = `submitted by <a href="https://home.example/u/ann">ann</a> to <a href="https://lemmy.example/c/moss">moss</a><br>5 points | <a href="https://lemmy.example/post/1">2 comments</a>`;
    const post = (description: string, enclosure = "") =>
      parseFeed(`<?xml version="1.0"?>
<rss version="2.0"><channel><title>Moss</title><item><title>A post</title>
<link>https://lemmy.example/post/1</link><guid>https://lemmy.example/post/1</guid>
<description><![CDATA[${description}]]></description>${enclosure}</item></channel></rss>`)[0];

    it("tells the article it links to from what the sender wrote", () => {
      const url = "https://site.example/moss?a=1&b=2";
      const article = post(
        `${byline}<br><a href="${url}">${url}</a><p>My own view.</p>`,
        `<enclosure url="${url.replace("&", "&amp;")}" type="text/html" length="0"/>`,
      );
      expect(article?.url).toBe(url);
      expect(article?.linked).toEqual({ url, intro: `${byline}<p>My own view.</p>` });
    });

    it("knows a post sent from another kind of server", () => {
      const url = "https://site.example/moss";
      const article = post(
        `${byline.replace("/u/ann", "/users/ann")}<br><a href="${url}">${url}</a>`,
        `<enclosure url="${url}" type="text/html" length="0"/>`,
      );
      expect(article?.linked?.url).toBe(url);
    });

    it("leaves pictures and posts without a link alone", () => {
      const image = "https://site.example/moss.png";
      for (const article of [
        post(`${byline}<p>Just text.</p>`),
        post(
          `${byline}<br><a href="${image}"><img src="${image}"/></a>`,
          `<enclosure url="${image}" type="image/png" length="0"/>`,
        ),
      ]) {
        expect(article?.url).toBe("https://lemmy.example/post/1");
        expect(article?.linked).toBeUndefined();
      }
    });

    it("does not take the enclosure of another feed, such as a podcast, for one", () => {
      const url = "https://site.example/1.mp3";
      const enclosure = `<enclosure url="${url}" type="audio/mpeg" length="1"/>`;
      expect(post(`Episode 1<br><a href="${url}">${url}</a>`, enclosure)?.linked).toBeUndefined();
    });
  });

  it("reads RSS 2.0 items, falling back to the link as id", () => {
    expect(parseFeed(fixture("rss.xml"))).toEqual([
      {
        externalId: "example-news-1001",
        inReplyTo: null,
        title: "Bees & flowers",
        url: "https://news.example.com/science/bees",
        author: "Ada Example",
        contentHtml: "<p>The full <b>story</b>.</p>",
        publishedAt: new Date("2026-12-15T07:00:00Z"),
      },
      {
        externalId: "https://news.example.com/science/summary-only",
        inReplyTo: null,
        title: "Summary only, no guid",
        url: "https://news.example.com/science/summary-only",
        author: "Bob Example",
        contentHtml: "<p>Escaped summary.</p>",
        publishedAt: null,
      },
    ]);
  });

  it("reads Atom entries, using the summary when there is no content", () => {
    expect(parseFeed(fixture("atom.xml"))).toEqual([
      {
        externalId: "tag:blog.example.org,2026:parser",
        inReplyTo: null,
        title: "Writing a parser",
        url: "https://blog.example.org/posts/parser",
        author: "Carol Example",
        contentHtml: "<p>Parsing <em>carefully</em>.</p>",
        publishedAt: new Date("2026-12-09T10:00:00Z"),
      },
      {
        externalId: "tag:blog.example.org,2026:thoughts",
        inReplyTo: null,
        title: "Untitled thoughts",
        url: "https://blog.example.org/posts/thoughts",
        author: null,
        contentHtml: "<p>Summary only.</p>",
        publishedAt: new Date("2026-12-01T09:30:00Z"),
      },
    ]);
  });

  it("reads lore.kernel.org-style Atom with xhtml content and only <updated>", () => {
    const [message, ...rest] = parseFeed(fixture("lore.xml"));
    expect(rest).toEqual([]);
    expect(message).toMatchObject({
      externalId: "urn:uuid:11111111-1111-4111-8111-111111111111",
      inReplyTo: "urn:uuid:22222222-2222-4222-8222-222222222222",
      title: "[PATCH v2 1/2] media: widget: Add <stream> support",
      url: "https://lore.example.org/example-list/20261219-1-dev@example.org/",
      author: "Dev Example",
      publishedAt: new Date("2026-12-19T15:59:00Z"),
    });
    expect(message?.contentHtml).toContain("Add stream support to the widget driver.");
    expect(message?.contentHtml).toContain("<pre");
  });

  it("keeps escaped text in HTML content escaped", () => {
    const rss = `<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel>
      <title>t</title>
      <item>
        <guid>code</guid>
        <content:encoded><![CDATA[<pre>&lt;script&gt;alert(1)&lt;/script&gt; a &amp; b</pre>]]></content:encoded>
      </item>
      <item><guid>escaped</guid><description>&lt;p&gt;x &amp;lt;y&amp;gt;&lt;/p&gt;</description></item>
    </channel></rss>`;
    expect(parseFeed(rss).map((a) => a.contentHtml)).toEqual([
      "<pre>&lt;script&gt;alert(1)&lt;/script&gt; a &amp; b</pre>",
      "<p>x &lt;y&gt;</p>",
    ]);

    const [lore] = parseFeed(fixture("lore.xml"));
    expect(lore?.contentHtml).toContain("Signed-off-by: Dev Example &lt;dev@example.org&gt;");
  });

  it("drops links that are not http(s)", () => {
    const rss = `<rss version="2.0"><channel><title>t</title>
      <item><guid>1</guid><link>javascript:alert(1)</link></item>
    </channel></rss>`;
    expect(parseFeed(rss)[0]?.url).toBeNull();
  });

  it("refuses a document that is not a feed", () => {
    expect(() => parseFeed("<html><body>Not a feed</body></html>")).toThrow();
  });
});

describe("fetchFeed", () => {
  it("downloads and parses the feed", async () => {
    const requested: string[] = [];
    const fetchFn: Fetch = async (input) => {
      requested.push(String(input));
      return new Response(fixture("atom.xml"));
    };
    const { articles } = await fetchFeed(
      fetchFn,
      "https://blog.example.org/feed.atom",
      undefined,
      publicLookup,
    );
    expect(requested).toEqual(["https://blog.example.org/feed.atom"]);
    expect(articles.map((a) => a.title)).toEqual(["Writing a parser", "Untitled thoughts"]);
  });

  it("sends back the validators and reads nothing when the feed is unchanged", async () => {
    const etag = '"v1"';
    const lastModified = "Thu, 10 Dec 2026 12:00:00 GMT";
    const fetchFn: Fetch = async (_input, init) => {
      const headers = new Headers(init?.headers);
      if (headers.get("If-None-Match") === etag) return new Response(null, { status: 304 });
      return new Response(fixture("atom.xml"), {
        headers: { ETag: etag, "Last-Modified": lastModified },
      });
    };

    const first = await fetchFeed(
      fetchFn,
      "https://blog.example.org/feed.atom",
      undefined,
      publicLookup,
    );
    expect(first.articles).toHaveLength(2);
    expect(first.validators).toEqual({ etag, lastModified });

    const second = await fetchFeed(
      fetchFn,
      "https://blog.example.org/feed.atom",
      first.validators,
      publicLookup,
    );
    expect(second).toEqual({ articles: [], validators: { etag, lastModified } });
  });

  it("does not follow a redirect to a private host", async () => {
    const requested: string[] = [];
    const fetchFn: Fetch = async (input) => {
      requested.push(String(input));
      return new Response(null, { status: 302, headers: { Location: "http://127.0.0.1/feed" } });
    };
    await expect(
      fetchFeed(fetchFn, "https://blog.example.org/feed", undefined, publicLookup),
    ).rejects.toThrow(/not public/);
    expect(requested).toEqual(["https://blog.example.org/feed"]);
  });

  it("refuses an enormous feed", async () => {
    const fetchFn: Fetch = async () =>
      new Response("x", { headers: { "Content-Length": String(1024 ** 3) } });
    await expect(
      fetchFeed(fetchFn, "https://blog.example.org/feed", undefined, publicLookup),
    ).rejects.toThrow(/larger than/);
  });
});

describe("decodeText", () => {
  const bytes = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));

  it("uses the charset from Content-Type", () => {
    expect(
      decodeText(
        bytes("<title>Grøn omstilling</title>"),
        "application/rss+xml; charset=ISO-8859-1",
      ),
    ).toBe("<title>Grøn omstilling</title>");
  });

  it("uses the encoding from the XML declaration", () => {
    const xml = '<?xml version="1.0" encoding="windows-1252"?><title>Grøn</title>';
    expect(decodeText(bytes(xml), null)).toBe(xml);
  });

  it("defaults to UTF-8", () => {
    expect(decodeText(new TextEncoder().encode("<title>Grøn</title>"), null)).toBe(
      "<title>Grøn</title>",
    );
  });

  it("falls back to UTF-8 for an unknown charset", () => {
    expect(
      decodeText(new TextEncoder().encode("<title>Grøn</title>"), "text/xml; charset=x-unknown"),
    ).toBe("<title>Grøn</title>");
  });
});
