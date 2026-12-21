import { type ReactNode, type RefObject, useCallback, useEffect, useRef, useState } from "react";
import type { Gesture } from "../shared/feedback.ts";
import {
  type ArticleCard,
  type ArticleHeadline,
  type ReaderClient,
  SignedOutError,
} from "../shared/reader.ts";
import { ArticleRow, type RowSwipeLabels } from "./ArticleRow.tsx";
import { VersionLink } from "./PreviewBanner.tsx";
import { type CardLabels, type Flying, QueueCard } from "./QueueCard.tsx";
import { isForOtherUse } from "./shortcuts.ts";

type Props = {
  client: ReaderClient;
  /** Account controls, shown in the header. */
  account: ReactNode;
  /** Optional banner rendered above the header, such as the PR preview indicator. */
  banner?: ReactNode;
  /** Burger menu button, shown in the header. */
  menuButton?: ReactNode;
  /** Whether keyboard shortcuts are active (false while a dialog covers this view). */
  active?: boolean;
  /** Incrementing this returns from an opened article card back to the reading list. */
  resetSignal?: number;
  /** Pending feedback/undo writes to settle before fetching the reading list. */
  outbox?: RefObject<Promise<void>>;
};

type Problem = { message: string; signIn?: boolean };

type ListState = {
  articles: ArticleHeadline[] | null;
  selectedId: number | null;
};

const READING_LIST_ROW_LABELS: RowSwipeLabels = { right: "Read", left: "Not interesting" };
const READING_LIST_LABELS: CardLabels = {
  rightStamp: "Read",
  leftStamp: "Not interesting",
  rightButton: "Mark as read",
  leftButton: "Not interesting",
  showShortcutHint: false,
};

function problemFrom(cause: unknown, fallback: string): Problem {
  console.error(cause);
  return cause instanceof SignedOutError
    ? { message: "You have been signed out.", signIn: true }
    : { message: fallback };
}

function actionForGesture(gesture: Gesture): { gesture: Gesture; label: string } {
  switch (gesture) {
    case "swipeLeft":
      return { gesture: "swipeLeft", label: "Marked as not interesting" };
    case "swipeRight":
    case "scrolledToEnd":
      return { gesture: "scrolledToEnd", label: "Marked as read" };
    case "love":
      return { gesture: "love", label: "Loved" };
  }
}

