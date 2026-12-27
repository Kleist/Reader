import { z } from "zod";

/** Where each band of match percentages starts, best first; each ends where the one before starts. */
export const MATCH_BAND_STARTS = [80, 60, 40, 20, 0] as const;

/**
 * How well the match scores order the owner's likes above their dislikes. Null in place of
 * this when there are too few of either to tell.
 */
export const orderingSchema = z.object({
  /**
   * How often a liked card scored higher than a disliked one, over every such pair (the
   * area under the ROC curve). 0.5 is no better than chance and 1 is perfect. It ignores how
   * many cards are liked, so a lopsided week can't flatter it.
   */
  rate: z.number().min(0).max(1),
  /** Half the width of the 95% confidence interval of `rate`. */
  margin: z.number().min(0),
});
export type Ordering = z.infer<typeof orderingSchema>;

/** Body of GET /api/quality. */
export const qualitySchema = z.object({
  /** Rated cards that the model in use before their rating can score. */
  total: z.number().int().nonnegative(),
  liked: z.number().int().nonnegative(),
  ordering: orderingSchema.nullable(),
  /** What became of the cards in each band of match percentages, best band first. */
  bands: z.array(
    z.object({
      from: z.number().int().min(0).max(100),
      total: z.number().int().nonnegative(),
      liked: z.number().int().nonnegative(),
    }),
  ),
  /** The same measure over equal runs of cards, newest first, to show whether it improves. */
  periods: z.array(
    z.object({
      from: z.iso.datetime({ offset: true }),
      to: z.iso.datetime({ offset: true }),
      total: z.number().int().positive(),
      ordering: orderingSchema.nullable(),
    }),
  ),
});
export type Quality = z.infer<typeof qualitySchema>;
