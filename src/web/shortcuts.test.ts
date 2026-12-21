import { describe, expect, it } from "vitest";
import { ariaKeysFor, keyLabel, shortcutFor } from "./shortcuts.ts";

const press = (key: string, modifiers: Partial<Record<"shiftKey" | "ctrlKey", boolean>> = {}) =>
  shortcutFor({
    key,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    ...modifiers,
  });

describe("shortcutFor", () => {
  it("likes with → or l", () => {
    expect(press("ArrowRight")).toEqual({ kind: "rate", gesture: "swipeRight" });
    expect(press("l")).toEqual({ kind: "rate", gesture: "swipeRight" });
  });

  it("dislikes with ← or h", () => {
    expect(press("ArrowLeft")).toEqual({ kind: "rate", gesture: "swipeLeft" });
    expect(press("h")).toEqual({ kind: "rate", gesture: "swipeLeft" });
  });

  it("loves with Shift+L, and only with Shift", () => {
    expect(press("L", { shiftKey: true })).toEqual({ kind: "love" });
    expect(press("L")).toBeNull();
    expect(ariaKeysFor("love")).toBe("Shift+L");
  });

  it("scrolls a bit with j and k, and a page with space", () => {
    expect(press("j")).toEqual({ kind: "scroll", pages: 1 / 3 });
    expect(press("k")).toEqual({ kind: "scroll", pages: -1 / 3 });
    expect(press(" ")).toEqual({ kind: "scroll", pages: 0.9 });
    expect(press(" ", { shiftKey: true })).toEqual({ kind: "scroll", pages: -0.9 });
  });

  it("undoes with u", () => {
    expect(press("u")).toEqual({ kind: "undo" });
  });

  it("opens the help with ?", () => {
    expect(press("?", { shiftKey: true })).toEqual({ kind: "help" });
  });

  it("leaves other keys and browser shortcuts alone", () => {
    expect(press("x")).toBeNull();
    expect(press("L")).toBeNull();
    expect(press("l", { ctrlKey: true })).toBeNull();
  });
});

describe("ariaKeysFor", () => {
  it("lists the keys for each rating", () => {
    expect(ariaKeysFor("swipeRight")).toBe("ArrowRight l");
    expect(ariaKeysFor("swipeLeft")).toBe("ArrowLeft h");
  });
});

describe("keyLabel", () => {
  it("shows arrows and space the way people read them", () => {
    expect(keyLabel({ key: "ArrowRight" })).toBe("→");
    expect(keyLabel({ key: " ", shift: true })).toBe("Shift + Space");
    expect(keyLabel({ key: "j" })).toBe("j");
  });
});
