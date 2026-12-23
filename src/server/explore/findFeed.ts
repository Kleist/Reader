import { parseHTML } from "linkedom";
import { decodeText, parseTitledFeed } from "../fetchers/feed.ts";
import type { Fetch } from "../fetchers/http.ts";
import {
  defaultLookup,
  getPublicUrl,
  type HostLookup,
  readLimitedBytes,
} from "../fetchers/publicUrl.ts";
import type { FetchedArticle } from "../fetchers/store.ts";
import { httpUrl } from "../fetchers/url.ts";

const ACCEPT =
  "text/html, application/xhtml+xml, application/rss+xml, application/atom+xml, application/xml;q=0.9";
const MAX_BYTES = 5 * 1024 * 1024;
/** A feed whose newest article is older than this is taken for abandoned. */
const MAX_AGE_MS = 365 * 24 * 60 * 60 * 1000;
/** The first is usually the main one; some sites list one per category after it. */
const FEEDS_PER_PAGE = 2;
const FEED_LINKS = ["application/rss+xml", "application/atom+xml"]
  .map((type) => `link[rel~="alternate"][type="${type}"]`)
  .join(", ");

export type FoundFeed = {
  url: string;
  title: string | null;
  /** Newest first, never empty. */
  articles: FetchedArticle[];
};

type Page = { url: string; text: string };

/** The text at an untrusted URL, or null when it can't be had for whatever reason. */
export async function getPublicText(
  fetchFn: Fetch,
  url: string,
  lookup: HostLookup = defaultLookup,
): Promise<Page | null> {
  try {
    const fetched = await getPublicUrl(fetchFn, url, { Accept: ACCEPT }, lookup);
    if (!fetched) return null;
    const { response, finalUrl } = fetched;
    if (response.status !== 200) {
      await response.body?.cancel();
      return null;
    }
    const bytes = await readLimitedBytes(response, MAX_BYTES);
    if (!bytes) return null;
    return { url: finalUrl, text: decodeText(bytes, response.headers.get("Content-Type")) };
  } catch {
    return null;
  }
}

/** `page` read as a feed, or null when it isn't one, is empty or looks abandoned. */
function asFeed(page: Page): FoundFeed | null {
  try {
    const { title, articles } = parseTitledFeed(page.text);
    const time = (article: FetchedArticle) => article.publishedAt?.getTime() ?? 0;
    const newestFirst = [...articles].sort((a, b) => time(b) - time(a));
    const [newest] = newestFirst;
    if (!newest) return null;
    if (newest.publishedAt && Date.now() - time(newest) > MAX_AGE_MS) return null;
    return {
      url: page.url,
      title,
      articles: newestFirst,
    };
  } catch {
    return null;
  }
}

/** The feed at exactly this URL, or null when there is none worth following. */
export async function feedAt(
  fetchFn: Fetch,
  url: string,
  lookup?: HostLookup,
): Promise<FoundFeed | null> {
  const page = await getPublicText(fetchFn, url, lookup);
  return page && asFeed(page);
}

/** The feeds a web page advertises, except those of its comments. */
function advertisedFeeds(page: Page): string[] {
  try {
    const { document } = parseHTML(page.text);
    return [...document.querySelectorAll(FEED_LINKS)].flatMap((link) => {
      const href = link.getAttribute("href");
      if (!href || /comments/i.test(`${href} ${link.getAttribute("title") ?? ""}`)) return [];
      return URL.canParse(href, page.url) ? (httpUrl(new URL(href, page.url).href) ?? []) : [];
    });
  } catch {
    // Not parseable as HTML: it advertises nothing.
    return [];
  }
}

/**
 * Finds the feed to follow for a URL on an unknown site: the URL itself when
 * it is a feed, else one its page advertises, else one its front page does.
 * Returns null when there is none, or none with an article in the last year.
 */
export async function findFeed(
  fetchFn: Fetch,
  startUrl: string,
  lookup?: HostLookup,
): Promise<FoundFeed | null> {
  const tried = new Set<string>();
  for (const url of new Set([startUrl, new URL("/", startUrl).href])) {
    const page = await getPublicText(fetchFn, url, lookup);
    if (!page) continue;
    const feed = asFeed(page);
    if (feed) return feed;
    for (const advertised of advertisedFeeds(page).slice(0, FEEDS_PER_PAGE)) {
      if (tried.has(advertised)) continue;
      tried.add(advertised);
      const found = await feedAt(fetchFn, advertised, lookup);
      if (found) return found;
    }
  }
  return null;
}
