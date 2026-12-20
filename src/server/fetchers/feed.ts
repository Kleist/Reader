import { parseFeed as parseFeedXml } from "feedsmith";
import { type Fetch, httpGet } from "./http.ts";
import type { FetchedArticle } from "./store.ts";
import { httpUrl } from "./url.ts";

type FeedItem = {
  id: string | undefined;
  title: string | undefined;
  url: string | undefined;
  author: string | undefined;
  contentHtml: string | undefined;
  published: string | undefined;
};

const ACCEPT = "application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.8";

/** Downloads and parses the feed at `url`. */
export async function fetchFeed(fetchFn: Fetch, url: string): Promise<FetchedArticle[]> {
  const response = await httpGet(fetchFn, url, { Accept: ACCEPT });
  return parseFeed(await decodeBody(response));
}

/**
 * The body as text in the feed's own encoding: the Content-Type charset, else the XML
 * declaration's, else UTF-8. `response.text()` would always assume UTF-8 and garble
 * feeds in ISO-8859-1 or Windows-1252 for good, since stored articles are never rewritten.
 */
export async function decodeBody(response: Response): Promise<string> {
  const bytes = new Uint8Array(await response.arrayBuffer());
  const declaration = new TextDecoder("latin1").decode(bytes.subarray(0, 200));
  const charset =
    response.headers.get("Content-Type")?.match(/charset="?([\w.:-]+)/i)?.[1] ??
    declaration.match(/^(?:\uFEFF)?<\?xml[^>]*\bencoding=["']([\w.:-]+)["']/)?.[1] ??
    "utf-8";
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    // An unknown label: UTF-8 is by far the most likely real encoding.
    return new TextDecoder().decode(bytes);
  }
}

/**
 * Reads an RSS (0.9x, 2.0), RDF (RSS 1.0) or Atom document into articles. Items with
 * neither an id nor a link cannot be recognised on the next fetch, so they are skipped.
 * Throws if the document is not a feed.
 */
export function parseFeed(xml: string): FetchedArticle[] {
  return feedItems(xml).flatMap((item) => {
    const externalId = item.id?.trim() || item.url?.trim();
    if (!externalId) return [];
    return {
      externalId,
      title: item.title?.trim() || "(untitled)",
      url: httpUrl(item.url),
      author: item.author?.trim() || null,
      contentHtml: item.contentHtml?.trim() || null,
      publishedAt: parseDate(item.published),
    };
  });
}

/** The fields Reader needs, from whichever feed format the document is. */
function feedItems(xml: string): FeedItem[] {
  const parsed = parseFeedXml(xml);
  switch (parsed.format) {
    case "rss":
      return (parsed.feed.items ?? []).map((item) => ({
        id: item.guid?.value,
        title: item.title,
        url: item.link,
        author: item.dc?.creators?.[0] ?? personName(item.authors?.[0]),
        contentHtml: item.content?.encoded ?? item.description,
        published: item.pubDate ?? item.dc?.dates?.[0],
      }));
    case "rdf":
      return (parsed.feed.items ?? []).map((item) => ({
        id: item.rdf?.about,
        title: item.title,
        url: item.link,
        author: item.dc?.creators?.[0],
        contentHtml: item.content?.encoded ?? item.description,
        published: item.dc?.dates?.[0],
      }));
    case "atom":
      return (parsed.feed.entries ?? []).map((entry) => ({
        id: entry.id,
        title: entry.title?.value,
        url: (
          entry.links?.find((link) => (link.rel ?? "alternate") === "alternate") ?? entry.links?.[0]
        )?.href,
        author: personName(entry.authors?.[0]),
        contentHtml: entry.content?.value ?? entry.summary?.value,
        // Mailing-list archives such as lore.kernel.org only give <updated>.
        published: entry.published ?? entry.updated,
      }));
    case "json":
      throw new Error("JSON Feed is not supported");
  }
}

/** RSS <author> is "email (Name)"; Atom has name and email apart. */
function personName(person: { name?: string; email?: string } | undefined): string | undefined {
  if (!person) return undefined;
  const raw = person.name ?? person.email;
  return raw?.match(/^\S+@\S+\s+\((.+)\)$/)?.[1] ?? raw;
}

function parseDate(raw: string | undefined): Date | null {
  if (!raw) return null;
  const date = new Date(raw.trim());
  return Number.isNaN(date.valueOf()) ? null : date;
}
