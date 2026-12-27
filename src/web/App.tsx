import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import { type ArticleList, articleLists, type SourceCounts } from "../shared/reader.ts";
import type { Source } from "../shared/sources.ts";
import { createHttpReaderClient } from "./httpReaderClient.ts";
import { createHttpSourcesClient } from "./httpSourcesClient.ts";
import { LogsView } from "./LogsView.tsx";
import { MenuButton, NavMenu } from "./NavMenu.tsx";
import { useNavigation, type View } from "./navigation.ts";
import { PreviewBanner, VersionLink } from "./PreviewBanner.tsx";
import { QualityView } from "./QualityView.tsx";
import { RatedListView } from "./RatedListView.tsx";
import { ReadingListView } from "./ReadingListView.tsx";
import { ReadingView } from "./ReadingView.tsx";
import { SourceFilter } from "./SourceFilter.tsx";
import { SourcesDialog } from "./SourcesDialog.tsx";

/** Wait this long before counting again, so quick swipes cost one request. */
const RECOUNT_DELAY_MS = 300;

const meSchema = z.object({ login: z.string() });

const client = createHttpReaderClient();
const sourcesClient = createHttpSourcesClient();

type Auth =
  | { state: "loading" }
  | { state: "signedOut" }
  | { state: "error" }
  | { state: "signedIn"; login: string; signOutFailed?: boolean };

async function fetchMe(): Promise<Auth> {
  try {
    const res = await fetch("/api/auth/me");
    if (res.status === 401) return { state: "signedOut" };
    const me = meSchema.safeParse(await res.json());
    return res.ok && me.success ? { state: "signedIn", login: me.data.login } : { state: "error" };
  } catch {
    return { state: "error" };
  }
}

