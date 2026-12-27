import { type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import {
  type ArticleCard,
  type ArticleHeadline,
  HISTORY_LIMIT,
  type ReaderClient,
  SignedOutError,
} from "../shared/reader.ts";
import { ArticleRow } from "./ArticleRow.tsx";
import { ArticleView } from "./ArticleView.tsx";
import { VersionLink } from "./PreviewBanner.tsx";
import { isForOtherUse } from "./shortcuts.ts";

type Props = {
  client: ReaderClient;
  /** Only loved articles, rather than every rated one. */
  loved: boolean;
  /** Optional banner rendered above the header, such as the PR preview indicator. */
  banner?: ReactNode;
  /** Burger menu button, shown in the header. */
  menuButton?: ReactNode;
  /** Whether keyboard shortcuts are active (false while a dialog covers this view). */
  active?: boolean;
  /** Show only this source's articles; undefined for all. */
  sourceId?: number | undefined;
  /** Control that chooses the source, shown next to the list's heading. */
  sourceFilter?: ReactNode;
  /** The article opened from the list, or null to show the list. */
  selectedId: number | null;
  /** Opens an article from the list. */
  onOpen: (articleId: number) => void;
  /** Back from the open article to the list. */
  onClose: () => void;
  /** Pending feedback/undo writes to settle before fetching the list. */
  outbox?: RefObject<Promise<void>>;
};

type Problem = { message: string; signIn?: boolean };

function problemFrom(cause: unknown, fallback: string): Problem {
  console.error(cause);
  return cause instanceof SignedOutError
    ? { message: "You have been signed out.", signIn: true }
    : { message: fallback };
}

/**
 * Articles already rated, most recently rated first, each with its rating:
 * every one (History) or only the loved ones (Loved). Opened articles are
 * for reading again; they are not rated here.
 */
export function RatedListView({
  client,
  loved,
  banner,
  menuButton,
  active = true,
  selectedId,
  onOpen,
  onClose,
  outbox,
  sourceId,
  sourceFilter,
}: Props) {
  const title = loved ? "Loved" : "History";
  const [articles, setArticles] = useState<ArticleHeadline[] | null>(null);
  const [opened, setOpened] = useState<ArticleCard | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const rowButtons = useRef(new Map<number, HTMLButtonElement>());
  const backButtonRef = useRef<HTMLButtonElement>(null);
  const lastOpenedId = useRef<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    setArticles(null);
    setProblem(null);
    (outbox?.current ?? Promise.resolve())
      .then(() => client.fetchHistory({ loved, sourceId }))
      .then(
        (rows) => {
          if (!cancelled) setArticles(rows);
        },
        (cause: unknown) => {
          if (!cancelled) setProblem(problemFrom(cause, `Could not load ${title.toLowerCase()}.`));
        },
      );
    return () => {
      cancelled = true;
    };
  }, [client, loved, outbox, sourceId, title]);

  useEffect(() => {
    if (selectedId === null) {
      setOpened(null);
      return;
    }
    let cancelled = false;
    client.fetchArticle(selectedId).then(
      (card) => {
        if (!cancelled) setOpened(card);
      },
      (cause: unknown) => {
        if (cancelled) return;
        setProblem(problemFrom(cause, "Could not load that article."));
        onClose();
      },
    );
    return () => {
      cancelled = true;
    };
  }, [client, selectedId, onClose]);

  const showCard = selectedId !== null;

  useEffect(() => {
    if (showCard) {
      backButtonRef.current?.focus();
    } else if (lastOpenedId.current !== null) {
      rowButtons.current.get(lastOpenedId.current)?.focus();
    }
  }, [showCard]);

  useEffect(() => {
    if (!active || !showCard) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== "Escape" || e.defaultPrevented || isForOtherUse(e.target)) return;
      e.preventDefault();
      onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, showCard, onClose]);

  return (
    <div className="flex h-dvh flex-col overflow-hidden">
      {banner}
      <header className="flex items-center justify-between border-b border-gray-800 px-4 py-2">
        <div className="flex items-center gap-2">
          {menuButton}
          {showCard ? (
            <>
              <h1 className="sr-only">Reader</h1>
              <button
                ref={backButtonRef}
                type="button"
                onClick={onClose}
                className="rounded-md px-2 py-1 text-sm font-medium text-gray-200 hover:bg-gray-800 hover:text-white"
              >
                <span aria-hidden="true">←</span> {title}
              </button>
            </>
          ) : (
            <div className="flex items-baseline gap-2">
              <h1 className="text-lg font-semibold">Reader</h1>
              <VersionLink />
            </div>
          )}
        </div>
        {articles && (
          <span className="text-sm text-gray-400">
            {articles.length === HISTORY_LIMIT ? "Latest " : ""}
            {articles.length} {loved ? "loved" : "rated"}
          </span>
        )}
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
      {/* Pulling down refreshes the page from the list, but not from an open article. */}
      <main
        className={`flex-1 overflow-y-auto ${showCard ? "overscroll-contain" : "overscroll-x-contain"}`}
      >
        {showCard ? (
          opened?.id === selectedId ? (
            <article aria-label={opened.title}>
              <ArticleView article={opened} showRating />
            </article>
          ) : (
            <p className="p-6 text-center text-gray-400">Loading…</p>
          )
        ) : (
          <div className="mx-auto max-w-2xl px-4 py-6">
            <div className="flex items-center justify-between gap-4">
              <h2 className="text-xl font-semibold text-gray-50">{title}</h2>
              {sourceFilter}
            </div>
            {articles === null ? (
              !problem && <p className="mt-6 text-gray-400">Loading…</p>
            ) : articles.length === 0 ? (
              <p className="mt-10 text-center text-gray-400">
                {loved ? "Nothing loved" : "Nothing rated"}
                {sourceId === undefined ? " yet." : " from this source."}
              </p>
            ) : (
              <ul className="mt-4 divide-y divide-gray-800 border-t border-gray-800">
                {articles.map((article) => (
                  <ArticleRow
                    key={article.id}
                    article={article}
                    showRating
                    onOpen={(row) => {
                      lastOpenedId.current = row.id;
                      setProblem(null);
                      onOpen(row.id);
                    }}
                    buttonRef={(el) => {
                      if (el) rowButtons.current.set(article.id, el);
                      else rowButtons.current.delete(article.id);
                    }}
                  />
                ))}
              </ul>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
