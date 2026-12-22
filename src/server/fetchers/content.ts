import { lookup as dnsLookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import { type Fetch, USER_AGENT } from "./http.ts";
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
const MAX_REDIRECTS = 5;
const TIMEOUT_MS = 15_000;
const CONCURRENCY = 4;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export type ResolvedAddress = { address: string; family: number };
export type HostLookup = (hostname: string) => Promise<ResolvedAddress[]>;

const defaultLookup: HostLookup = (hostname) => dnsLookup(hostname, { all: true, verbatim: true });

const BLOCKED_IPV4 = new BlockList();
BLOCKED_IPV4.addSubnet("0.0.0.0", 8, "ipv4");
BLOCKED_IPV4.addSubnet("10.0.0.0", 8, "ipv4");
BLOCKED_IPV4.addSubnet("100.64.0.0", 10, "ipv4");
BLOCKED_IPV4.addSubnet("127.0.0.0", 8, "ipv4");
BLOCKED_IPV4.addSubnet("169.254.0.0", 16, "ipv4");
BLOCKED_IPV4.addSubnet("172.16.0.0", 12, "ipv4");
BLOCKED_IPV4.addSubnet("192.0.0.0", 24, "ipv4");
BLOCKED_IPV4.addSubnet("192.0.2.0", 24, "ipv4");
BLOCKED_IPV4.addSubnet("192.168.0.0", 16, "ipv4");
BLOCKED_IPV4.addSubnet("198.18.0.0", 15, "ipv4");
BLOCKED_IPV4.addSubnet("198.51.100.0", 24, "ipv4");
BLOCKED_IPV4.addSubnet("203.0.113.0", 24, "ipv4");
BLOCKED_IPV4.addSubnet("224.0.0.0", 4, "ipv4");
BLOCKED_IPV4.addSubnet("240.0.0.0", 4, "ipv4");

const BLOCKED_IPV6 = new BlockList();
BLOCKED_IPV6.addAddress("::", "ipv6");
BLOCKED_IPV6.addAddress("::1", "ipv6");
BLOCKED_IPV6.addSubnet("64:ff9b:1::", 48, "ipv6");
BLOCKED_IPV6.addSubnet("2001::", 32, "ipv6");
BLOCKED_IPV6.addSubnet("fc00::", 7, "ipv6");
BLOCKED_IPV6.addSubnet("fe80::", 10, "ipv6");
BLOCKED_IPV6.addSubnet("ff00::", 8, "ipv6");

function expandIpv6(address: string): number[] | null {
  let normalized = address.toLowerCase();
  const zoneIndex = normalized.indexOf("%");
  if (zoneIndex !== -1) normalized = normalized.slice(0, zoneIndex);

  const lastColon = normalized.lastIndexOf(":");
  if (normalized.includes(".") && lastColon !== -1) {
    const ipv4 = normalized.slice(lastColon + 1);
    const octets = ipv4.split(".").map(Number);
    if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return null;
    }
    const [a = 0, b = 0, c = 0, d = 0] = octets;
    const high = ((a << 8) | b).toString(16);
    const low = ((c << 8) | d).toString(16);
    normalized = `${normalized.slice(0, lastColon + 1)}${high}:${low}`;
  }

  const parts = normalized.split("::");
  if (parts.length > 2) return null;
  const left = parts[0] ? parts[0].split(":") : [];
  const right = parts.length === 2 && parts[1] ? parts[1].split(":") : [];
  const missing = 8 - left.length - right.length;
  if (parts.length === 1 ? missing !== 0 : missing < 0) return null;

  const full = [...left, ...Array<string>(missing).fill("0"), ...right];
  if (full.length !== 8) return null;
  const words = full.map((h) => Number.parseInt(h, 16));
  if (words.some((w) => !Number.isInteger(w) || w < 0 || w > 0xffff)) return null;
  return words;
}

function hextetsToIpv4(high: number, low: number): string {
  return `${(high >> 8) & 0xff}.${high & 0xff}.${(low >> 8) & 0xff}.${low & 0xff}`;
}

function isBlockedIpv4(address: string): boolean {
  return BLOCKED_IPV4.check(address, "ipv4");
}

function isBlockedIpv6(address: string): boolean {
  const words = expandIpv6(address);
  if (!words) return true;
  if (BLOCKED_IPV6.check(address, "ipv6")) return true;

  const [w0 = 0, w1 = 0, w2 = 0, w3 = 0, w4 = 0, w5 = 0, w6 = 0, w7 = 0] = words;
  // IPv4-mapped (::ffff:0:0/96) and deprecated IPv4-compatible (::/96).
  if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && (w5 === 0xffff || w5 === 0)) {
    return isBlockedIpv4(hextetsToIpv4(w6, w7));
  }
  // NAT64 well-known prefix (64:ff9b::/96).
  if (w0 === 0x0064 && w1 === 0xff9b && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0) {
    return isBlockedIpv4(hextetsToIpv4(w6, w7));
  }
  // 6to4 (2002::/16).
  if (w0 === 0x2002) {
    return isBlockedIpv4(hextetsToIpv4(w1, w2));
  }
  return false;
}

/** True when `address` is a loopback, private, link-local, multicast or reserved IP. */
export function isBlockedIp(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return isBlockedIpv4(address);
  if (family === 6) return isBlockedIpv6(address);
  return true;
}

/** Rejects loopback, private, link-local, and internal hosts before fetching untrusted URLs. */
async function isAllowedUrl(raw: string, lookup: HostLookup): Promise<string | null> {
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
  if (isIP(unwrapped) !== 0) {
    return isBlockedIp(unwrapped) ? null : safe;
  }
  let addresses: ResolvedAddress[];
  try {
    addresses = await lookup(hostname);
  } catch {
    return null;
  }
  if (addresses.length === 0 || addresses.some((entry) => isBlockedIp(entry.address))) {
    return null;
  }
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

async function getWithRedirects(
  fetchFn: Fetch,
  startUrl: string,
  lookup: HostLookup,
): Promise<{ response: Response; finalUrl: string } | null> {
  let currentUrl = startUrl;
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const allowed = await isAllowedUrl(currentUrl, lookup);
    if (!allowed) return null;
    const response = await fetchFn(allowed, {
      headers: { Accept: ACCEPT, "User-Agent": USER_AGENT },
      redirect: "manual",
      signal,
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
    const fetched = await getWithRedirects(fetchFn, url, lookup);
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