export function App() {
  const [auth, setAuth] = useState<Auth>({ state: "loading" });
  const { nav, selectView, openArticle, replaceArticle, closeArticle } = useNavigation();
  const { view } = nav;
  const [menuOpen, setMenuOpen] = useState(false);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [sources, setSources] = useState<Source[]>([]);
  // Each view keeps its own filter while the app is open.
  const [filters, setFilters] = useState<Partial<Record<View, number | undefined>>>({});
  const [counts, setCounts] = useState<Partial<Record<ArticleList, SourceCounts | undefined>>>({});
  // Goes up when the open list's counts may have changed: a rating or undo has reached the
  // server, or a new filter loads the list anew, with articles that arrived since.
  const [recounts, setRecounts] = useState(0);
  const recount = useCallback(() => setRecounts((n) => n + 1), []);
  // Shared so the reading list waits for any in-flight feedback/undo before fetching.
  const outbox = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    fetchMe().then(setAuth);
  }, []);

  // A like in Explore adds a source, and undoing it takes it away again.
  const sourcesRequest = useRef(0);
  const reloadSources = useCallback(() => {
    sourcesRequest.current += 1;
    const request = sourcesRequest.current;
    sourcesClient.listSources().then(
      (loaded) => {
        // A like and its undo can overlap: only the latest answer counts.
        if (sourcesRequest.current === request) setSources(loaded);
      },
      (cause: unknown) => console.error(cause),
    );
  }, []);

  const signedIn = auth.state === "signedIn";
  // Loaded again when the sources dialog closes: it may have changed them.
  useEffect(() => {
    if (!signedIn || sourcesOpen) return;
    let cancelled = false;
    sourcesClient.listSources().then(
      (loaded) => {
        if (!cancelled) setSources(loaded);
      },
      // The lists work without the filter, and report a lost session themselves.
      (cause: unknown) => console.error(cause),
    );
    return () => {
      cancelled = true;
    };
  }, [signedIn, sourcesOpen]);

  const list = articleLists.find((name) => name === view);
  useEffect(() => {
    if (!signedIn || sourcesOpen || !list) return;
    let cancelled = false;
    const timer = window.setTimeout(
      () => {
        outbox.current
          .then(() => client.fetchSourceCounts(list))
          .then(
            (loaded) => {
              if (cancelled) return;
              setCounts((current) => ({ ...current, [list]: loaded }));
            },
            // The picker works without counts, and old ones would be wrong.
            (cause: unknown) => {
              console.error(cause);
              if (!cancelled) setCounts((current) => ({ ...current, [list]: undefined }));
            },
          );
      },
      recounts === 0 ? 0 : RECOUNT_DELAY_MS,
    );
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [signedIn, sourcesOpen, list, recounts]);

  async function signOut(login: string) {
    try {
      const res = await fetch("/api/auth/logout", { method: "POST" });
      // Only show the signed-out view once the server has cleared the session.
      if (res.ok) return setAuth({ state: "signedOut" });
    } catch {
      // Offline or unreachable: fall through and stay signed in.
    }
    setAuth({ state: "signedIn", login, signOutFailed: true });
  }

  if (auth.state === "signedIn") {
    const account = (
      <button
        type="button"
        onClick={() => signOut(auth.login)}
        className={`text-sm underline ${auth.signOutFailed ? "text-red-400" : "text-gray-500 hover:text-gray-300"}`}
      >
        {auth.signOutFailed ? "Sign-out failed. Try again." : `Sign out ${auth.login}`}
      </button>
    );
    const menuButton = <MenuButton open={menuOpen} onClick={() => setMenuOpen(true)} />;
    const filterFor = (of: ArticleList) => ({
      sourceId: filters[of],
      sourceFilter: (
        <SourceFilter
          // The queue leaves out disabled sources; the other lists keep their articles.
          sources={
            of === "queue" ? sources.filter((s) => s.enabled || s.id === filters[of]) : sources
          }
          value={filters[of]}
          counts={counts[of]}
          onChange={(sourceId) => {
            setFilters((current) => ({ ...current, [of]: sourceId }));
            recount();
          }}
        />
      ),
    });
    return (
      <>
        <div className={view === "queue" ? undefined : "hidden"}>
          <ReadingView
            client={client}
            {...filterFor("queue")}
            banner={<PreviewBanner />}
            menuButton={menuButton}
            active={view === "queue" && !sourcesOpen}
            outbox={outbox}
            onRatingSent={recount}
            selectedId={view === "queue" ? nav.articleId : null}
            onOpen={openArticle}
            onAdvance={replaceArticle}
            onClose={closeArticle}
          />
        </div>
        {view === "reading-list" && (
          <ReadingListView
            client={client}
            {...filterFor("reading-list")}
            banner={<PreviewBanner />}
            menuButton={menuButton}
            active={!sourcesOpen}
            selectedId={nav.articleId}
            onOpen={openArticle}
            onAdvance={replaceArticle}
            onClose={closeArticle}
            outbox={outbox}
            onRatingSent={recount}
          />
        )}
        {(view === "loved" || view === "history") && (
          <RatedListView
            key={view}
            client={client}
            loved={view === "loved"}
            {...filterFor(view)}
            banner={<PreviewBanner />}
            menuButton={menuButton}
            active={!sourcesOpen}
            selectedId={nav.articleId}
            onOpen={openArticle}
            onClose={closeArticle}
            outbox={outbox}
          />
        )}
        {view === "explore" && (
          <ReadingView
            client={client}
            list="explore"
            banner={<PreviewBanner />}
            menuButton={menuButton}
            active={!sourcesOpen}
            outbox={outbox}
            onRatingSent={reloadSources}
            selectedId={nav.articleId}
            onOpen={openArticle}
            onAdvance={replaceArticle}
            onClose={closeArticle}
          />
        )}
        {view === "quality" && <QualityView banner={<PreviewBanner />} menuButton={menuButton} />}
        {view === "logs" && <LogsView banner={<PreviewBanner />} menuButton={menuButton} />}
        <NavMenu
          open={menuOpen}
          view={view}
          onSelect={selectView}
          onOpenSources={() => setSourcesOpen(true)}
          onClose={() => setMenuOpen(false)}
          account={account}
        />
        <SourcesDialog open={sourcesOpen} onClose={() => setSourcesOpen(false)} />
      </>
    );
  }

  return (
    <div className="flex min-h-dvh flex-col">
      <PreviewBanner />
      <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col items-center justify-center p-6">
        <h1 className="text-2xl font-semibold">Reader</h1>
        {auth.state === "signedOut" && (
          // A plain link, not fetch: the OAuth flow is a sequence of top-level redirects.
          <a
            href="/api/auth/login"
            className="mt-6 rounded-md bg-gray-100 px-4 py-2 font-medium text-gray-900 hover:bg-white"
          >
            Sign in with GitHub
          </a>
        )}
        {auth.state === "error" && <p className="mt-2 text-red-400">Could not reach the server.</p>}
        <div className="mt-6">
          <VersionLink />
        </div>
      </main>
    </div>
  );
}
