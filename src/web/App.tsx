import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { ExploreView } from "./ExploreView.tsx";
import { createHttpReaderClient } from "./httpReaderClient.ts";
import { LogsView } from "./LogsView.tsx";
import { MenuButton, NavMenu } from "./NavMenu.tsx";
import { useNavigation } from "./navigation.ts";
import { PreviewBanner, VersionLink } from "./PreviewBanner.tsx";
import { RatedListView } from "./RatedListView.tsx";
import { ReadingListView } from "./ReadingListView.tsx";
import { ReadingView } from "./ReadingView.tsx";
import { SourcesDialog } from "./SourcesDialog.tsx";

const meSchema = z.object({ login: z.string() });

const client = createHttpReaderClient();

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
  // Shared so the reading list waits for any in-flight feedback/undo before fetching.
  const outbox = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    fetchMe().then(setAuth);
  }, []);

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
    return (
      <>
        <div className={view === "queue" ? undefined : "hidden"}>
          <ReadingView
            client={client}
            banner={<PreviewBanner />}
            menuButton={menuButton}
            active={view === "queue" && !sourcesOpen}
            outbox={outbox}
            selectedId={view === "queue" ? nav.articleId : null}
            onOpen={openArticle}
            onAdvance={replaceArticle}
            onClose={closeArticle}
          />
        </div>
        {view === "reading-list" && (
          <ReadingListView
            client={client}
            banner={<PreviewBanner />}
            menuButton={menuButton}
            active={!sourcesOpen}
            selectedId={nav.articleId}
            onOpen={openArticle}
            onAdvance={replaceArticle}
            onClose={closeArticle}
            outbox={outbox}
          />
        )}
        {(view === "loved" || view === "history") && (
          <RatedListView
            key={view}
            client={client}
            loved={view === "loved"}
            banner={<PreviewBanner />}
            menuButton={menuButton}
            active={!sourcesOpen}
            selectedId={nav.articleId}
            onOpen={openArticle}
            onClose={closeArticle}
            outbox={outbox}
          />
        )}
        {view === "explore" && <ExploreView banner={<PreviewBanner />} menuButton={menuButton} />}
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
