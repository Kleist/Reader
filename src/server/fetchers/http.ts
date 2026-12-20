export type Fetch = typeof fetch;

/** Sent with every request: lore.kernel.org refuses requests without a User-Agent. */
export const USER_AGENT = "Reader/0.1 (+https://github.com/Kleist/Reader)";

/** A source that hangs must not hold up the run, nor the runs after it. */
const TIMEOUT_MS = 30_000;

/** GETs `url` and returns the response, or throws if it is neither a 2xx nor a 304. */
export async function httpGet(
  fetchFn: Fetch,
  url: string,
  headers: Record<string, string> = {},
): Promise<Response> {
  const response = await fetchFn(url, {
    headers: { ...headers, "User-Agent": USER_AGENT },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  // No URL in the message: a feed URL can hold a private token or search query, and the
  // caller logs failures by source id.
  if (!response.ok && response.status !== 304) throw new Error(`HTTP ${response.status}`);
  return response;
}