/** Headlines of all articles marked for read later, most likely interesting first. */
export function ReadingListView({
  client,
  account,
  banner,
  menuButton,
  active = true,
  resetSignal,
  outbox,
}: Props) {
  const [listState, setListState] = useState<ListState>({ articles: null, selectedId: null });
  const [cards, setCards] = useState<ReadonlyMap<number, ArticleCard>>(() => new Map());
  const [problem, setProblem] = useState<Problem | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const mounted = useRef(true);
  const inflight = useRef<Map<number, Promise<ArticleCard>>>(new Map());
  const flying = useRef<Flying | null>(null);
  const listStateRef = useRef<ListState>(listState);
  listStateRef.current = listState;
  const pendingRates = useRef(new Set<number>());
  const rowButtons = useRef(new Map<number, HTMLButtonElement>());
  const backButtonRef = useRef<HTMLButtonElement>(null);
  const lastOpenedId = useRef<number | null>(null);
  const prevShowCard = useRef(false);

  const { articles, selectedId } = listState;

  useEffect(() => {
    mounted.current = true;
    const ready = outbox?.current ?? Promise.resolve();
    ready
      .then(() => client.fetchReadingList())
      .then(
        (rows) => {
          if (mounted.current) {
            setListState((current) => ({ ...current, articles: rows }));
          }
        },
        (cause: unknown) => {
          if (mounted.current) setProblem(problemFrom(cause, "Could not load your reading list."));
        },
      );
    return () => {
      mounted.current = false;
    };
  }, [client, outbox]);

  const loadArticle = useCallback(
    (id: number): Promise<ArticleCard> => {
      const existing = inflight.current.get(id);
      if (existing) return existing;
      const promise = client.fetchArticle(id).then(
        (card) => {
          inflight.current.delete(id);
          if (mounted.current) {
            setCards((current) => {
              if (current.has(id)) return current;
              const next = new Map(current);
              next.set(id, card);
              return next;
            });
          }
          return card;
        },
        (cause: unknown) => {
          inflight.current.delete(id);
          throw cause;
        },
      );
      inflight.current.set(id, promise);
      return promise;
    },
    [client],
  );

  const selectedIndex =
    selectedId !== null && articles ? articles.findIndex((a) => a.id === selectedId) : -1;
  const selectedHeadline = selectedIndex >= 0 ? (articles?.[selectedIndex] ?? null) : null;
  const nextHeadline = selectedIndex >= 0 ? (articles?.[selectedIndex + 1] ?? null) : null;
  const showCard = selectedId !== null && selectedHeadline !== null;
  const selectedCard = selectedId !== null ? cards.get(selectedId) : undefined;
  const nextCard = nextHeadline ? cards.get(nextHeadline.id) : undefined;
  const nextId = nextHeadline?.id ?? null;

  useEffect(() => {
    if (showCard && !prevShowCard.current) {
      backButtonRef.current?.focus();
    } else if (!showCard && prevShowCard.current && lastOpenedId.current !== null) {
      rowButtons.current.get(lastOpenedId.current)?.focus();
    }
    prevShowCard.current = showCard;
  }, [showCard]);

  useEffect(() => {
    if (selectedId === null || cards.has(selectedId)) return;
    let cancelled = false;
    loadArticle(selectedId).catch((cause: unknown) => {
      if (cancelled || !mounted.current) return;
      setProblem(problemFrom(cause, "Could not load that article."));
      setListState((current) =>
        current.selectedId === selectedId ? { ...current, selectedId: null } : current,
      );
    });
    return () => {
      cancelled = true;
    };
  }, [selectedId, cards, loadArticle]);

  useEffect(() => {
    if (nextId === null || cards.has(nextId)) return;
    loadArticle(nextId).catch(() => {});
  }, [nextId, cards, loadArticle]);

  useEffect(() => {
    if (resetSignal === undefined) return;
    setProblem(null);
    setListState((current) =>
      current.selectedId === null ? current : { ...current, selectedId: null },
    );
  }, [resetSignal]);

  const openCard = useCallback((article: ArticleHeadline) => {
    lastOpenedId.current = article.id;
    setProblem(null);
    setListState((current) => ({ ...current, selectedId: article.id }));
  }, []);

  const closeCard = useCallback(() => {
    setProblem(null);
    setListState((current) => ({ ...current, selectedId: null }));
  }, []);

  useEffect(() => {
    if (!active || !showCard) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== "Escape" || e.defaultPrevented || isForOtherUse(e.target)) return;
      e.preventDefault();
      closeCard();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, showCard, closeCard]);

  const handleRate = useCallback(
    (article: ArticleHeadline, gesture: Gesture) => {
      const currentState = listStateRef.current;
      if (!currentState.articles || pendingRates.current.has(article.id)) return;
      const index = currentState.articles.findIndex((a) => a.id === article.id);
      if (index === -1) return;

      const { gesture: mappedGesture, label } = actionForGesture(gesture);
      pendingRates.current.add(article.id);
      const remaining = currentState.articles.filter((a) => a.id !== article.id);
      const nextSelected =
        currentState.selectedId === article.id
          ? (remaining[index]?.id ?? null)
          : currentState.selectedId;
      listStateRef.current = { articles: remaining, selectedId: nextSelected };
      setListState((current) => {
        if (!current.articles) return current;
        const currentIndex = current.articles.findIndex((a) => a.id === article.id);
        if (currentIndex === -1) return current;
        const nextArticles = current.articles.filter((a) => a.id !== article.id);
        const updatedSelected =
          current.selectedId === article.id
            ? (nextArticles[currentIndex]?.id ?? null)
            : current.selectedId;
        return { articles: nextArticles, selectedId: updatedSelected };
      });
      setProblem(null);
      setAnnouncement(`${label}: ${article.title}`);

      const previous = outbox?.current ?? Promise.resolve();
      const next = previous
        .then(() => client.sendFeedback({ articleId: article.id, gesture: mappedGesture }))
        .catch((cause: unknown) => {
          if (!mounted.current) return;
          setProblem(problemFrom(cause, "Could not update that article."));
          setAnnouncement("");
          setListState((current) => {
            if (!current.articles || current.articles.some((a) => a.id === article.id)) {
              return current;
            }
            const restored = [...current.articles];
            const at = index >= 0 && index <= restored.length ? index : 0;
            restored.splice(at, 0, article);
            return { ...current, articles: restored };
          });
        })
        .finally(() => {
          pendingRates.current.delete(article.id);
        });
      if (outbox) outbox.current = next;
    },
    [client, outbox],
  );

  return (
    <div className="flex h-dvh flex-col overflow-hidden">
      {banner}
      <header className="flex items-center justify-between border-b border-gray-800 px-4 py-2">
        <div className="flex items-center gap-2">
          {menuButton}
          {showCard ? (
            <>
              <h1 className="sr-only">Reader</h1>
              <button
                ref={backButtonRef}
                type="button"
                onClick={closeCard}
                className="rounded-md px-2 py-1 text-sm font-medium text-gray-200 hover:bg-gray-800 hover:text-white"
              >
                <span aria-hidden="true">←</span> Reading list
              </button>
            </>
          ) : (
            <div className="flex items-baseline gap-2">
              <h1 className="text-lg font-semibold">Reader</h1>
              <VersionLink />
            </div>
          )}
        </div>
        <div className="flex items-center gap-4">
          {articles && <span className="text-sm text-gray-400">{articles.length} saved</span>}
          {account}
        </div>
      </header>
      {problem && (
        <p role="alert" className="bg-red-950 px-4 py-2 text-sm text-red-200">
          {problem.message}{" "}
          {problem.signIn && (
            // A plain link, not fetch: the OAuth flow is a sequence of top-level redirects.
            <a href="/api/auth/login" className="font-medium underline">
              Sign in again
            </a>
          )}
        </p>
      )}
      <p role="status" aria-live="polite" className="sr-only">
        {announcement}
      </p>
      {showCard ? (
        selectedCard ? (
          <QueueCard
            key={selectedCard.id}
            article={selectedCard}
            next={nextCard}
            onRate={(gesture) => handleRate(selectedHeadline, gesture)}
            flying={flying}
            active={active}
            labels={READING_LIST_LABELS}
          />
        ) : (
          <main className="flex-1 overflow-hidden">
            <p className="p-6 text-center text-gray-400">Loading…</p>
          </main>
        )
      ) : (
        <main className="flex-1 overflow-y-auto overscroll-contain">
          <div className="mx-auto max-w-2xl px-4 py-6">
            <h2 className="text-xl font-semibold text-gray-50">Reading list</h2>
            {articles && articles.length > 0 && (
              <p className="mt-1 text-xs text-gray-400">
                Swipe right to mark as read, or left for not interesting.
              </p>
            )}
            {articles === null ? (
              !problem && <p className="mt-6 text-gray-400">Loading…</p>
            ) : articles.length === 0 ? (
              <div className="mt-10 text-center">
                <p className="text-lg font-medium text-gray-200">Nothing saved yet</p>
                <p className="mt-2 text-sm text-gray-400">
                  Swipe right on an article to save it for later.
                </p>
              </div>
            ) : (
              <ul className="mt-4 divide-y divide-gray-800 border-t border-gray-800">
                {articles.map((article) => (
                  <ArticleRow
                    key={article.id}
                    swipeLabels={READING_LIST_ROW_LABELS}
                    article={article}
                    onOpen={openCard}
                    onSwipe={handleRate}
                    buttonRef={(el) => {
                      if (el) rowButtons.current.set(article.id, el);
                      else rowButtons.current.delete(article.id);
                    }}
                  />
                ))}
              </ul>
            )}
          </div>
        </main>
      )}
    </div>
  );
}
