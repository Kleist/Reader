import { useEffect, useState } from "react";
import { z } from "zod";
import { createMemoryReaderClient } from "../shared/reader.ts";
import { ReadingView } from "./ReadingView.tsx";
import { syntheticArticles } from "./syntheticArticles.ts";

const meSchema = z.object({ login: z.string() });

// Synthetic articles until the API has authenticated endpoints for the queue.
const { client } = createMemoryReaderClient(syntheticArticles);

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
    return (
      <ReadingView
        client={client}
        account={
          <button
            type="button"
            onClick={() => signOut(auth.login)}
            className={`text-sm underline ${auth.signOutFailed ? "text-red-400" : "text-gray-500 hover:text-gray-300"}`}
          >
            {auth.signOutFailed ? "Sign-out failed. Try again." : `Sign out ${auth.login}`}
          </button>
        }
      />
    );
  }

  return (
    <main className="mx-auto flex min-h-dvh max-w-2xl flex-col items-center justify-center p-6">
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
    </main>
  );
}
