import { type ReactNode, type RefObject, useEffect, useState } from "react";
import { type ArticleHeadline, type ReaderClient, SignedOutError } from "../shared/reader.ts";
import { formatDate } from "./ArticleView.tsx";
import { VersionLink } from "./PreviewBanner.tsx";
import { webUrl } from "./url.ts";

type Props = {
  client: ReaderClient;
  /** Account controls, shown in the header. */
  account: ReactNode;
  /** Optional banner rendered above the header, such as the PR preview indicator. */
  banner?: ReactNode;
  /** Burger menu button, shown in the header. */
  menuButton?: ReactNode;
  /** Pending feedback/undo writes to settle before fetching the reading list. */
  outbox?: RefObject<Promise<void>>;
};

type Problem = { message: string; signIn?: boolean };

function problemFrom(cause: unknown): Problem {
  console.error(cause);
  return cause instanceof SignedOutError
    ? { message: "You have been signed out.", signIn: true }
    : { message: "Could not load your reading list." };
}

/** Headlines of all articles marked for read later, most likely interesting first. */
export function ReadingListView({ client, account, banner, menuButton, outbox }: Props) {
  const [articles, setArticles] = useState<ArticleHeadline[] | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);

  useEffect(() => {
    let active = true;
    const ready = outbox?.current ?? Promise.resolve();
    ready
      .then(() => client.fetchReadingList())
      .then(
        (rows) => {
          if (active) setArticles(rows);
        },
        (cause: unknown) => {
          if (active) setProblem(problemFrom(cause));
        },
      );
    return () => {
      active = false;
    };
  }, [client, outbox]);

  return (
    <div className="flex h-dvh flex-col overflow-hidden">
      {banner}
      <header className="flex items-center justify-between border-b border-gray-800 px-4 py-2">
        <div className="flex items-center gap-2">
          {menuButton}
          <div className="flex items-baseline gap-2">
            <h1 className="text-lg font-semibold">Reader</h1>
            <VersionLink />
          </div>
        </div>
        <div className="flex items-center gap-4">
          {articles && <span className="text-sm text-gray-400">{articles.length} saved</span>}
          {account}
        </div>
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
      <main className="flex-1 overflow-y-auto overscroll-contain">
        <div className="mx-auto max-w-2xl px-4 py-6">
          <h2 className="text-xl font-semibold text-gray-50">Reading list</h2>
          {articles === null ? (
            !problem && <p className="mt-6 text-gray-400">Loading…</p>
          ) : articles.length === 0 ? (
            <div className="mt-10 text-center">
              <p className="text-lg font-medium text-gray-200">Nothing saved yet</p>
              <p className="mt-2 text-sm text-gray-400">
                Swipe right on an article to save it for later.
              </p>
            </div>
          ) : (
            <ul className="mt-4 divide-y divide-gray-800 border-t border-gray-800">
              {articles.map((article) => {
                const href = webUrl(article.url);
                const date = article.publishedAt ? formatDate(article.publishedAt) : null;
                return (
                  <li key={article.id} className="py-3.5">
                    {href ? (
                      <a
                        href={href}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="block text-base leading-snug font-medium text-gray-100 hover:text-sky-300"
                      >
                        {article.title}
                      </a>
                    ) : (
                      <span className="block text-base leading-snug font-medium text-gray-100">
                        {article.title}
                      </span>
                    )}
                    <p className="mt-1 text-xs text-gray-400">
                      <span className="font-medium text-sky-400">{article.sourceTitle}</span>
                      {article.author && ` · ${article.author}`}
                      {date && (
                        <>
                          {" · "}
                          <time dateTime={article.publishedAt ?? undefined}>{date}</time>
                        </>
                      )}
                    </p>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </main>
    </div>
  );
}
