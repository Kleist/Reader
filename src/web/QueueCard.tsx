import type { ArticleCard } from "../shared/reader.ts";
import { ArticleView } from "./ArticleView.tsx";
import type { SwipeGesture } from "./gestures.ts";

type Props = {
  article: ArticleCard;
  onRate: (gesture: SwipeGesture) => void;
};

/** The article at the head of the queue, with the actions that rate it. */
export function QueueCard({ article, onRate }: Props) {
  return (
    <>
      <main className="relative flex-1 overflow-hidden">
        <article
          aria-label={article.title}
          className="absolute inset-0 overflow-y-auto overscroll-contain bg-gray-900"
        >
          <ArticleView article={article} />
        </article>
      </main>
      <footer className="flex justify-center gap-4 border-t border-gray-800 px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <button
          type="button"
          onClick={() => onRate("swipeLeft")}
          className="flex-1 rounded-full border border-gray-700 px-5 py-2 font-medium text-gray-200 hover:bg-gray-800 md:flex-none"
        >
          Don't like
        </button>
        <button
          type="button"
          onClick={() => onRate("swipeRight")}
          className="flex-1 rounded-full bg-sky-600 px-5 py-2 font-medium text-white hover:bg-sky-500 md:flex-none"
        >
          Like
        </button>
      </footer>
    </>
  );
}
