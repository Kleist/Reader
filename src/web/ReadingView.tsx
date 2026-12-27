import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { feedbackFor, type Gesture } from "../shared/feedback.ts";
import {
  type ArticleCard,
  type ArticleHeadline,
  feedbackForCard,
  type ReaderClient,
  SignedOutError,
  unreadArticleIds,
} from "../shared/reader.ts";
import { ArticleRow, type RowSwipeLabels } from "./ArticleRow.tsx";
import type { SwipeGesture } from "./gestures.ts";
import { VersionLink } from "./PreviewBanner.tsx";
import { type Flying, QueueCard } from "./QueueCard.tsx";
import { ShortcutHelp } from "./ShortcutHelp.tsx";
import { isForOtherUse, shortcutFor } from "./shortcuts.ts";
import { storyNote } from "./story.ts";

type Props = {
  client: ReaderClient;
  /** Which articles: those of the owner's sources, or those of sites Explore found. */
  list?: "queue" | "explore";
  /** Optional banner rendered above the header, such as the PR preview indicator. */
  banner?: ReactNode;
  /** Optional burger menu button, shown in the header. */
  menuButton?: ReactNode;
  /** Whether keyboard shortcuts are active (false while another view is shown). */
  active?: boolean;
  /** Shared outbox ref so other views can wait for in-flight feedback/undo writes. */
  outbox?: RefObject<Promise<void>>;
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
};

/** What the two lists say about themselves. */
const listTexts = {
  queue: {
    heading: "Queue",
    hint: "Swipe right to like and save for later, or left if you don't like it.",
    emptyHeading: "All caught up",
    empty: "No more articles in the queue.",
  },
  explore: {
    heading: "Explore",
    hint: "Posts from sites you don't follow. Swipe right to like and save for later, which also adds the site to your sources, or left if you don't like it.",
    emptyHeading: "Nothing new right now",
    empty: "Reader looks for new sites each time it fetches your sources.",
  },
};

const QUEUE_ROW_LABELS: RowSwipeLabels = { right: "Like", left: "Nope" };

/** Ask the server for more articles when this few are left, so the queue never runs dry. */
const REFILL_AT = 3;

type Problem = { message: string; signIn?: boolean };

/** A rating given in this visit, kept so it can be undone. */
type Rating = { article: ArticleCard; ids: number[] };

function problemFrom(cause: unknown, message: string): Problem {
  console.error(cause);
  return cause instanceof SignedOutError
    ? { message: "You have been signed out.", signIn: true }
    : { message };
}

function describe(gesture: Gesture): string {
  if (gesture === "love") return "Loved";
  const feedback = feedbackFor(gesture);
  if (feedback.label === -1) return "Disliked";
  return feedback.readLater ? "Liked and saved for later" : "Read and liked";
}

/**
 * The triage view: the queue, or Explore, as a list, best first. An opened article is
 * rated with a gesture, which moves on to the next one in the list.
 */
