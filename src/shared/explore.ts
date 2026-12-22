import { z } from "zod";

/**
 * Where a suggested site was found, in the order Explore shows them. `random`
 * comes from a public directory of personal sites and knows nothing of the
 * owner's taste, so there is always a way out of the bubble.
 */
export const suggestionReasons = ["random", "liked", "hackernews"] as const;
export type SuggestionReason = (typeof suggestionReasons)[number];

export const suggestionArticleSchema = z.object({
  title: z.string(),
  url: z.string().nullable(),
});
export type SuggestionArticle = z.infer<typeof suggestionArticleSchema>;

export const suggestionSchema = z.object({
  id: z.number().int().positive(),
  homeUrl: z.string().nullable(),
  reason: z.enum(suggestionReasons),
  /** Title of the article that led here; null for a random pick. */
  viaTitle: z.string().nullable(),
  title: z.string(),
  latest: z.array(suggestionArticleSchema),
});
export type Suggestion = z.infer<typeof suggestionSchema>;

/** Body of GET /api/explore. */
export const exploreResponseSchema = z.object({ suggestions: z.array(suggestionSchema) });
