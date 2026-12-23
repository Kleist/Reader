import {
  type PointerEvent,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { Gesture } from "../shared/feedback.ts";
import type { ArticleCard, ReaderClient } from "../shared/reader.ts";
import { ArticleView } from "./ArticleView.tsx";
import {
  cardTransform,
  type DragIntent,
  dragIntent,
  flingOffset,
  type PointerSample,
  PULL_TO_READ,
  pullProgress,
  releasedSwipe,
  releaseVelocity,
  type SwipeGesture,
  swipeThreshold,
} from "./gestures.ts";
import { Kbd } from "./Kbd.tsx";
import { ariaKeysFor, isForOtherUse, shortcutFor } from "./shortcuts.ts";
import { usePullToRead } from "./usePullToRead.ts";

/** A swipe still animating off screen. */
export type Flying = { title: string; cancel: () => void };

export type CardLabels = {
  rightStamp: string;
  leftStamp: string;
  rightButton: string;
  leftButton: string;
  showShortcutHint?: boolean;
};

const DEFAULT_LABELS: CardLabels = {
  rightStamp: "Like",
  leftStamp: "Nope",
  rightButton: "Like",
  leftButton: "Don't like",
  showShortcutHint: true,
};

type Props = {
  article: ArticleCard;
  /** Shown underneath, so a swipe reveals what comes next. */
  next: ArticleCard | undefined;
  onRate: (gesture: Gesture) => void;
  /** Loads the text of another article on the card. */
  fetchArticle?: ReaderClient["fetchArticle"];
  /** Set while a swipe animates off screen, so undo can call it back. */
  flying: RefObject<Flying | null>;
  /** Whether keyboard shortcuts are active (false while another view is shown). */
  active?: boolean;
  /** Labels for the swipe stamps and footer buttons. */
  labels?: CardLabels;
};

type Drag = {
  pointerId: number;
  startX: number;
  startY: number;
  intent: DragIntent;
  samples: PointerSample[];
};

const FLING_MS = 200;

/** Whether a drag starts on content that scrolls sideways itself, like a wide code block. */
function startsInSidewaysScroller(
  target: EventTarget,
  card: HTMLElement,
  verticalScroller: HTMLElement | null,
): boolean {
  for (
    let el = target instanceof Element ? target : null;
    el && el !== card;
    el = el.parentElement
  ) {
    // Setting overflow-y: auto makes the browser compute overflow-x: auto on the card's
    // vertical scroller; skipping it keeps one wide element from disabling swiping everywhere.
    if (el === verticalScroller) continue;
    const { overflowX } = getComputedStyle(el);
    if ((overflowX === "auto" || overflowX === "scroll") && el.scrollWidth > el.clientWidth) {
      return true;
    }
  }
  return false;
}

function prefersReducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** The article at the head of the queue, with the actions that rate it. */
export function QueueCard({
  article,
  next,
  onRate,
  fetchArticle,
  flying,
  active = true,
  labels = DEFAULT_LABELS,
}: Props) {
  const cardRef = useRef<HTMLElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const leaving = useRef(false);
  const draggedAway = useRef(false);
  const flingTimer = useRef<number | undefined>(undefined);
  const [reducedMotion] = useState(prefersReducedMotion);
  const [dx, setDx] = useState(0);
  const [width, setWidth] = useState(() => window.innerWidth);
  // Animate only when the card moves on its own (snap back, fling), not under a finger.
  const [settling, setSettling] = useState(false);

  const fling = useCallback(
    (gesture: SwipeGesture) => {
      if (leaving.current) return;
      leaving.current = true;
      if (reducedMotion) {
        onRate(gesture);
        return;
      }
      const cardWidth = cardRef.current?.clientWidth ?? window.innerWidth;
      setWidth(cardWidth);
      setSettling(true);
      setDx(flingOffset(gesture, cardWidth));
      const swipe: Flying = {
        title: article.title,
        // Undo before the card has left: bring it back as it was, with nothing sent.
        cancel: () => {
          window.clearTimeout(flingTimer.current);
          flying.current = null;
          leaving.current = false;
          setSettling(true);
          setDx(0);
        },
      };
      flying.current = swipe;
      flingTimer.current = window.setTimeout(() => {
        if (flying.current === swipe) flying.current = null;
        onRate(gesture);
      }, FLING_MS);
    },
    [onRate, reducedMotion, flying, article.title],
  );

  const readToEnd = useCallback(() => {
    if (leaving.current) return;
    leaving.current = true;
    onRate("scrolledToEnd");
  }, [onRate]);
  const { pulled, nudge } = usePullToRead(scrollRef, readToEnd);

  const love = useCallback(() => {
    if (leaving.current) return;
    leaving.current = true;
    onRate("love");
  }, [onRate]);

  // A card that leaves the screen mid-fling (e.g. on sign-out) must not rate afterwards.
  useEffect(
    () => () => {
      window.clearTimeout(flingTimer.current);
      flying.current = null;
    },
    [flying],
  );

  // A layout effect, so keys work as soon as the article is on screen, not one frame later.
  useLayoutEffect(() => {
    if (!active) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.defaultPrevented || isForOtherUse(e.target)) return;
      const shortcut = shortcutFor(e);
      if (shortcut?.kind !== "rate" && shortcut?.kind !== "scroll" && shortcut?.kind !== "love") {
        return;
      }
      e.preventDefault();
      if (shortcut.kind === "rate") {
        fling(shortcut.gesture);
      } else if (shortcut.kind === "love") {
        love();
      } else {
        const scroller = scrollRef.current;
        // At the end, scrolling further down pulls towards marking the article read.
        // Only fresh presses: holding a key down must not carry on past the end by itself.
        if (shortcut.pages > 0 && !e.repeat) nudge(PULL_TO_READ * shortcut.pages);
        scroller?.scrollBy({
          top: scroller.clientHeight * shortcut.pages,
          behavior: reducedMotion ? "instant" : "smooth",
        });
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, fling, love, reducedMotion, nudge]);

  function onPointerDown(e: PointerEvent<HTMLElement>) {
    if (leaving.current || !e.isPrimary || e.button !== 0) return;
    if (startsInSidewaysScroller(e.target, e.currentTarget, scrollRef.current)) return;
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
    // Include the release itself, so a drag that pauses before lifting has no speed left.
    const samples = [...d.samples, { x: e.clientX, t: e.timeStamp }];
    const gesture = releasedSwipe(e.clientX - d.startX, releaseVelocity(samples), width);
    if (gesture) {
      fling(gesture);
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

  const progress = Math.min(1, Math.abs(dx) / swipeThreshold(width));

  return (
    <>
      <main className="relative flex-1 overflow-hidden">
        {next && (
          <div aria-hidden inert className="absolute inset-0 overflow-hidden bg-gray-900">
            <ArticleView article={next} />
          </div>
        )}
        <article
          ref={cardRef}
          aria-label={article.title}
          className={`absolute inset-0 touch-pan-y bg-gray-900 ${
            dx !== 0 ? "shadow-2xl shadow-black select-none" : ""
          } ${settling ? "motion-safe:transition-transform motion-safe:duration-200 motion-safe:ease-out" : ""}`}
          style={{ transform: cardTransform(dx, width, reducedMotion) }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerCancel}
          onDragStart={(e) => e.preventDefault()}
          onClickCapture={(e) => {
            // A mouse swipe that ends over a link must not also open it.
            if (draggedAway.current) {
              e.preventDefault();
              e.stopPropagation();
              draggedAway.current = false;
            }
          }}
        >
          <div
            aria-hidden
            className={`pointer-events-none absolute top-4 z-10 rounded-lg border-2 bg-gray-950/90 px-3 py-1 text-lg font-bold whitespace-nowrap uppercase ${
              dx > 0
                ? "left-4 -rotate-12 border-emerald-400 text-emerald-400"
                : "right-4 rotate-12 border-rose-400 text-rose-400"
            }`}
            style={{ opacity: progress }}
          >
            {dx > 0 ? labels.rightStamp : labels.leftStamp}
          </div>
          <div ref={scrollRef} className="h-full touch-pan-y overflow-y-auto overscroll-contain">
            <div className="min-h-full">
              <ArticleView article={article} fetchArticle={fetchArticle} />
            </div>
            {/* Reaching the end is not enough: you pull past it, so it can't happen by accident. */}
            <div className="flex h-1/3 flex-col items-center justify-end gap-3 pb-8 text-sm text-gray-500">
              <p>{pulled > 0 ? "Keep going…" : "Pull up past the end to mark as read"}</p>
              <div
                role="progressbar"
                aria-label="Mark as read"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(pullProgress(pulled) * 100)}
                className="h-1.5 w-40 overflow-hidden rounded-full bg-gray-800"
              >
                <div
                  className="h-full rounded-full bg-emerald-400"
                  style={{ width: `${pullProgress(pulled) * 100}%` }}
                />
              </div>
            </div>
          </div>
        </article>
      </main>
      <footer className="border-t border-gray-800 px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <div className="flex justify-center gap-4">
          <button
            type="button"
            aria-keyshortcuts={ariaKeysFor("swipeLeft")}
            onClick={() => fling("swipeLeft")}
            className="flex-1 rounded-full border border-gray-700 px-5 py-2 font-medium text-gray-200 hover:bg-gray-800 md:flex-none"
          >
            {labels.leftButton}
          </button>
          <button
            type="button"
            aria-keyshortcuts={ariaKeysFor("love")}
            onClick={love}
            className="flex-1 rounded-full border border-pink-700 px-5 py-2 font-medium text-pink-300 hover:bg-pink-950 md:flex-none"
          >
            <span aria-hidden="true">♥ </span>Love it
          </button>
          <button
            type="button"
            aria-keyshortcuts={ariaKeysFor("swipeRight")}
            onClick={() => fling("swipeRight")}
            className="flex-1 rounded-full bg-sky-600 px-5 py-2 font-medium text-white hover:bg-sky-500 md:flex-none"
          >
            {labels.rightButton}
          </button>
        </div>
        {labels.showShortcutHint !== false && (
          <p
            data-testid="shortcut-hint"
            className="mt-2 hidden text-center text-xs text-gray-500 pointer-fine:block"
          >
            Press <Kbd>?</Kbd> for keyboard shortcuts
          </p>
        )}
      </footer>
    </>
  );
}
