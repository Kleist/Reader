import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";

export const views = [
  "queue",
  "reading-list",
  "loved",
  "history",
  "explore",
  "quality",
  "logs",
] as const;
export type View = (typeof views)[number];

/**
 * Where the app is: a view, and the article opened from its list, if any.
 * Kept in the browser history, so Back (the browser's, or Android's) goes
 * from an article to its list, and from one menu view to the one before.
 */
const navSchema = z.object({
  view: z.enum(views),
  articleId: z.number().int().positive().nullable(),
  /** Whether this entry was pushed on top of its list, so Back returns to it. */
  fromList: z.boolean().optional(),
});
export type Nav = z.infer<typeof navSchema>;

const home: Nav = { view: "queue", articleId: null };

function current(): Nav {
  const parsed = navSchema.safeParse(window.history.state);
  return parsed.success ? parsed.data : home;
}

export function useNavigation() {
  const [nav, setNav] = useState<Nav>(current);
  // Set while a history.back() is on its way, so a second call can't go back twice.
  const goingBack = useRef(false);

  useEffect(() => {
    if (!navSchema.safeParse(window.history.state).success) {
      window.history.replaceState(home, "");
    }
    const onPopState = () => {
      goingBack.current = false;
      setNav(current());
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const back = useCallback(() => {
    if (goingBack.current) return;
    goingBack.current = true;
    window.history.back();
  }, []);

  const go = useCallback((next: Nav, mode: "push" | "replace") => {
    if (goingBack.current) return;
    if (mode === "push") window.history.pushState(next, "");
    else window.history.replaceState(next, "");
    setNav(next);
  }, []);

  /** Shows a view's list, from the menu. */
  const selectView = useCallback(
    (view: View) => {
      const now = current();
      if (now.view === view && now.articleId === null) return;
      go({ view, articleId: null }, "push");
    },
    [go],
  );

  /** Opens an article from the current list. */
  const openArticle = useCallback(
    (articleId: number) => go({ view: current().view, articleId, fromList: true }, "push"),
    [go],
  );

  /**
   * Shows another article in place of the open one (the next after a rating),
   * or the list when there is none. Back still returns to the list.
   */
  const replaceArticle = useCallback(
    (articleId: number | null) => {
      const now = current();
      if (now.articleId === articleId) return;
      if (articleId === null) {
        // The list is the entry below: go back to it rather than stack a copy.
        if (now.fromList) back();
        else go({ view: now.view, articleId: null }, "replace");
        return;
      }
      go({ view: now.view, articleId, fromList: now.fromList }, "replace");
    },
    [go, back],
  );

  /** Back from an article to its list. */
  const closeArticle = useCallback(() => {
    const now = current();
    if (now.articleId === null) return;
    if (now.fromList) back();
    else go({ view: now.view, articleId: null }, "replace");
  }, [go, back]);

  return { nav, selectView, openArticle, replaceArticle, closeArticle };
}
