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
