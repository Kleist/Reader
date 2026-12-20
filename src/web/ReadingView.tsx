import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { type Feedback, feedbackFor, type Gesture } from "../shared/feedback.ts";
import type { ArticleCard, ReaderClient } from "../shared/reader.ts";
import { ArticleView } from "./ArticleView.tsx";

type Props = {
  client: ReaderClient;
  /** Account controls, shown in the header. */
  account: ReactNode;
};

function describe(feedback: Feedback): string {
  if (feedback.label === -1) return "Disliked";
  return feedback.readLater ? "Liked and saved for later" : "Read and liked";
}

/** The triage view: one article at a time, every gesture sent as feedback. */
export function ReadingView({ client, account }: Props) {
  const [queue, setQueue] = useState<ArticleCard[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const rated = useRef(new Set<number>());

  useEffect(() => {
    let live = true;
    client.fetchQueue().then(
      (articles) => live && setQueue(articles),
      (cause: unknown) => {
        console.error(cause);
        if (live) setError("Could not load articles.");
      },
    );
    return () => {
      live = false;
    };
  }, [client]);

  const rate = useCallback(
    (article: ArticleCard, gesture: Gesture) => {
      // Each article is rated once, even if a swipe and a scroll race.
      if (rated.current.has(article.id)) return;
      rated.current.add(article.id);
      setQueue((q) => q?.filter((a) => a.id !== article.id) ?? null);
      setAnnouncement(`${describe(feedbackFor(gesture))}: ${article.title}`);
      client.sendFeedback({ articleId: article.id, gesture }).catch((cause: unknown) => {
        console.error(cause);
        setError("Could not save your last rating.");
      });
    },
    [client],
  );

  const current = queue?.[0];

  return (
    <div className="flex h-dvh flex-col overflow-hidden">
      <header className="flex items-center justify-between border-b border-gray-800 px-4 py-2">
        <h1 className="text-lg font-semibold">Reader</h1>
        <div className="flex items-center gap-4">
          {queue && <span className="text-sm text-gray-400">{queue.length} left</span>}
          {account}
        </div>
      </header>
      <p role="status" className="sr-only">
        {announcement}
      </p>
      {error && (
        <p role="alert" className="bg-red-950 px-4 py-2 text-sm text-red-200">
          {error}
        </p>
      )}
      <main className="relative flex-1 overflow-hidden">
        {queue === null ? (
          !error && <p className="p-6 text-center text-gray-400">Loading…</p>
        ) : current ? (
          <article
            key={current.id}
            aria-label={current.title}
            className="absolute inset-0 overflow-y-auto overscroll-contain bg-gray-900"
          >
            <ArticleView article={current} />
          </article>
        ) : (
          <div className="flex h-full flex-col items-center justify-center p-6 text-center">
            <h2 className="text-xl font-semibold">All caught up</h2>
            <p className="mt-2 text-gray-400">No more articles in the queue.</p>
          </div>
        )}
      </main>
      {current && (
        <footer className="flex justify-center gap-4 border-t border-gray-800 px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <button
            type="button"
            onClick={() => rate(current, "swipeLeft")}
            className="flex-1 rounded-full border border-gray-700 px-5 py-2 font-medium text-gray-200 hover:bg-gray-800 md:flex-none"
          >
            Don't like
          </button>
          <button
            type="button"
            onClick={() => rate(current, "swipeRight")}
            className="flex-1 rounded-full bg-sky-600 px-5 py-2 font-medium text-white hover:bg-sky-500 md:flex-none"
          >
            Like
          </button>
        </footer>
      )}
    </div>
  );
}
