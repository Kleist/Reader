import { useEffect, useState } from "react";
import { z } from "zod";

const meSchema = z.object({ login: z.string() });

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
      {auth.state === "signedIn" && (
        <>
          <p className="mt-2 text-gray-400">Nothing to read yet.</p>
          <button
            type="button"
            onClick={() => signOut(auth.login)}
            className="mt-6 text-sm text-gray-500 underline hover:text-gray-300"
          >
            Sign out {auth.login}
          </button>
          {auth.signOutFailed && <p className="mt-2 text-red-400">Sign-out failed. Try again.</p>}
        </>
      )}
    </main>
  );
}