export function ReadingView({
  client,
  list = "queue",
  banner,
  menuButton,
  active = true,
  outbox: sharedOutbox,
  onRatingSent,
  sourceId,
  sourceFilter,
  selectedId,
  onOpen,
  onAdvance,
  onClose,
}: Props) {
  const [queue, setQueue] = useState<ArticleCard[] | null>(null);
  const queueRef = useRef(queue);
  queueRef.current = queue;
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;
  const rowButtons = useRef(new Map<number, HTMLButtonElement>());
  const backButtonRef = useRef<HTMLButtonElement>(null);
  const lastOpenedId = useRef<number | null>(null);
  const prevShowCard = useRef(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const rated = useRef(new Set<number>());
  // The request for more articles on its way, if any; replaced when the filter changes.
  const loading = useRef<symbol | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const history = useRef<Rating[]>([]);
  // Ratings and undos go to the server one at a time, in order: an undo must
  // never overtake the rating it cancels, nor a rating given after it.
  const localOutbox = useRef<Promise<void>>(Promise.resolve());
  const outbox = sharedOutbox ?? localOutbox;
  // A swipe still animating off screen, which undo calls back.
  const flying = useRef<Flying | null>(null);
  const [canUndo, setCanUndo] = useState(false);

  const refill = useCallback(() => {
    if (loading.current) return;
    const request = Symbol();
    loading.current = request;
    // A new or empty list waits for pending ratings and undos, so it has them applied. More articles for
    // the current one don't wait: on a slow connection the queue would run dry meanwhile.
    const ready = !queueRef.current?.length ? outbox.current : Promise.resolve();
    ready
      .then(() => (list === "explore" ? client.fetchExplore() : client.fetchQueue({ sourceId })))
      .then(
        (articles) => {
          if (loading.current !== request) return;
          loading.current = null;
          // Skip what is already shown, and what was rated while its feedback is still in flight.
          setQueue((q) => {
            const shownIds = new Set<number>();
            for (const item of q ?? []) {
              shownIds.add(item.id);
              for (const id of unreadArticleIds(item)) shownIds.add(id);
            }
            const fresh = articles.filter(
              (a) =>
                !shownIds.has(a.id) &&
                !unreadArticleIds(a).some((id) => shownIds.has(id)) &&
                // The rest of its card, if any, comes with a later answer, led by another article.
                !rated.current.has(a.id),
            );
            return [...(q ?? []), ...fresh];
          });
        },
        (cause: unknown) => {
          if (loading.current !== request) return;
          loading.current = null;
          setProblem(problemFrom(cause, "Could not load articles."));
        },
      );
  }, [client, list, outbox, sourceId]);

  // Another filter is another list: start over, and ignore the answer still on its way for the
  // old one. Ratings of this visit stay undoable, and an undone article shows on top whatever
  // its source, so the owner sees what came back.
  const loadedSourceId = useRef(sourceId);
  useEffect(() => {
    if (loadedSourceId.current === sourceId) return;
    loadedSourceId.current = sourceId;
    loading.current = null;
    setProblem(null);
    // The effect below reads the ref before the next render updates it.
    queueRef.current = null;
    setQueue(null);
  }, [sourceId]);

  const left = queue?.length;
  useEffect(() => {
    if (left === undefined || left === REFILL_AT || left === 0) refill();
  }, [left, refill]);

  // An empty list may have filled up while another view was shown: a like in Explore adds to the queue.
  useEffect(() => {
    if (active && queueRef.current?.length === 0) refill();
  }, [active, refill]);

  const send = useCallback(
    (request: () => Promise<void>) => {
      const sent = outbox.current.then(request);
      outbox.current = sent.catch(() => {}).then(onRatingSent);
      return sent;
    },
    [outbox, onRatingSent],
  );

  const rate = useCallback(
    (article: ArticleCard, gesture: Gesture) => {
      const ids = unreadArticleIds(article).filter((id) => !rated.current.has(id));
      // Each article is rated once, even if a swipe and a scroll race.
      if (ids.length === 0) return;
      for (const id of ids) rated.current.add(id);
      // The article the card moved on to, if it was open; undefined if it was rated from the list.
      let advancedTo: number | null | undefined;
      if (selectedIdRef.current === article.id) {
        // Move on to the article after it in the list, or back to the list after the last.
        const items = queueRef.current ?? [];
        const index = items.findIndex((a) => a.id === article.id);
        const next = items
          .slice(index + 1)
          .find((a) => !unreadArticleIds(a).every((id) => rated.current.has(id)));
        advancedTo = next?.id ?? null;
        selectedIdRef.current = advancedTo;
        onAdvance(advancedTo);
      }
      setQueue((q) => q?.filter((a) => a.id !== article.id) ?? null);
      const follows = list === "explore" && feedbackFor(gesture).label === 1;
      setAnnouncement(
        `${describe(gesture)}: ${article.title}${follows ? `. ${article.sourceTitle} is now one of your sources.` : ""}`,
      );
      const rating: Rating = { article, ids };
      history.current.push(rating);
      send(async () => {
        for (const feedback of feedbackForCard(article, gesture)) {
          if (ids.includes(feedback.articleId)) await client.sendFeedback(feedback);
        }
      }).catch((cause: unknown) => {
        // Already undone (and maybe rated again since): this rating no longer matters.
        if (!history.current.includes(rating)) return;
        setProblem(problemFrom(cause, `Could not save your rating of “${article.title}”.`));
        // Put the article back so the rating is not lost and can be given again.
        history.current = history.current.filter((r) => r !== rating);
        setCanUndo(history.current.length > 0);
        for (const id of ids) rated.current.delete(id);
        setQueue((q) => [article, ...(q ?? []).filter((a) => a.id !== article.id)]);
        // Still on the article it moved on to: go back to this one. Elsewhere, leave the owner be.
        if (
          advancedTo !== undefined &&
          advancedTo !== null &&
          selectedIdRef.current === advancedTo
        ) {
          selectedIdRef.current = article.id;
          onAdvance(article.id);
        }
      });
      setCanUndo(true);
    },
    [client, list, send, onAdvance],
  );

  /** Takes back the latest rating of this visit; repeat to go further back. */
  const undo = useCallback(() => {
    // A swipe still on its way out has not been sent yet: just call the card back.
    if (flying.current) {
      setAnnouncement(`Undone: ${flying.current.title}`);
      flying.current.cancel();
      return;
    }
    const rating = history.current.pop();
    setCanUndo(history.current.length > 0);
    if (!rating) return;
    const { article, ids } = rating;
    for (const id of ids) rated.current.delete(id);
    // A later article of the same story takes this one as seen, so it comes back afterwards.
    setQueue((q) => [
      article,
      ...(q ?? []).filter(
        (a) => a.id !== article.id && !a.story?.some((other) => ids.includes(other.id)),
      ),
    ]);
    // With an article open, show the one brought back; in the list it is back on top.
    if (selectedIdRef.current !== null) {
      selectedIdRef.current = article.id;
      onAdvance(article.id);
    }
    setAnnouncement(`Undone: ${article.title}`);
    send(async () => {
      for (const articleId of ids) {
        await client.undoFeedback({ articleId });
      }
    }).catch((cause: unknown) => {
      setProblem(problemFrom(cause, `Could not undo your rating of “${article.title}”.`));
    });
  }, [client, send, onAdvance]);

  // A layout effect, like QueueCard's shortcuts, so keys work as soon as the view shows.
  useLayoutEffect(() => {
    if (!active) return;
    function onKeyDown(e: KeyboardEvent) {
      const kind = shortcutFor(e)?.kind;
      if (kind !== "help" && kind !== "undo") return;
      // "?" inside the open help closes it; elsewhere (including another dialog) it stays blocked.
      if (kind === "undo" ? isForOtherUse(e.target) : !helpOpen && isForOtherUse(e.target)) {
        return;
      }
      e.preventDefault();
      if (kind === "undo") undo();
      else setHelpOpen((open) => !open);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, helpOpen, undo]);

  const selectedIndex =
    selectedId === null ? -1 : (queue?.findIndex((a) => a.id === selectedId) ?? -1);
  const current = selectedIndex >= 0 ? queue?.[selectedIndex] : undefined;
  const showCard = current !== undefined;
  const texts = listTexts[list];

  // An entry naming an article that has left the queue (reload, Forward): show the list.
  useEffect(() => {
    if (queue !== null && selectedId !== null && selectedIndex === -1) onAdvance(null);
  }, [queue, selectedId, selectedIndex, onAdvance]);

  useEffect(() => {
    if (showCard && !prevShowCard.current) {
      backButtonRef.current?.focus();
    } else if (!showCard && prevShowCard.current && lastOpenedId.current !== null) {
      rowButtons.current.get(lastOpenedId.current)?.focus();
    }
    prevShowCard.current = showCard;
  }, [showCard]);

  useEffect(() => {
    if (!active || !showCard) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== "Escape" || e.defaultPrevented || isForOtherUse(e.target)) return;
      e.preventDefault();
      onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, showCard, onClose]);

  const openRow = useCallback(
    (article: ArticleHeadline) => {
      lastOpenedId.current = article.id;
      setProblem(null);
      onOpen(article.id);
    },
    [onOpen],
  );

  const swipeRow = useCallback(
    (headline: ArticleHeadline, swipe: SwipeGesture) => {
      const article = queueRef.current?.find((a) => a.id === headline.id);
      if (article) rate(article, swipe);
    },
    [rate],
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
                onClick={onClose}
                className="rounded-md px-2 py-1 text-sm font-medium text-gray-200 hover:bg-gray-800 hover:text-white"
              >
                <span aria-hidden="true">←</span> {texts.heading}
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
          {queue && <span className="text-sm text-gray-400">{queue.length} left</span>}
          {canUndo && (
            <button
              type="button"
              aria-keyshortcuts="u"
              onClick={undo}
              className="rounded-full border border-gray-700 px-3 py-0.5 text-sm text-gray-300 hover:bg-gray-800"
            >
              Undo
            </button>
          )}
          <button
            type="button"
            aria-keyshortcuts="?"
            onClick={() => setHelpOpen(true)}
            className="hidden size-7 items-center justify-center rounded-full border border-gray-700 text-sm text-gray-400 hover:bg-gray-800 hover:text-gray-200 pointer-fine:flex"
            aria-label="Keyboard shortcuts"
          >
            ?
          </button>
        </div>
      </header>
      <ShortcutHelp open={helpOpen} onClose={() => setHelpOpen(false)} />
      <p role="status" className="sr-only">
        {announcement}
      </p>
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
      {current ? (
        <QueueCard
          key={current.id}
          article={current}
          fetchArticle={client.fetchArticle}
          next={queue?.[selectedIndex + 1]}
          onRate={(gesture) => rate(current, gesture)}
          flying={flying}
          active={active}
        />
      ) : (
        <main className="flex-1 overflow-y-auto overscroll-x-contain">
          {/* The pull must reach the page (no overscroll-y containment), so pulling down refreshes. */}
          <div className="mx-auto flex min-h-full max-w-2xl flex-col px-4 py-6">
            <div className="flex items-center justify-between gap-4">
              <h2 className="text-xl font-semibold text-gray-50">{texts.heading}</h2>
              {sourceFilter}
            </div>
            {queue === null ? (
              !problem && <p className="p-6 text-center text-gray-400">Loading…</p>
            ) : queue.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
                <h3 className="text-xl font-semibold">{texts.emptyHeading}</h3>
                <p className="mt-2 text-gray-400">
                  {sourceId === undefined
                    ? texts.empty
                    : "No more articles from this source in the queue."}
                </p>
              </div>
            ) : (
              <>
                <p className="mt-1 text-xs text-gray-400">{texts.hint}</p>
                <ul className="mt-4 divide-y divide-gray-800 border-t border-gray-800">
                  {queue.map((article) => (
                    <ArticleRow
                      key={article.id}
                      article={article}
                      swipeLabels={QUEUE_ROW_LABELS}
                      note={storyNote(article.story)}
                      onOpen={openRow}
                      onSwipe={swipeRow}
                      buttonRef={(el) => {
                        if (el) rowButtons.current.set(article.id, el);
                        else rowButtons.current.delete(article.id);
                      }}
                    />
                  ))}
                </ul>
              </>
            )}
          </div>
        </main>
      )}
    </div>
  );
}
