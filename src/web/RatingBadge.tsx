import type { Gesture } from "../shared/feedback.ts";
import { MATCH_BAND_STARTS } from "../shared/quality.ts";
import { Age } from "./Age.tsx";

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

/** Border and text colour of each match band, from red for an unlikely like to green for a likely one. */
const bandStyle: Record<(typeof MATCH_BAND_STARTS)[number], string> = {
  80: "border-emerald-700 bg-emerald-950 text-emerald-300",
  60: "border-lime-800 text-lime-300",
  40: "border-yellow-800 text-yellow-300",
  20: "border-orange-800 text-orange-400",
  0: "border-red-900 text-red-400",
};

/** The style of a match percentage, already rounded. */
export function matchStyle(percent: number): string {
  return bandStyle[MATCH_BAND_STARTS.find((from) => percent >= from) ?? 0];
}

/**
 * The owner's rating of an article and the model's predicted chance of a like,
 * and how old the article is (left out when the source gave no date).
 * Without a score (no trained model yet, or the article has no embedding) it
 * says so, rather than leaving the reader to wonder where the score went.
 */
export function RatingBadge({
  rating,
  score,
  publishedAt,
}: {
  rating: Gesture | null;
  score: number | null;
  publishedAt: string | null;
}) {
  // Chosen from the rounded number, so the colour always agrees with the text.
  const percent = score === null ? null : Math.round(score * 100);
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
      {percent !== null ? (
        <span
          data-testid="score"
          title="How likely you are to like it, as the model predicts"
          className={`rounded-full border px-2 py-px text-xs font-medium ${matchStyle(percent)}`}
        >
          {percent}% match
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
      {publishedAt !== null && <Age publishedAt={publishedAt} />}
    </span>
  );
}
