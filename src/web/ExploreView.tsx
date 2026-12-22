import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import {
  exploreResponseSchema,
  type Suggestion,
  type SuggestionReason,
  suggestionReasons,
} from "../shared/explore.ts";
import { SignedOutError } from "../shared/reader.ts";
import { VersionLink } from "./PreviewBanner.tsx";
import { webUrl } from "./url.ts";

type Props = {
  /** Optional banner rendered above the header, such as the PR preview indicator. */
  banner?: ReactNode;
  /** Burger menu button, shown in the header. */
  menuButton?: ReactNode;
  /** Called once a site has become a source, so lists of sources can be refreshed. */
  onFollowed: () => void;
};

const sections: Record<SuggestionReason, { heading: string; about: string }> = {
  random: {
    heading: "Somewhere new",
    about: "Personal sites picked at random. Your ratings play no part.",
  },
  liked: { heading: "Linked from what you liked", about: "Sites your liked articles point to." },
  hackernews: {
    heading: "Seen on Hacker News",
    about: "Sites behind stories in your Hacker News.",
  },
};

async function request(path: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(path, init);
  if (res.status === 401) throw new SignedOutError();
  if (!res.ok) throw new Error(`${path} failed: ${res.status}`);
  return res;
}

/** Sites the owner does not follow yet, each with a way to start following it. */
export function ExploreView({ banner, menuButton, onFollowed }: Props) {
  const [suggestions, setSuggestions] = useState<Suggestion[] | null>(null);
  /** Followed since the view opened: they stay listed, so nothing moves under a finger. */
  const [followed, setFollowed] = useState<ReadonlySet<number>>(new Set());
  const [busyId, setBusyId] = useState<number | null>(null);
  /** Read out by screen readers after a decision. */
  const [announcement, setAnnouncement] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const [error, setError] = useState<{ message: string; signIn: boolean } | null>(null);

  const fail = useCallback((cause: unknown, message: string) => {
    console.error(cause);
    const signIn = cause instanceof SignedOutError;
    setError({ message: signIn ? "You have been signed out." : message, signIn });
  }, []);

  useEffect(() => {
    let current = true;
    request("/api/explore")
      .then(async (res) => exploreResponseSchema.parse(await res.json()))
      .then(
        (body) => current && setSuggestions(body.suggestions),
        (cause: unknown) => current && fail(cause, "Could not load suggestions."),
      );
    return () => {
      current = false;
    };
  }, [fail]);

  async function decide(
    { id, title }: Suggestion,
    action: "follow" | "dismiss",
    card: HTMLElement | null,
  ) {
    setBusyId(id);
    setError(null);
    try {
      await request(`/api/explore/${id}/${action}`, { method: "POST" });
      // The pressed button goes away, so the keyboard focus needs somewhere to go.
      const next = action === "follow" ? card : (card?.nextElementSibling ?? heading.current);
      if (next instanceof HTMLElement) next.focus({ preventScroll: true });
      if (action === "follow") {
        setFollowed((prev) => new Set(prev).add(id));
        setAnnouncement(`Following ${title}.`);
        onFollowed();
      } else {
        setSuggestions((prev) => prev?.filter((item) => item.id !== id) ?? null);
        setAnnouncement(`${title} hidden.`);
      }
    } catch (cause) {
      fail(cause, action === "follow" ? `Could not follow ${title}.` : `Could not hide ${title}.`);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="flex h-dvh flex-col overflow-hidden">
      {banner}
      <header className="flex items-center gap-2 border-b border-gray-800 px-4 py-2">
        {menuButton}
        <div className="flex items-baseline gap-2">
          <h1 className="text-lg font-semibold">Reader</h1>
          <VersionLink />
        </div>
      </header>
      {error && (
        <p role="alert" className="bg-red-950 px-4 py-2 text-sm text-red-200">
          {error.message}{" "}
          {error.signIn && (
            // A plain link, not fetch: the OAuth flow is a sequence of top-level redirects.
            <a href="/api/auth/login" className="font-medium underline">
              Sign in again
            </a>
          )}
        </p>
      )}
      <main className="flex-1 overflow-y-auto overscroll-contain">
        <div className="mx-auto max-w-2xl px-4 py-6">
          <h2
            ref={heading}
            tabIndex={-1}
            className="text-xl font-semibold text-gray-50 outline-none"
          >
            Explore
          </h2>
          <p role="status" className="sr-only">
            {announcement}
          </p>
          {suggestions === null && !error && <p className="mt-6 text-gray-400">Loading…</p>}
          {suggestions?.length === 0 && (
            <p className="mt-6 text-gray-400">
              Nothing to suggest right now. Reader looks for new sites each time it fetches your
              sources.
            </p>
          )}
          {suggestionReasons.map((reason) => {
            const items = suggestions?.filter((item) => item.reason === reason) ?? [];
            if (items.length === 0) return null;
            const { heading, about } = sections[reason];
            return (
              <section key={reason} aria-label={heading} className="mt-6">
                <h3 className="font-medium text-gray-200">{heading}</h3>
                <p className="mt-0.5 text-xs text-gray-400">{about}</p>
                <ul className="mt-3 space-y-3">
                  {items.map((item) => (
                    <SuggestionCard
                      key={item.id}
                      suggestion={item}
                      followed={followed.has(item.id)}
                      busy={busyId !== null}
                      onDecide={(action, card) => decide(item, action, card)}
                    />
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      </main>
    </div>
  );
}

function SuggestionCard({
  suggestion: { homeUrl, title, viaTitle, latest },
  followed,
  busy,
  onDecide,
}: {
  suggestion: Suggestion;
  followed: boolean;
  busy: boolean;
  onDecide: (action: "follow" | "dismiss", card: HTMLElement | null) => void;
}) {
  const card = useRef<HTMLLIElement>(null);
  const home = webUrl(homeUrl);
  return (
    <li
      ref={card}
      tabIndex={-1}
      className="outline-none rounded-lg border border-gray-800 bg-gray-900 p-4"
    >
      <h4 className="font-semibold break-words text-gray-50">{title}</h4>
      {home && (
        <a
          href={home}
          target="_blank"
          rel="noreferrer"
          className="text-xs break-all text-sky-400 hover:underline"
        >
          {new URL(home).hostname}
        </a>
      )}
      {viaTitle && <p className="mt-1 text-xs text-gray-400">Via “{viaTitle}”</p>}
      <ul aria-label={`Latest from ${title}`} className="mt-3 space-y-2 text-sm">
        {latest.map((article) => {
          const href = webUrl(article.url);
          return (
            <li key={`${article.url} ${article.title}`} className="break-words text-gray-300">
              {href ? (
                <a href={href} target="_blank" rel="noreferrer" className="hover:underline">
                  {article.title}
                </a>
              ) : (
                article.title
              )}
            </li>
          );
        })}
      </ul>
      {followed ? (
        <p className="mt-4 py-1.5 text-sm text-emerald-300">
          Following. Its articles join your queue at the next fetch.
        </p>
      ) : (
        <div className="mt-4 flex gap-2">
          <button
            type="button"
            disabled={busy}
            aria-label={`Follow ${title}`}
            onClick={() => onDecide("follow", card.current)}
            className="rounded bg-sky-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-sky-500 disabled:opacity-50"
          >
            Follow
          </button>
          <button
            type="button"
            disabled={busy}
            aria-label={`Not interested in ${title}`}
            onClick={() => onDecide("dismiss", card.current)}
            className="rounded border border-gray-700 px-4 py-1.5 text-sm text-gray-300 hover:bg-gray-800 disabled:opacity-50"
          >
            Not interested
          </button>
        </div>
      )}
    </li>
  );
}
