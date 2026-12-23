import { feedbackFor } from "../shared/feedback.ts";
import type { StoryArticle } from "../shared/reader.ts";

/**
 * What the owner did with a story before, by its rated articles; null if none is rated.
 * Saved goes before read: saving one article of a card marks the rest of it read.
 */
export function seenBefore(
  story: readonly Pick<StoryArticle, "rating">[],
): "read" | "saved" | "skipped" | null {
  const rated = story.flatMap(({ rating }) => (rating ? [feedbackFor(rating)] : []));
  if (rated.some(({ readLater }) => readLater)) return "saved";
  if (rated.some(({ label }) => label === 1)) return "read";
  return rated.length > 0 ? "skipped" : null;
}

/** What a list says about an article that shares its card with others; null if it does not. */
export function storyNote(story: readonly StoryArticle[] | undefined): string | null {
  if (!story?.length) return null;
  const seen = seenBefore(story);
  const unrated = story.filter(({ rating }) => rating === null).length;
  const more = unrated > 0 ? `${unrated} more ${unrated === 1 ? "article" : "articles"}` : null;
  return [seen && `More on a story you ${seen}`, more && `${more} on this story`]
    .filter(Boolean)
    .join(" · ");
}
