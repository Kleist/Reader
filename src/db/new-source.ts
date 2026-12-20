import { z } from "zod";
import { loreList, loreQuery, loreSearchFeedUrl } from "../server/fetchers/lore.ts";

const newSource = z.union([
  z
    .tuple([z.literal("feed"), z.string().min(1), z.url({ protocol: /^https?$/ })])
    .transform(([kind, title, url]) => ({ kind, title, url })),
  // A lore.kernel.org search is stored as an ordinary feed of its Atom URL.
  z
    .tuple([z.literal("lore"), z.string().min(1), loreList, loreQuery])
    .transform(([, title, list, query]) => ({
      kind: "feed" as const,
      title,
      url: loreSearchFeedUrl(list, query),
    })),
  z
    .tuple([z.literal("hackernews"), z.string().min(1)])
    .transform(([kind, title]) => ({ kind, title, url: null })),
]);

export const newSourceUsage = [
  "usage: add-source feed <title> <url>",
  "       add-source lore <title> <list> <query>",
  "       add-source hackernews <title>",
].join("\n");

/** Reads the command-line arguments of `pnpm source:add`, or null if they are invalid. */
export function parseNewSource(args: readonly string[]): z.infer<typeof newSource> | null {
  const parsed = newSource.safeParse(args);
  return parsed.success ? parsed.data : null;
}
