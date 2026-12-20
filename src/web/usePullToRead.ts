import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { isScrolledToEnd, PULL_TO_READ, wheelPull } from "./gestures.ts";

/**
 * Wheel events closer together than this belong to one gesture. A wheel pull
 * counts only for gestures that start at the end, so trackpad momentum that
 * carries a scroll into the end never counts, however long it runs.
 */
const WHEEL_GESTURE_GAP_MS = 150;
/** A touch that starts this soon after reaching the end is still the scroll that got there. */
const TOUCH_ARRIVAL_GRACE_MS = 400;
/** A pull quicker than this is a flick, not a pull. */
const TOUCH_MIN_PULL_MS = 200;
/** A wheel or key pull that pauses this long starts over. */
const PULL_RESET_MS = 1200;

/**
 * Reaching the end of an article is not enough to mark it read: you have to
 * keep going past it, a "hurdle" that a fling or a long scroll can't clear
 * by accident.
 *
 * - Touch: a drag that starts at the end and pulls up PULL_TO_READ pixels,
 *   then lets go. Letting go early, pulling back down, a quick flick, or a
 *   drag that turns sideways (a swipe) cancels it.
 * - Wheel: a new scroll gesture after the end, without a long pause. Pinch
 *   zoom (ctrl + wheel) and sideways scrolling don't count.
 * - Keys: `nudge`, from the scroll shortcuts, while at the end.
 *
 * Returns how far the pull has got, in pixels, and `nudge`.
 */
export function usePullToRead(
  scrollRef: RefObject<HTMLElement | null>,
  onRead: () => void,
): { pulled: number; nudge: (px: number) => void } {
  const [pulled, setPulled] = useState(0);
  const pulledRef = useRef(0);
  const resetTimer = useRef<number | undefined>(undefined);
  const onReadRef = useRef(onRead);
  onReadRef.current = onRead;

  const set = useCallback((px: number) => {
    pulledRef.current = Math.max(0, px);
    setPulled(pulledRef.current);
  }, []);

  /** Adds to a wheel or key pull, which reads the article once it clears the hurdle. */
  const add = useCallback(
    (px: number) => {
      set(pulledRef.current + px);
      window.clearTimeout(resetTimer.current);
      if (pulledRef.current >= PULL_TO_READ) {
        onReadRef.current();
      } else {
        resetTimer.current = window.setTimeout(() => set(0), PULL_RESET_MS);
      }
    },
    [set],
  );

  const nudge = useCallback(
    (px: number) => {
      const el = scrollRef.current;
      // Rounded up, so three presses of a third each add up to a full pull.
      if (el && isScrolledToEnd(el)) add(Math.ceil(px));
    },
    [scrollRef, add],
  );

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    let atEndSince: number | null = isScrolledToEnd(el) ? performance.now() : null;
    let lastWheelAt = Number.NEGATIVE_INFINITY;
    let wheelGestureStart = Number.NEGATIVE_INFINITY;
    let touch: { x: number; y: number; at: number } | null = null;

    function onScroll() {
      if (!el) return;
      if (!isScrolledToEnd(el)) {
        atEndSince = null;
        set(0);
      } else {
        atEndSince ??= performance.now();
      }
    }
    function onWheel(e: WheelEvent) {
      const now = performance.now();
      if (now - lastWheelAt > WHEEL_GESTURE_GAP_MS) wheelGestureStart = now;
      lastWheelAt = now;
      if (!el || atEndSince === null || wheelGestureStart < atEndSince) return;
      if (e.ctrlKey || e.deltaY <= 0 || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      add(wheelPull(e, el.clientHeight));
    }
    function onTouchStart(e: TouchEvent) {
      const point = e.touches[0];
      const now = performance.now();
      const settled = atEndSince !== null && now - atEndSince >= TOUCH_ARRIVAL_GRACE_MS;
      touch =
        el && e.touches.length === 1 && point && isScrolledToEnd(el) && settled
          ? { x: point.clientX, y: point.clientY, at: now }
          : null;
      // A touch pull takes over from a wheel or key pull, whose reset must not cut it short.
      if (touch) window.clearTimeout(resetTimer.current);
    }
    function onTouchMove(e: TouchEvent) {
      const point = e.touches[0];
      if (!touch || !point) return;
      const dx = point.clientX - touch.x;
      const dy = touch.y - point.clientY;
      if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 10) {
        // Sideways: a swipe, which rates the article its own way. This drag can't read it.
        touch = null;
        set(0);
        return;
      }
      set(dy);
    }
    function onTouchEnd() {
      if (!touch) return;
      const held = performance.now() - touch.at;
      touch = null;
      if (pulledRef.current >= PULL_TO_READ && held >= TOUCH_MIN_PULL_MS) onReadRef.current();
      else set(0);
    }

    function onTouchCancel() {
      // The system took the touch (notification shade, back gesture): never a read.
      touch = null;
      set(0);
    }

    el.addEventListener("scroll", onScroll, { passive: true });
    el.addEventListener("wheel", onWheel, { passive: true });
    el.addEventListener("touchstart", onTouchStart, { passive: true });
    el.addEventListener("touchmove", onTouchMove, { passive: true });
    el.addEventListener("touchend", onTouchEnd);
    el.addEventListener("touchcancel", onTouchCancel);
    return () => {
      el.removeEventListener("scroll", onScroll);
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("touchend", onTouchEnd);
      el.removeEventListener("touchcancel", onTouchCancel);
      window.clearTimeout(resetTimer.current);
    };
  }, [scrollRef, set, add]);

  return { pulled, nudge };
}
