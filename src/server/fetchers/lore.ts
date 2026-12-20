import { z } from "zod";

const LORE = "https://lore.kernel.org";

/** An inbox name on lore.kernel.org, such as `linux-media`, `rust-for-linux` or `all`. */
export const loreList = z.string().regex(/^[a-z0-9][a-z0-9._-]*$/, "not a lore.kernel.org list");

/** A public-inbox search query, such as `s:widget OR dfn:drivers/media/widget`. */
export const loreQuery = z.string().trim().min(1);

/**
 * The Atom feed of a lore.kernel.org search: the newest messages on `list` that match
 * `query`, newest first. Targeted searches keep busy lists such as LKML (over 1,000
 * messages a day) down to what the owner cares about. The result is an ordinary feed,
 * fetched like any other.
 */
export function loreSearchFeedUrl(list: string, query: string): string {
  const params = new URLSearchParams({ q: loreQuery.parse(query), x: "A" });
  return `${LORE}/${loreList.parse(list)}/?${params}`;
}
