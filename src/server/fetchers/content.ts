import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import { type Fetch, USER_AGENT } from "./http.ts";
import { httpUrl } from "./url.ts";

const ACCEPT = "text/html, application/xhtml+xml;q=0.9";
const HTML_TYPES = new Set(["text/html", "application/xhtml+xml"]);
const MAX_HTML_BYTES = 5 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const TIMEOUT_MS = 30_000;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function isPrivateIpv4(host: string): boolean {
  const parts = host.split(".");
  if (parts.length !== 4 || !parts.every((p) => /^\d{1,3}$/.test(p))) return false;
  const nums = parts.map(Number);
  if (nums.some((n) => n > 255)) return false;
  const [a = 0, b = 0] = nums;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a >= 224
  );
}

function isPrivateIpv6(host: string): boolean {
  const normalized = host.toLowerCase();
  if (normalized === "::" || normalized === "::1") return true;
  if (normalized.startsWith("::ffff:")) {
    return isPrivateIpv4(normalized.slice("::ffff:".length));
  }
  const first = Number.parseInt(normalized.split(":", 1)[0] || "0", 16);
  if (!Number.isNaN(first)) {
    // fc00::/7 (ULA), fe80::/10 (link-local), ff00::/8 (multicast).
    if ((first & 0xfe00) === 0xfc00) return true;
    if ((first & 0xffc0) === 0xfe80) return true;
    if ((first & 0xff00) === 0xff00) return true;
  }
  return false;
}

/** Rejects loopback, private, link-local, and internal hostnames before fetching untrusted URLs. */
function isAllowedUrl(raw: string): string | null {
  const safe = httpUrl(raw);
  if (!safe) return null;
  const hostname = new URL(safe).hostname.toLowerCase().replace(/\.$/, "");
  if (!hostname) return null;
  if (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal")
  ) {
    return null;
  }
  const unwrapped =
    hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
  if (isPrivateIpv4(unwrapped) || isPrivateIpv6(unwrapped)) return null;
  return safe;
}

async function readLimitedBytes(response: Response, maxBytes: number): Promise<Uint8Array | null> {
  const declared = response.headers.get("Content-Length");
  if (declared !== null) {
    const length = Number(declared);
    if (Number.isFinite(length) && length > maxBytes) {
      await response.body?.cancel();
      return null;
    }
  }
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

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

/**
 * Extracts the main readable article HTML from a full web page using Readability.
 * Returns null when no article content can be extracted or parsing fails.
 */
export function extractArticleContent(html: string, url: string): string | null {
  try {
    const { document } = parseHTML(html);
    const existingBase = document.querySelector("base[href]");
    const existingHref = existingBase?.getAttribute("href") ?? undefined;
    if (!existingBase || !httpUrl(existingHref)) {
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

async function getWithRedirects(
  fetchFn: Fetch,
  startUrl: string,
): Promise<{ response: Response; finalUrl: string } | null> {
  let currentUrl = startUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const allowed = isAllowedUrl(currentUrl);
    if (!allowed) return null;
    const response = await fetchFn(allowed, {
      headers: { Accept: ACCEPT, "User-Agent": USER_AGENT },
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!REDIRECT_STATUSES.has(response.status)) {
      return { response, finalUrl: allowed };
    }
    const location = response.headers.get("Location");
    await response.body?.cancel();
    if (!location || hop === MAX_REDIRECTS) return null;
    currentUrl = new URL(location, allowed).href;
  }
  return null;
}

/**
 * Fetches an HTML page and extracts its main article content. Returns null on non-HTML
 * responses, missing Content-Type, oversized responses, blocked hosts/redirects,
 * HTTP/network errors or extraction failures.
 */
export async function fetchArticleContent(fetchFn: Fetch, url: string): Promise<string | null> {
  try {
    const fetched = await getWithRedirects(fetchFn, url);
    if (!fetched) return null;
    const { response, finalUrl } = fetched;
    if (!response.ok || response.status === 304) {
      await response.body?.cancel();
      return null;
    }
    const rawContentType = response.headers.get("Content-Type");
    const contentType = rawContentType?.split(";", 1)[0]?.trim().toLowerCase();
    if (!contentType || !HTML_TYPES.has(contentType)) {
      await response.body?.cancel();
      return null;
    }
    const bytes = await readLimitedBytes(response, MAX_HTML_BYTES);
    if (bytes === null) return null;
    const html = decodeHtml(bytes, rawContentType);
    return extractArticleContent(html, httpUrl(response.url) ?? finalUrl);
  } catch {
    return null;
  }
}
