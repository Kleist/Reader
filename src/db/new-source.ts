import { z } from "zod";

const newSource = z.union([
  z
    .tuple([z.literal("feed"), z.string().min(1), z.url({ protocol: /^https?$/ })])
    .transform(([kind, title, url]) => ({ kind, title, url })),
  z
    .tuple([z.literal("hackernews"), z.string().min(1)])
    .transform(([kind, title]) => ({ kind, title, url: null })),
]);

export const newSourceUsage =
  "usage: add-source feed <title> <url>\n       add-source hackernews <title>";

/** Reads the command-line arguments of `pnpm source:add`, or null if they are invalid. */
export function parseNewSource(args: readonly string[]): z.infer<typeof newSource> | null {
  const parsed = newSource.safeParse(args);
  return parsed.success ? parsed.data : null;
}
