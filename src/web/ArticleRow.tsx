import { type PointerEvent, useCallback, useEffect, useRef, useState } from "react";
import type { Found } from "../shared/explore.ts";
import type { ArticleHeadline } from "../shared/reader.ts";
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
import { RatingBadge } from "./RatingBadge.tsx";
import { SourceLabel } from "./SourceLabel.tsx";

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

/** How Explore came by an article's site. */
function foundText({ reason, viaTitle }: Found): string {
  switch (reason) {
    case "random":
      return "Picked at random";
    case "lemmy":
      return "Picked at random from Lemmy";
    case "liked":
      return `Linked from “${viaTitle}”, which you liked`;
    case "hackernews":
      return "Seen on Hacker News";
  }
}

/** What a row's swipe stamps say, right and left. */
export type RowSwipeLabels = { right: string; left: string };

type RowProps = {
  article: ArticleHeadline;
  onOpen: (article: ArticleHeadline) => void;
  /** Rates the article with a swipe; rows without it can't be swiped. */
  onSwipe?: (article: ArticleHeadline, swipe: SwipeGesture) => void;
  buttonRef?: (el: HTMLButtonElement | null) => void;
  swipeLabels?: RowSwipeLabels;
  /** An extra line under the source, such as what the article has to do with others. */
  note?: string | null;
  /** Show the owner's rating too, not just the predicted score (for lists of rated articles). */
  showRating?: boolean;
};

/** One headline in a list: tap to open, swipe sideways to rate. */
export function ArticleRow({
  article,
  onOpen,
  onSwipe,
  buttonRef,
  swipeLabels,
  note,
  showRating = false,
}: RowProps) {
  const rating = showRating ? article.rating : null;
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
      if (!onSwipe || leaving.current) return;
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
    if (!onSwipe || leaving.current || !e.isPrimary || e.button !== 0) return;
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
        {dx > 0 ? swipeLabels?.right : swipeLabels?.left}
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
          // A mouse swipe that ends over the row button must not also open it.
          if (draggedAway.current) {
            e.preventDefault();
            e.stopPropagation();
            draggedAway.current = false;
          }
        }}
      >
        <button
          ref={buttonRef}
          type="button"
          onClick={() => onOpen(article)}
          className="group block w-full cursor-pointer text-left"
        >
          <span className="block text-base leading-snug font-medium text-gray-100 group-hover:text-sky-300">
            {article.title}
          </span>
          <span className="mt-1 block text-xs text-gray-400">
            <SourceLabel article={article} />
            {article.author && ` · ${article.author}`}
            {date && (
              <>
                {" · "}
                <time dateTime={article.publishedAt ?? undefined}>{date}</time>
              </>
            )}
          </span>
          {article.found && (
            <span className="mt-1 block text-xs text-gray-400">{foundText(article.found)}</span>
          )}
          {note && <span className="mt-1 block text-xs text-amber-300">{note}</span>}
          <span className="mt-1.5 block">
            <RatingBadge rating={rating} score={article.score} publishedAt={article.publishedAt} />
          </span>
        </button>
      </article>
    </li>
  );
}
