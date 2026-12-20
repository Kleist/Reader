import {
  type PointerEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import type { Gesture } from "../shared/feedback.ts";
import { type ArticleHeadline, type ReaderClient, SignedOutError } from "../shared/reader.ts";
import { formatDate } from "./ArticleView.tsx";
import {
  type DragIntent,
  dragIntent,
  flingOffset,
  type PointerSample,
  releasedSwipe,
  releaseVelocity,
  type SwipeGesture,
  swipeThreshold,
} from "./gestures.ts";
import { VersionLink } from "./PreviewBanner.tsx";
import { webUrl } from "./url.ts";

type Props = {
  client: ReaderClient;
  /** Account controls, shown in the header. */
  account: ReactNode;
  /** Optional banner rendered above the header, such as the PR preview indicator. */
  banner?: ReactNode;
  /** Burger menu button, shown in the header. */
  menuButton?: ReactNode;
  /** Pending feedback/undo writes to settle before fetching the reading list. */
  outbox?: RefObject<Promise<void>>;
};

type Problem = { message: string; signIn?: boolean };

type Drag = {
  pointerId: number;
  startX: number;
  startY: number;
  intent: DragIntent;
  samples: PointerSample[];
};

const FLING_MS = 200;

function prefersReducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function problemFrom(cause: unknown, fallback: string): Problem {
  console.error(cause);
  return cause instanceof SignedOutError
    ? { message: "You have been signed out.", signIn: true }
    : { message: fallback };
}

function actionForSwipe(swipe: SwipeGesture): { gesture: Gesture; label: string } {
  return swipe === "swipeRight"
    ? { gesture: "scrolledToEnd", label: "Marked as read" }
    : { gesture: "swipeLeft", label: "Marked as not interesting" };
}

type RowProps = {
  article: ArticleHeadline;
  onSwipe: (article: ArticleHeadline, swipe: SwipeGesture) => void;
};

function ReadingListRow({ article, onSwipe }: RowProps) {
  const rowRef = useRef<HTMLLIElement>(null);
  const drag = useRef<Drag | null>(null);
  const leaving = useRef(false);
  const draggedAway = useRef(false);
  const flingTimer = useRef<number | undefined>(undefined);
  const [reducedMotion] = useState(prefersReducedMotion);
  const [dx, setDx] = useState(0);
  const [width, setWidth] = useState(() => window.innerWidth);
  const [settling, setSettling] = useState(false);

  const fling = useCallback(
    (swipe: SwipeGesture) => {
      if (leaving.current) return;
      leaving.current = true;
      if (reducedMotion) {
        onSwipe(article, swipe);
        return;
      }
      const rowWidth = rowRef.current?.clientWidth ?? window.innerWidth;
      setWidth(rowWidth);
      setSettling(true);
      setDx(flingOffset(swipe, rowWidth));
      flingTimer.current = window.setTimeout(() => onSwipe(article, swipe), FLING_MS);
    },
    [article, onSwipe, reducedMotion],
  );

  useEffect(() => () => window.clearTimeout(flingTimer.current), []);

  function onPointerDown(e: PointerEvent<HTMLElement>) {
    if (leaving.current || !e.isPrimary || e.button !== 0) return;
    draggedAway.current = false;
    drag.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      intent: "undecided",
      samples: [{ x: e.clientX, t: e.timeStamp }],
    };
  }

  function onPointerMove(e: PointerEvent<HTMLElement>) {
    const d = drag.current;
    if (!d || d.pointerId !== e.pointerId) return;
    const moveX = e.clientX - d.startX;
    if (d.intent === "undecided") {
      d.intent = dragIntent(moveX, e.clientY - d.startY);
      if (d.intent === "horizontal") {
        e.currentTarget.setPointerCapture(e.pointerId);
        window.getSelection()?.removeAllRanges();
        draggedAway.current = true;
        setWidth(e.currentTarget.clientWidth);
        setSettling(false);
      }
    }
    if (d.intent !== "horizontal") return;
    d.samples = [...d.samples.slice(-9), { x: e.clientX, t: e.timeStamp }];
    setDx(moveX);
  }

  function onPointerUp(e: PointerEvent<HTMLElement>) {
    const d = drag.current;
    if (!d || d.pointerId !== e.pointerId) return;
    drag.current = null;
    if (d.intent !== "horizontal") return;
    const samples = [...d.samples, { x: e.clientX, t: e.timeStamp }];
    const swipe = releasedSwipe(e.clientX - d.startX, releaseVelocity(samples), width);
    if (swipe) {
      fling(swipe);
    } else {
      setSettling(true);
      setDx(0);
    }
  }

  function onPointerCancel(e: PointerEvent<HTMLElement>) {
    if (drag.current?.pointerId !== e.pointerId) return;
    drag.current = null;
    if (leaving.current) return;
    setSettling(true);
    setDx(0);
  }

  const href = webUrl(article.url);
  const date = article.publishedAt ? formatDate(article.publishedAt) : null;
  const progress = Math.min(1, Math.abs(dx) / swipeThreshold(width));

  return (
    <li ref={rowRef} className="relative overflow-hidden">
      <div
        aria-hidden
        className={`pointer-events-none absolute inset-0 flex items-center px-4 text-sm font-semibold uppercase ${
          dx > 0
            ? "justify-start bg-emerald-950/90 text-emerald-300"
            : "justify-end bg-rose-950/90 text-rose-300"
        }`}
        style={{ opacity: dx === 0 ? 0 : Math.max(0.25, progress) }}
      >
        {dx > 0 ? "Read" : "Not interesting"}
      </div>
      <article
        aria-label={article.title}
        className={`relative touch-pan-y bg-gray-900 py-3.5 ${dx !== 0 ? "select-none" : ""} ${
          settling
            ? "motion-safe:transition-transform motion-safe:duration-200 motion-safe:ease-out"
            : ""
        }`}
        style={{ transform: `translateX(${dx}px)` }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onDragStart={(e) => e.preventDefault()}
        onClickCapture={(e) => {
          // A mouse swipe that ends over the headline link must not also open it.
          if (draggedAway.current) {
            e.preventDefault();
            e.stopPropagation();
            draggedAway.current = false;
          }
        }}
      >
        {href ? (
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="block text-base leading-snug font-medium text-gray-100 hover:text-sky-300"
          >
            {article.title}
          </a>
        ) : (
          <span className="block text-base leading-snug font-medium text-gray-100">
            {article.title}
          </span>
        )}
        <p className="mt-1 text-xs text-gray-400">
          <span className="font-medium text-sky-400">{article.sourceTitle}</span>
          {article.author && ` · ${article.author}`}
          {date && (
            <>
              {" · "}
              <time dateTime={article.publishedAt ?? undefined}>{date}</time>
            </>
          )}
        </p>
      </article>
    </li>
  );
}

/** Headlines of all articles marked for read later, most likely interesting first. */
export function ReadingListView({ client, account, banner, menuButton, outbox }: Props) {
  const [articles, setArticles] = useState<ArticleHeadline[] | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    const ready = outbox?.current ?? Promise.resolve();
    ready
      .then(() => client.fetchReadingList())
      .then(
        (rows) => {
          if (mounted.current) setArticles(rows);
        },
        (cause: unknown) => {
          if (mounted.current) setProblem(problemFrom(cause, "Could not load your reading list."));
        },
      );
    return () => {
      mounted.current = false;
    };
  }, [client, outbox]);

  const handleSwipe = useCallback(
    (article: ArticleHeadline, swipe: SwipeGesture) => {
      const { gesture, label } = actionForSwipe(swipe);
      let index = -1;
      setArticles((current) => {
        if (!current) return current;
        index = current.findIndex((a) => a.id === article.id);
        return index === -1 ? current : current.filter((a) => a.id !== article.id);
      });
      setProblem(null);
      setAnnouncement(`${label}: ${article.title}`);

      const previous = outbox?.current ?? Promise.resolve();
      const next = previous
        .then(() => client.sendFeedback({ articleId: article.id, gesture }))
        .catch((cause: unknown) => {
          if (!mounted.current) return;
          setProblem(problemFrom(cause, "Could not update that article."));
          setAnnouncement("");
          setArticles((current) => {
            if (!current || current.some((a) => a.id === article.id)) return current;
            const restored = [...current];
            const at = index >= 0 && index <= restored.length ? index : 0;
            restored.splice(at, 0, article);
            return restored;
          });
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
          <div className="flex items-baseline gap-2">
            <h1 className="text-lg font-semibold">Reader</h1>
            <VersionLink />
          </div>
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
                <ReadingListRow key={article.id} article={article} onSwipe={handleSwipe} />
              ))}
            </ul>
          )}
        </div>
      </main>
    </div>
  );
}
