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
  /** Optional banner rendered above the header, such as the PR preview indicator. */
  banner?: ReactNode;
  /** Burger menu button, shown in the header. */
  menuButton?: ReactNode;
  /** Whether keyboard shortcuts are active (false while a dialog covers this view). */
  active?: boolean;
  /** Show only this source's articles; undefined for all. */
  sourceId?: number | undefined;
  /** Control that chooses the source, shown next to the list's heading. */
  sourceFilter?: ReactNode;
  /** Called when a rating or undo has been sent, whether or not it was saved. */
  onRatingSent?: () => void;
  /** The article opened from the list, or null to show the list. */
  selectedId: number | null;
  /** Opens an article from the list. */
  onOpen: (articleId: number) => void;
  /** Shows another article in place of the open one, or the list when null. */
  onAdvance: (articleId: number | null) => void;
  /** Back from the open article to the list. */
  onClose: () => void;
  /** Pending feedback/undo writes to settle before fetching the reading list. */
  outbox?: RefObject<Promise<void>>;
};

type Problem = { message: string; signIn?: boolean };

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
  banner,
  menuButton,
  active = true,
  selectedId,
  onOpen,
  onAdvance,
  onClose,
  outbox,
  onRatingSent,
  sourceId,
  sourceFilter,
}: Props) {
  const [articles, setArticles] = useState<ArticleHeadline[] | null>(null);
  const [cards, setCards] = useState<ReadonlyMap<number, ArticleCard>>(() => new Map());
  const [problem, setProblem] = useState<Problem | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const mounted = useRef(true);
  const inflight = useRef<Map<number, Promise<ArticleCard>>>(new Map());
  const flying = useRef<Flying | null>(null);
  const articlesRef = useRef(articles);
  articlesRef.current = articles;
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;
  const pendingRates = useRef(new Set<number>());
  const rowButtons = useRef(new Map<number, HTMLButtonElement>());
  const backButtonRef = useRef<HTMLButtonElement>(null);
  const lastOpenedId = useRef<number | null>(null);
  const prevShowCard = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setArticles(null);
    setProblem(null);
    const ready = outbox?.current ?? Promise.resolve();
    ready
      .then(() => client.fetchReadingList({ sourceId }))
      .then(
        (rows) => {
          if (!cancelled) setArticles(rows);
        },
        (cause: unknown) => {
          if (!cancelled) setProblem(problemFrom(cause, "Could not load your reading list."));
        },
      );
    return () => {
      cancelled = true;
    };
  }, [client, outbox, sourceId]);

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

  // An entry naming an article that has left the list (reload, Forward): show the list.
  useEffect(() => {
    if (articles !== null && selectedId !== null && selectedIndex === -1) onAdvance(null);
  }, [articles, selectedId, selectedIndex, onAdvance]);

  useEffect(() => {
    if (selectedId === null || selectedIndex === -1 || cards.has(selectedId)) return;
    let cancelled = false;
    loadArticle(selectedId).catch((cause: unknown) => {
      if (cancelled || !mounted.current) return;
      setProblem(problemFrom(cause, "Could not load that article."));
      if (selectedIdRef.current === selectedId) onClose();
    });
    return () => {
      cancelled = true;
    };
  }, [selectedId, selectedIndex, cards, loadArticle, onClose]);

  useEffect(() => {
    if (nextId === null || cards.has(nextId)) return;
    loadArticle(nextId).catch(() => {});
  }, [nextId, cards, loadArticle]);

  const openCard = useCallback(
    (article: ArticleHeadline) => {
      lastOpenedId.current = article.id;
      setProblem(null);
      onOpen(article.id);
    },
    [onOpen],
  );

  const closeCard = useCallback(() => {
    setProblem(null);
    onClose();
  }, [onClose]);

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
      const current = articlesRef.current;
      if (!current || pendingRates.current.has(article.id)) return;
      const index = current.findIndex((a) => a.id === article.id);
      if (index === -1) return;

      const { gesture: mappedGesture, label } = actionForGesture(gesture);
      pendingRates.current.add(article.id);
      const remaining = current.filter((a) => a.id !== article.id);
      articlesRef.current = remaining;
      setArticles(remaining);
      if (selectedIdRef.current === article.id) {
        const nextSelected = remaining[index]?.id ?? null;
        selectedIdRef.current = nextSelected;
        onAdvance(nextSelected);
      }
      setProblem(null);
      setAnnouncement(`${label}: ${article.title}`);

      const previous = outbox?.current ?? Promise.resolve();
      const next = previous
        .then(() => client.sendFeedback({ articleId: article.id, gesture: mappedGesture }))
        .catch((cause: unknown) => {
          if (!mounted.current) return;
          setProblem(problemFrom(cause, "Could not update that article."));
          setAnnouncement("");
          setArticles((list) => {
            if (!list || list.some((a) => a.id === article.id)) return list;
            const restored = [...list];
            const at = index >= 0 && index <= restored.length ? index : 0;
            restored.splice(at, 0, article);
            return restored;
          });
        })
        .finally(() => {
          pendingRates.current.delete(article.id);
          onRatingSent?.();
        });
      if (outbox) outbox.current = next;
    },
    [client, outbox, onAdvance, onRatingSent],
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
        <main className="flex-1 overflow-y-auto overscroll-x-contain">
          {/* The pull must reach the page (no overscroll-y containment), so pulling down refreshes. */}
          <div className="mx-auto max-w-2xl px-4 py-6">
            <div className="flex items-center justify-between gap-4">
              <h2 className="text-xl font-semibold text-gray-50">Reading list</h2>
              {sourceFilter}
            </div>
            {articles && articles.length > 0 && (
              <p className="mt-1 text-xs text-gray-400">
                Swipe right to mark as read, or left for not interesting.
              </p>
            )}
            {articles === null ? (
              !problem && <p className="mt-6 text-gray-400">Loading…</p>
            ) : articles.length === 0 ? (
              <div className="mt-10 text-center">
                <p className="text-lg font-medium text-gray-200">
                  {sourceId === undefined ? "Nothing saved yet" : "Nothing saved from this source"}
                </p>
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
