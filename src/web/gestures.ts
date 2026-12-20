import type { Gesture } from "../shared/feedback.ts";

/**
 * Pure gesture detection for the reading view. What each gesture means is
 * decided in src/shared/feedback.ts; this file only decides which one happened.
 */

export type SwipeGesture = Extract<Gesture, "swipeLeft" | "swipeRight">;
export type DragIntent = "undecided" | "horizontal" | "vertical";

/** Pixels a pointer must move before we guess what the drag is for. */
export const INTENT_SLOP = 10;
/** A fast flick commits a swipe even below the distance threshold. */
export const FLING_VELOCITY = 0.5; // px/ms
const FLING_MIN_DISTANCE = 40;
const MAX_ROTATION_DEG = 12;

/**
 * Only clearly horizontal drags are swipes; everything else is left to
 * vertical scrolling. Callers lock in the first decided intent for the drag.
 */
export function dragIntent(dx: number, dy: number): DragIntent {
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  if (Math.max(ax, ay) < INTENT_SLOP) return "undecided";
  return ax >= 2 * ay ? "horizontal" : "vertical";
}

/** How far the card must travel to count as a swipe: 30% of its width, at most 150px. */
export function swipeThreshold(width: number): number {
  return Math.min(width * 0.3, 150);
}

/** The swipe a released drag commits to, or null to snap the card back. */
export function releasedSwipe(dx: number, velocityX: number, width: number): SwipeGesture | null {
  const far = Math.abs(dx) >= swipeThreshold(width);
  const flung =
    Math.abs(velocityX) >= FLING_VELOCITY &&
    Math.abs(dx) >= FLING_MIN_DISTANCE &&
    Math.sign(velocityX) === Math.sign(dx);
  if (!far && !flung) return null;
  return dx > 0 ? "swipeRight" : "swipeLeft";
}

export type PointerSample = { x: number; t: number };

/** Horizontal velocity in px/ms over the samples from the last `windowMs`. */
export function releaseVelocity(samples: readonly PointerSample[], windowMs = 100): number {
  const last = samples.at(-1);
  if (!last) return 0;
  const first = samples.find((s) => last.t - s.t <= windowMs) ?? last;
  const dt = last.t - first.t;
  return dt > 0 ? (last.x - first.x) / dt : 0;
}

/** CSS transform for a card dragged `dx` pixels; it tilts unless motion is reduced. */
export function cardTransform(dx: number, width: number, reducedMotion: boolean): string {
  if (reducedMotion || width <= 0) return `translateX(${dx}px)`;
  const tilt = Math.max(-1, Math.min(1, dx / width)) * MAX_ROTATION_DEG;
  return `translateX(${dx}px) rotate(${tilt}deg)`;
}

/** Where a committed swipe sends the card: fully off screen on its side. */
export function flingOffset(gesture: SwipeGesture, width: number): number {
  return (gesture === "swipeRight" ? 1 : -1) * width * 1.5;
}

type ScrollPosition = Pick<HTMLElement, "scrollTop" | "clientHeight" | "scrollHeight">;

/**
 * Whether a scroll container shows its last pixel. The tolerance absorbs
 * fractional scroll positions on high-density screens.
 */
export function isScrolledToEnd(
  { scrollTop, clientHeight, scrollHeight }: ScrollPosition,
  tolerance = 2,
): boolean {
  return scrollHeight > clientHeight && scrollTop + clientHeight >= scrollHeight - tolerance;
}

/** How far, in pixels, you pull past an article's end before it counts as read. */
export const PULL_TO_READ = 200;

/** How full the pull-to-read meter is, from 0 to 1. */
export function pullProgress(pulled: number): number {
  return Math.min(1, Math.max(0, pulled / PULL_TO_READ));
}

const LINE_PX = 16;

/**
 * A wheel event's vertical movement in pixels, halved: a mouse notch is
 * about 100px, so reading an article needs several deliberate notches.
 */
export function wheelPull(
  { deltaY, deltaMode }: Pick<WheelEvent, "deltaY" | "deltaMode">,
  pageHeight: number,
): number {
  const px = deltaMode === 1 ? deltaY * LINE_PX : deltaMode === 2 ? deltaY * pageHeight : deltaY;
  return px / 2;
}
