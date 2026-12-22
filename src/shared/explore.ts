import { z } from "zod";

/**
 * Where the site of a post in Explore was found. `random` comes from a public
 * directory of personal sites and `lemmy` from the busiest communities on Lemmy.
 * Neither knows anything of the owner's taste, so there is always a way out of
 * the bubble.
 */
export const exploreReasons = ["random", "lemmy", "liked", "hackernews"] as const;
export type ExploreReason = (typeof exploreReasons)[number];

export const foundSchema = z.object({
  reason: z.enum(exploreReasons),
  /** Title of the article that led here; null for a random pick. */
  viaTitle: z.string().nullable(),
});
/** How Explore found an article's site. */
export type Found = z.infer<typeof foundSchema>;
