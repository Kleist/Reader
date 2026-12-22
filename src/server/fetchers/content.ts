import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import type { Fetch } from "./http.ts";
import { defaultLookup, getPublicUrl, type HostLookup, readLimitedBytes } from "./publicUrl.ts";
import { httpUrl } from "./url.ts";

const ACCEPT = "text/html, application/xhtml+xml;q=0.9, image/*;q=0.8";
const HTML_TYPES = new Set(["text/html", "application/xhtml+xml"]);
const IMAGE_TYPES = new Set([
  "image/apng",
  "image/avif",
  "image/bmp",
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/svg+xml",
  "image/webp",
]);
const MAX_HTML_BYTES = 5 * 1024 * 1024;
const CONCURRENCY = 4;

function decodeHtml(bytes: Uint8Array, contentType: string | null): string {
  const sniff = new TextDecoder("latin1").decode(bytes.subarray(0, 1024));
  const charset =
    contentType?.match(/charset=["']?([\w.:-]+)/i)?.[1] ??
    sniff.match(/<meta[^>]+charset=["']?([\w.:-]+)/i)?.[1] ??
    sniff.match(/<meta[^>]+content=["'][^"']*charset=([\w.:-]+)/i)?.[1] ??
    "utf-8";
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

function resolveBaseHref(existingHref: string | null, pageUrl: string): string | null {
  if (!existingHref) return null;
  try {
    return httpUrl(new URL(existingHref, pageUrl).href);
  } catch {
    return null;
  }
}

/** The page elements `keepOwnArticle` looks at; linkedom's own types are too loose to help. */
type PageElement = {
  attributes: Iterable<{ name: string; value: string }>;
  querySelectorAll(selector: string): Iterable<PageElement>;
};

/**
 * Whether schema.org microdata gives `element` this attribute with a matching value.
 * linkedom keeps the case of attribute names and React writes `itemType`, so a selector
 * would miss it.
 */
function hasMicrodata(element: PageElement, attribute: string, value: RegExp): boolean {
  return Array.from(element.attributes).some(
    (attr) => attr.name.toLowerCase() === attribute && value.test(attr.value),
  );
}

/**
 * Some pages show the article first in a stream of others, such as DR's short news, and
 * Readability would keep them all. When the first of several `<article>`s is the only one
 * marked up as a schema.org article, body included, only it is kept.
 */
function keepOwnArticle(document: ReturnType<typeof parseHTML>["document"]): void {
  const all: PageElement[] = Array.from(document.querySelectorAll("article"));
  const marked = all.filter((article) =>
    hasMicrodata(article, "itemtype", /schema\.org\/(?:\w*Article|BlogPosting)$/),
  );
  const [own] = all;
  if (!own || all.length < 2 || marked.length !== 1 || marked[0] !== own) return;
  const parts = Array.from(own.querySelectorAll("*"));
  if (parts.some((part) => hasMicrodata(part, "itemprop", /^articleBody$/))) {
    document.body.replaceChildren(own);
  }
}

/**
 * Extracts the main readable article HTML from a full web page using Readability.
 * Returns null when no article content can be extracted or parsing fails.
 */
export function extractArticleContent(html: string, url: string): string | null {
  try {
    const { document } = parseHTML(html);
    const existingBase = document.querySelector("base[href]");
    const resolvedBase = existingBase
      ? resolveBaseHref(existingBase.getAttribute("href"), url)
      : null;
    if (existingBase && resolvedBase) {
      existingBase.setAttribute("href", resolvedBase);
    } else {
      existingBase?.remove();
      const head = document.head ?? document.createElement("head");
      const base = document.createElement("base");
      base.setAttribute("href", url);
      head.prepend(base);
      if (!document.head && document.documentElement) {
        document.documentElement.prepend(head);
      }
    }
    keepOwnArticle(document);
    const article = new Readability(document).parse();
    return article?.content?.trim() || null;
  } catch {
    return null;
  }
}

function escapeHtmlAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

/**
 * Fetches an HTML page and extracts its main article content, or returns an
 * inline `<img>` tag pointing to the resolved URL for web-renderable `image/*`
 * responses. Returns null on other non-HTML responses, missing Content-Type,
 * oversized HTML responses, blocked hosts/redirects, HTTP/network errors or
 * extraction failures.
 */
export async function fetchArticleContent(
  fetchFn: Fetch,
  url: string,
  lookup: HostLookup = defaultLookup,
): Promise<string | null> {
  try {
    const fetched = await getPublicUrl(fetchFn, url, { Accept: ACCEPT }, lookup);
    if (!fetched) return null;
    const { response, finalUrl } = fetched;
    if (
      !response.ok ||
      response.status === 204 ||
      response.status === 205 ||
      response.status === 304
    ) {
      await response.body?.cancel();
      return null;
    }
    const rawContentType = response.headers.get("Content-Type");
    const contentType = rawContentType?.split(";", 1)[0]?.trim().toLowerCase();
    const resolvedUrl = httpUrl(response.url) ?? finalUrl;
    if (contentType && IMAGE_TYPES.has(contentType)) {
      await response.body?.cancel();
      return `<img src="${escapeHtmlAttr(resolvedUrl)}" alt="">`;
    }
    if (!contentType || !HTML_TYPES.has(contentType)) {
      await response.body?.cancel();
      return null;
    }
    const bytes = await readLimitedBytes(response, MAX_HTML_BYTES);
    if (bytes === null) return null;
    const html = decodeHtml(bytes, rawContentType);
    return extractArticleContent(html, resolvedUrl);
  } catch {
    return null;
  }
}

/** Fetches the article content of several pages, a few at a time, keyed by the URL asked for. */
export async function fetchArticleContents(
  fetchFn: Fetch,
  urls: readonly string[],
  lookup?: HostLookup,
): Promise<ReadonlyMap<string, string | null>> {
  const queue = [...new Set(urls)];
  const contents = new Map<string, string | null>();
  const worker = async () => {
    for (let url = queue.shift(); url !== undefined; url = queue.shift()) {
      contents.set(url, await fetchArticleContent(fetchFn, url, lookup));
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker));
  return contents;
}

/** The text of an HTML fragment, with every run of whitespace as one space. */
export function plainText(html: string): string {
  const { document } = parseHTML(`<!doctype html><html><body>${html}</body></html>`);
  return (document.body.textContent ?? "").replace(/\s+/g, " ").trim();
}
