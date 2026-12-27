import { type ReactNode, useEffect, useState } from "react";
import { type Ordering, type Quality, qualitySchema } from "../shared/quality.ts";
import { VersionLink } from "./PreviewBanner.tsx";
import { matchStyle } from "./RatingBadge.tsx";

type Props = {
  /** Optional banner rendered above the header, such as the PR preview indicator. */
  banner?: ReactNode;
  /** Burger menu button, shown in the header. */
  menuButton?: ReactNode;
};

type State =
  | { state: "loading" }
  | { state: "failed"; signIn: boolean }
  | { state: "loaded"; quality: Quality };

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

const percent = (share: number) => `${Math.round(share * 100)}%`;

function Rate({ ordering }: { ordering: Ordering }) {
  return (
    <>
      {percent(ordering.rate)}{" "}
      <span className="text-sm font-normal text-gray-400">
        ± {Math.round(ordering.margin * 100)}
      </span>
    </>
  );
}

function Results({ quality }: { quality: Quality }) {
  const { total, liked, ordering, bands, periods } = quality;
  if (total === 0) {
    return (
      <p className="mt-6 text-gray-400">
        Nothing to measure yet. It takes ratings given after the model was first trained.
      </p>
    );
  }
  return (
    <>
      <section className="mt-6">
        <h3 className="font-medium text-gray-200">Likes above dislikes</h3>
        {ordering ? (
          <p data-testid="ordering" className="mt-1 text-4xl font-semibold text-gray-50">
            <Rate ordering={ordering} />
          </p>
        ) : (
          <p data-testid="ordering" className="mt-1 text-gray-400">
            Too few likes or dislikes to tell yet.
          </p>
        )}
        <p className="mt-2 text-sm text-gray-400">
          How often something you liked had a higher match than something you disliked. 50% is a
          coin toss, 100% is perfect.
        </p>
        <p className="mt-1 text-sm text-gray-400">
          From {total} rated cards, {liked} of them liked, each scored by the model from before you
          rated it.
        </p>
      </section>
      <section className="mt-8">
        <h3 className="font-medium text-gray-200">What you liked at each match</h3>
        <p className="mt-1 text-sm text-gray-400">
          A good model has long bars at the top and short ones at the bottom.
        </p>
        <ul className="mt-3 space-y-2 text-sm">
          {bands.map((band, i) => (
            <li key={band.from} className="flex items-center gap-3">
              <span
                className={`w-20 shrink-0 rounded-full border px-2 py-px text-center text-xs font-medium ${matchStyle(band.from)}`}
              >
                {band.from}–{i === 0 ? 100 : (bands[i - 1]?.from ?? 100) - 1}%
              </span>
              <span aria-hidden="true" className="h-2 flex-1 rounded-full bg-gray-800">
                <span
                  className="block h-full rounded-full bg-gray-400"
                  style={{ width: band.total === 0 ? 0 : percent(band.liked / band.total) }}
                />
              </span>
              <span className="w-36 shrink-0 text-right text-gray-300 tabular-nums">
                {band.total === 0
                  ? "none rated"
                  : `${percent(band.liked / band.total)} liked (${band.liked}/${band.total})`}
              </span>
            </li>
          ))}
        </ul>
      </section>
      {periods.length > 1 && (
        <section className="mt-8">
          <h3 className="font-medium text-gray-200">Over time</h3>
          <p className="mt-1 text-sm text-gray-400">
            Likes above dislikes for every {periods[0]?.total} cards, newest first.
          </p>
          <ol className="mt-3 divide-y divide-gray-800 border-t border-gray-800 text-sm">
            {periods.map((period) => (
              <li key={period.to} className="flex justify-between gap-3 py-2">
                <span className="text-gray-400">
                  {dateFormat.formatRange(new Date(period.from), new Date(period.to))}
                </span>
                <span className="text-gray-100 tabular-nums">
                  {period.ordering ? <Rate ordering={period.ordering} /> : "too few to tell"}
                </span>
              </li>
            ))}
          </ol>
        </section>
      )}
    </>
  );
}

/** How well the match scores predicted the owner's own ratings. */
export function QualityView({ banner, menuButton }: Props) {
  const [state, setState] = useState<State>({ state: "loading" });

  useEffect(() => {
    let cancelled = false;
    async function load(): Promise<State> {
      try {
        const res = await fetch("/api/quality");
        if (!res.ok) return { state: "failed", signIn: res.status === 401 };
        return { state: "loaded", quality: qualitySchema.parse(await res.json()) };
      } catch (cause) {
        console.error(cause);
        return { state: "failed", signIn: false };
      }
    }
    load().then((loaded) => {
      if (!cancelled) setState(loaded);
    });
    return () => {
      cancelled = true;
    };
  }, []);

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
      {state.state === "failed" && (
        <p role="alert" className="bg-red-950 px-4 py-2 text-sm text-red-200">
          {state.signIn ? "You have been signed out." : "Could not load the match quality."}{" "}
          {state.signIn && (
            // A plain link, not fetch: the OAuth flow is a sequence of top-level redirects.
            <a href="/api/auth/login" className="font-medium underline">
              Sign in again
            </a>
          )}
        </p>
      )}
      <main className="flex-1 overflow-y-auto overscroll-contain">
        <div className="mx-auto max-w-2xl px-4 py-6">
          <h2 className="text-xl font-semibold text-gray-50">Match quality</h2>
          {state.state === "loading" && <p className="mt-6 text-gray-400">Loading…</p>}
          {state.state === "loaded" && <Results quality={state.quality} />}
        </div>
      </main>
    </div>
  );
}
