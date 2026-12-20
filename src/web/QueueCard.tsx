import {
  type PointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { Gesture } from "../shared/feedback.ts";
import type { ArticleCard } from "../shared/reader.ts";
import { ArticleView } from "./ArticleView.tsx";
import {
  cardTransform,
  type DragIntent,
  dragIntent,
  flingOffset,
  isScrolledToEnd,
  type PointerSample,
  releasedSwipe,
  releaseVelocity,
  type SwipeGesture,
  swipeThreshold,
} from "./gestures.ts";
import { ariaKeysFor, shortcutFor } from "./shortcuts.ts";

type Props = {
  article: ArticleCard;
  /** Shown underneath, so a swipe reveals what comes next. */
  next: ArticleCard | undefined;
  onRate: (gesture: Gesture) => void;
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
function startsInSidewaysScroller(target: EventTarget, card: HTMLElement): boolean {
  for (
    let el = target instanceof Element ? target : null;
    el && el !== card;
    el = el.parentElement
  ) {
    const { overflowX } = getComputedStyle(el);
    if ((overflowX === "auto" || overflowX === "scroll") && el.scrollWidth > el.clientWidth) {
      return true;
    }
  }
  return false;
}

function Kbd({ children }: { children: string }) {
  return (
    <kbd className="rounded border border-gray-700 px-1 font-sans text-gray-400">{children}</kbd>
  );
}

function isEditable(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))
  );
}

function prefersReducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** The article at the head of the queue, with the actions that rate it. */
export function QueueCard({ article, next, onRate }: Props) {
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
      flingTimer.current = window.setTimeout(() => onRate(gesture), FLING_MS);
    },
    [onRate, reducedMotion],
  );

  // A card that leaves the screen mid-fling (e.g. on sign-out) must not rate afterwards.
  useEffect(() => () => window.clearTimeout(flingTimer.current), []);

  // A layout effect, so keys work as soon as the article is on screen, not one frame later.
  useLayoutEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.defaultPrevented || isEditable(e.target)) return;
      const shortcut = shortcutFor(e);
      if (!shortcut) return;
      e.preventDefault();
      if (shortcut.kind === "rate") {
        fling(shortcut.gesture);
      } else {
        const scroller = scrollRef.current;
        scroller?.scrollBy({
          top: scroller.clientHeight * shortcut.pages,
          behavior: reducedMotion ? "instant" : "smooth",
        });
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [fling, reducedMotion]);

  function onPointerDown(e: PointerEvent<HTMLElement>) {
    if (leaving.current || !e.isPrimary || e.button !== 0) return;
    if (startsInSidewaysScroller(e.target, e.currentTarget)) return;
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
            className={`pointer-events-none absolute top-4 z-10 rounded-lg border-2 bg-gray-950/90 px-3 py-1 text-lg font-bold uppercase ${
              dx > 0
                ? "left-4 -rotate-12 border-emerald-400 text-emerald-400"
                : "right-4 rotate-12 border-rose-400 text-rose-400"
            }`}
            style={{ opacity: progress }}
          >
            {dx > 0 ? "Like" : "Nope"}
          </div>
          <div
            ref={scrollRef}
            className="h-full touch-pan-y overflow-y-auto overscroll-contain"
            onScroll={(e) => {
              if (leaving.current || !isScrolledToEnd(e.currentTarget)) return;
              leaving.current = true;
              onRate("scrolledToEnd");
            }}
          >
            <div className="min-h-full">
              <ArticleView article={article} />
            </div>
            {/* Every article scrolls past its end, so reaching the bottom is deliberate. */}
            <p className="flex h-1/3 items-end justify-center pb-8 text-sm text-gray-500">
              Keep scrolling to mark as read
            </p>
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
            Don't like
          </button>
          <button
            type="button"
            aria-keyshortcuts={ariaKeysFor("swipeRight")}
            onClick={() => fling("swipeRight")}
            className="flex-1 rounded-full bg-sky-600 px-5 py-2 font-medium text-white hover:bg-sky-500 md:flex-none"
          >
            Like
          </button>
        </div>
        <p
          data-testid="shortcut-hint"
          className="mt-2 hidden text-center text-xs text-gray-500 pointer-fine:block"
        >
          <Kbd>←</Kbd> <Kbd>h</Kbd> don't like · <Kbd>→</Kbd> <Kbd>l</Kbd> like · <Kbd>j</Kbd>{" "}
          <Kbd>k</Kbd> <Kbd>space</Kbd> scroll
        </p>
      </footer>
    </>
  );
}
