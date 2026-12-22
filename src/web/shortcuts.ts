import type { SwipeGesture } from "./gestures.ts";

/** What a desktop keyboard shortcut in the reading view does. */
export type Shortcut =
  | { kind: "rate"; gesture: SwipeGesture }
  | { kind: "love" }
  | { kind: "scroll"; pages: number }
  | { kind: "undo" }
  | { kind: "help" };

type Key = Pick<KeyboardEvent, "key" | "shiftKey" | "ctrlKey" | "metaKey" | "altKey">;

/** One key, as `KeyboardEvent.key`. `shift` limits it to one Shift state; unset means either. */
export type KeySpec = { key: string; shift?: boolean };

export type ShortcutEntry = { keys: readonly KeySpec[]; description: string; action: Shortcut };

const LINE = 1 / 3;
const PAGE = 0.9;

/**
 * Every shortcut, in the order the help lists them. Change a key here and
 * the handler, the help and the button hints all follow.
 */
export const shortcutList: readonly ShortcutEntry[] = [
  {
    keys: [{ key: "ArrowRight" }, { key: "l" }],
    description: "Like and save for later",
    action: { kind: "rate", gesture: "swipeRight" },
  },
  {
    keys: [{ key: "ArrowLeft" }, { key: "h" }],
    description: "Don't like",
    action: { kind: "rate", gesture: "swipeLeft" },
  },
  {
    keys: [{ key: "L", shift: true }],
    description: "Love it: the very best",
    action: { kind: "love" },
  },
  {
    keys: [{ key: "j" }],
    description: "Scroll down a little",
    action: { kind: "scroll", pages: LINE },
  },
  {
    keys: [{ key: "k" }],
    description: "Scroll up a little",
    action: { kind: "scroll", pages: -LINE },
  },
  {
    keys: [{ key: " ", shift: false }],
    description: "Scroll down a page",
    action: { kind: "scroll", pages: PAGE },
  },
  {
    keys: [{ key: " ", shift: true }],
    description: "Scroll up a page",
    action: { kind: "scroll", pages: -PAGE },
  },
  { keys: [{ key: "u" }], description: "Undo the last rating", action: { kind: "undo" } },
  { keys: [{ key: "?" }], description: "Show or hide this help", action: { kind: "help" } },
];

/** Whether a key press is typing rather than a shortcut, or belongs to an open dialog. */
export function isForOtherUse(target: EventTarget | null): boolean {
  // Any open dialog, wherever focus is: clicking a dialog's text moves focus to <body>.
  if (isDialogOpen()) return true;
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      ["INPUT", "TEXTAREA", "SELECT", "SUMMARY"].includes(target.tagName))
  );
}

export function isDialogOpen(): boolean {
  return document.querySelector("dialog[open]") !== null;
}

const matches = (spec: KeySpec, event: Key) =>
  spec.key === event.key && (spec.shift === undefined || spec.shift === event.shiftKey);

/** The shortcut a key press means, or null to leave it to the browser. */
export function shortcutFor(event: Key): Shortcut | null {
  if (event.ctrlKey || event.metaKey || event.altKey) return null;
  const entry = shortcutList.find(({ keys }) => keys.some((spec) => matches(spec, event)));
  return entry?.action ?? null;
}

/** The keys that trigger a gesture, as `aria-keyshortcuts` wants them. */
export function ariaKeysFor(gesture: SwipeGesture | "love"): string {
  const entry = shortcutList.find(({ action }) =>
    gesture === "love"
      ? action.kind === "love"
      : action.kind === "rate" && action.gesture === gesture,
  );
  return (entry?.keys ?? [])
    .map(({ key, shift }) => (shift ? `Shift+${ariaKey(key)}` : ariaKey(key)))
    .join(" ");
}

function ariaKey(key: string): string {
  return key === " " ? "Space" : key;
}

/** How a key is shown to people: "→" rather than "ArrowRight". */
export function keyLabel({ key, shift }: KeySpec): string {
  const names: Record<string, string> = {
    ArrowRight: "→",
    ArrowLeft: "←",
    ArrowUp: "↑",
    ArrowDown: "↓",
    " ": "Space",
    Escape: "Esc",
  };
  const name = names[key] ?? key;
  return shift ? `Shift + ${name}` : name;
}
