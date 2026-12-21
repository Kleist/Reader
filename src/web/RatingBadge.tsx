import type { Gesture } from "../shared/feedback.ts";

const ratingText: Record<Gesture, string> = {
  swipeRight: "Liked",
  swipeLeft: "Disliked",
  scrolledToEnd: "Read and liked",
  love: "Loved",
};

const ratingStyle: Record<Gesture, string> = {
  swipeRight: "border-emerald-800 text-emerald-300",
  swipeLeft: "border-rose-900 text-rose-300",
  scrolledToEnd: "border-emerald-800 text-emerald-300",
  love: "border-pink-700 bg-pink-950 text-pink-300",
};

/**
 * The owner's rating of an article and the model's predicted chance of a like.
 * Without a score (no trained model yet, or the article has no embedding) it
 * says so, rather than leaving the reader to wonder where the score went.
 */
export function RatingBadge({ rating, score }: { rating: Gesture | null; score: number | null }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5 align-middle">
      {rating && (
        <span
          data-testid="rating"
          className={`rounded-full border px-2 py-px text-xs font-medium ${ratingStyle[rating]}`}
        >
          {rating === "love" && <span aria-hidden="true">♥ </span>}
          {ratingText[rating]}
        </span>
      )}
      {score !== null ? (
        <span
          data-testid="score"
          title="How likely you are to like it, as the model predicts"
          className="rounded-full border border-gray-700 px-2 py-px text-xs text-gray-300"
        >
          {Math.round(score * 100)}% match
        </span>
      ) : (
        <span
          data-testid="score"
          title="Scores appear once the model has trained on at least 5 likes and 5 dislikes, and the article has an embedding"
          className="rounded-full border border-dashed border-gray-700 px-2 py-px text-xs text-gray-500"
        >
          No score yet
        </span>
      )}
    </span>
  );
}
