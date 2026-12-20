/**
 * The URL if it is a web link, else null. Feeds can carry any scheme
 * (`javascript:`, `data:`, `file:`), and only http(s) belongs in an href.
 */
export function webUrl(url: string | null): string | null {
  if (!url || !URL.canParse(url)) return null;
  const { protocol } = new URL(url);
  return protocol === "http:" || protocol === "https:" ? url : null;
}
