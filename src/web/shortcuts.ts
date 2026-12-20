import type { SwipeGesture } from "./gestures.ts";

/** Desktop keyboard shortcuts for the reading view. */
export type Shortcut = { kind: "rate"; gesture: SwipeGesture } | { kind: "scroll"; pages: number };

type Key = Pick<KeyboardEvent, "key" | "shiftKey" | "ctrlKey" | "metaKey" | "altKey">;

const LINE = 1 / 3;
const PAGE = 0.9;

/** The shortcut a key press means, or null to leave it to the browser. */
export function shortcutFor(event: Key): Shortcut | null {
  if (event.ctrlKey || event.metaKey || event.altKey) return null;
  switch (event.key) {
    case "ArrowRight":
    case "l":
      return { kind: "rate", gesture: "swipeRight" };
    case "ArrowLeft":
    case "h":
      return { kind: "rate", gesture: "swipeLeft" };
    case "j":
      return { kind: "scroll", pages: LINE };
    case "k":
      return { kind: "scroll", pages: -LINE };
    case " ":
      return { kind: "scroll", pages: event.shiftKey ? -PAGE : PAGE };
    default:
      return null;
  }
}
