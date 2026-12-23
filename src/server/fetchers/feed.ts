import { parseFeed as parseFeedXml } from "feedsmith";
import type { Fetch } from "./http.ts";
import { defaultLookup, getPublicUrl, type HostLookup, readLimitedBytes } from "./publicUrl.ts";
import type { FetchedArticle } from "./store.ts";
import { httpUrl } from "./url.ts";

type FeedItem = {
  id: string | undefined;
  inReplyTo?: string | undefined;
  title: string | undefined;
  url: string | undefined;
  author: string | undefined;
  contentHtml: string | undefined;
  linked?: FetchedArticle["linked"];
  published: string | undefined;
};

const ACCEPT = "application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.8";

/** Feeds that carry every article ever posted get large, but not this large. */
const MAX_FEED_BYTES = 20 * 1024 * 1024;
/** A feed that hangs must not hold up the run; some, such as mailing list searches, are slow. */
const TIMEOUT_MS = 30_000;

/** HTTP validators of the last response, sent back so an unchanged feed is not re-sent. */
export type FeedValidators = { etag: string | null; lastModified: string | null };

/**
 * Downloads and parses the feed at `url` with a conditional GET. When the server answers
 * 304 Not Modified there are no articles and the validators are kept. A followed site can
 * change under the owner, so it gets the same guard against private hosts and huge bodies
 * as any other page. Errors leave out the URL, which can hold a token or a search query.
 */
export async function fetchFeed(
  fetchFn: Fetch,
  url: string,
  validators: FeedValidators = { etag: null, lastModified: null },
  lookup: HostLookup = defaultLookup,
): Promise<{ articles: FetchedArticle[]; validators: FeedValidators }> {
  const headers: Record<string, string> = { Accept: ACCEPT };
  if (validators.etag) headers["If-None-Match"] = validators.etag;
  if (validators.lastModified) headers["If-Modified-Since"] = validators.lastModified;
  const fetched = await getPublicUrl(fetchFn, url, headers, lookup, TIMEOUT_MS);
  if (!fetched) throw new Error("host not found or not public, or a broken redirect");
  const { response } = fetched;
  if (response.status === 304) return { articles: [], validators };
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`HTTP ${response.status}`);
  }
  const bytes = await readLimitedBytes(response, MAX_FEED_BYTES);
  if (!bytes) throw new Error(`larger than ${MAX_FEED_BYTES} bytes`);
  return {
    articles: parseFeed(decodeText(bytes, response.headers.get("Content-Type"))),
    validators: {
      etag: response.headers.get("ETag"),
      lastModified: response.headers.get("Last-Modified"),
    },
  };
}

/**
 * The body as text in the feed's own encoding: the Content-Type charset, else the XML
 * declaration's, else UTF-8. Always assuming UTF-8 would garble feeds in ISO-8859-1 or
 * Windows-1252, for good or until READER_VERSION is next raised.
 */
export function decodeText(bytes: Uint8Array, contentType: string | null): string {
  const declaration = new TextDecoder("latin1").decode(bytes.subarray(0, 200));
  const charset =
    contentType?.match(/charset="?([\w.:-]+)/i)?.[1] ??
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
  return parseTitledFeed(xml).articles;
}

/** Like parseFeed, with the feed's own title, if any. */
export function parseTitledFeed(xml: string): {
  title: string | null;
  articles: FetchedArticle[];
} {
  const { title, items } = readFeed(xml);
  return { title: title?.trim() || null, articles: toArticles(items) };
}

function toArticles(items: FeedItem[]): FetchedArticle[] {
  return items.flatMap((item) => {
    const externalId = item.id?.trim() || item.url?.trim();
    if (!externalId) return [];
    return {
      externalId,
      inReplyTo: item.inReplyTo?.trim() || null,
      title: item.title?.trim() || "(untitled)",
      url: httpUrl(item.url),
      author: item.author?.trim() || null,
      contentHtml: item.contentHtml?.trim() || null,
      ...(item.linked && { linked: item.linked }),
      publishedAt: parseDate(item.published),
    };
  });
}

/** Lemmy gives the address of the author's page, https://<server>/u/<name>, for a name. */
function creatorName(creator: string | undefined): string | undefined {
  const [, server, name] = /^https?:\/\/([^/]+)\/u\/([^/?#]+)$/.exec(creator?.trim() ?? "") ?? [];
  return name === undefined ? creator : `${name}@${server}`;
}

/**
 * What a Lemmy post links to, if anything but an image. Lemmy writes who sent it, the
 * votes and a link to the comments, then the link, then what the sender wrote. Without
 * the link in the middle, the rest introduces the linked article.
 */
function lemmyLink(
  description: string | undefined,
  enclosure: string | undefined,
): FetchedArticle["linked"] {
  const url = httpUrl(enclosure);
  if (!url || !description || !/<a href="[^"]*\/[uc]\/[^"]*">/.test(description)) return undefined;
  const [before, ...after] = description.split(`<br><a href="${enclosure}">${enclosure}</a>`);
  if (!before || after.length !== 1) return undefined;
  return { url, intro: `${before}${after[0]}` };
}

/** The fields Reader needs, from whichever feed format the document is. */
function readFeed(xml: string): {
  title: string | undefined;
  items: FeedItem[];
} {
  const parsed = parseFeedXml(xml);
  switch (parsed.format) {
    case "rss":
      return {
        title: parsed.feed.title,
        items: (parsed.feed.items ?? []).map((item) => {
          const linked = lemmyLink(item.description, item.enclosures?.[0]?.url);
          return {
            id: item.guid?.value,
            title: item.title,
            url: linked?.url ?? item.link,
            author: creatorName(item.dc?.creators?.[0]) ?? personName(item.authors?.[0]),
            contentHtml: item.content?.encoded ?? item.description,
            linked,
            published: item.pubDate ?? item.dc?.dates?.[0],
          };
        }),
      };
    case "rdf":
      return {
        title: parsed.feed.title,
        items: (parsed.feed.items ?? []).map((item) => ({
          id: item.rdf?.about,
          title: item.title,
          url: item.link,
          author: item.dc?.creators?.[0],
          contentHtml: item.content?.encoded ?? item.description,
          published: item.dc?.dates?.[0],
        })),
      };
    case "atom":
      return {
        title: parsed.feed.title?.value,
        items: (parsed.feed.entries ?? []).map((entry) => ({
          id: entry.id,
          inReplyTo: entry.thr?.inReplyTos?.[0]?.ref?.trim() || undefined,
          title: entry.title?.value,
          url: (
            entry.links?.find((link) => (link.rel ?? "alternate") === "alternate") ??
            entry.links?.[0]
          )?.href,
          author: personName(entry.authors?.[0]),
          contentHtml: entry.content?.value ?? entry.summary?.value,
          // Mailing-list archives such as lore.kernel.org only give <updated>.
          published: entry.published ?? entry.updated,
        })),
      };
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
