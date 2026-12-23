const IMAGE_PATH = /\.(?:apng|avif|bmp|gif|jpe?g|png|svg|webp)$/i;

/**
 * The URL if it is a web link, else null. Feeds can carry any scheme
 * (`javascript:`, `data:`, `file:`), and only http(s) belongs in an href.
 */
export function webUrl(url: string | null): string | null {
  if (!url || !URL.canParse(url)) return null;
  const { protocol } = new URL(url);
  return protocol === "http:" || protocol === "https:" ? url : null;
}

/** True when `url` is an http(s) link whose path ends in a web-renderable image extension. */
export function isImageUrl(url: string | null): boolean {
  const safe = webUrl(url);
  return safe !== null && IMAGE_PATH.test(new URL(safe).pathname);
}

/** The site a web link points to, without `www.`, or null when `url` is not a web link. */
export function siteName(url: string | null): string | null {
  const safe = webUrl(url);
  return safe === null ? null : new URL(safe).hostname.replace(/^www\./, "");
}
