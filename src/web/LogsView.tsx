import { type ReactNode, useCallback, useEffect, useState } from "react";
import { type LogEntry, logsResponseSchema } from "../shared/logs.ts";
import { VersionLink } from "./PreviewBanner.tsx";

type Props = {
  /** Optional banner rendered above the header, such as the PR preview indicator. */
  banner?: ReactNode;
  /** Burger menu button, shown in the header. */
  menuButton?: ReactNode;
};

type State =
  | { status: "loading" }
  | { status: "loaded"; entries: LogEntry[] }
  | { status: "failed"; signIn: boolean };

const levelStyle: Record<LogEntry["level"], string> = {
  info: "text-gray-300",
  warn: "text-amber-300",
  error: "text-rose-300",
};

const timeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "short", timeStyle: "medium" });

/** The server's recent log lines, newest first: what the scheduled runs did, and why. */
export function LogsView({ banner, menuButton }: Props) {
  const [state, setState] = useState<State>({ status: "loading" });

  const load = useCallback(async () => {
    setState({ status: "loading" });
    try {
      const res = await fetch("/api/logs");
      if (!res.ok) {
        setState({ status: "failed", signIn: res.status === 401 });
        return;
      }
      const { entries } = logsResponseSchema.parse(await res.json());
      setState({ status: "loaded", entries });
    } catch (cause) {
      console.error(cause);
      setState({ status: "failed", signIn: false });
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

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
        <button
          type="button"
          onClick={load}
          disabled={state.status === "loading"}
          className="rounded-full border border-gray-700 px-3 py-0.5 text-sm text-gray-300 hover:bg-gray-800 disabled:opacity-50"
        >
          Refresh
        </button>
      </header>
      {state.status === "failed" && (
        <p role="alert" className="bg-red-950 px-4 py-2 text-sm text-red-200">
          {state.signIn ? "You have been signed out." : "Could not load the logs."}{" "}
          {state.signIn && (
            // A plain link, not fetch: the OAuth flow is a sequence of top-level redirects.
            <a href="/api/auth/login" className="font-medium underline">
              Sign in again
            </a>
          )}
        </p>
      )}
      <main className="flex-1 overflow-y-auto overscroll-contain">
        <div className="mx-auto max-w-4xl px-4 py-6">
          <h2 className="text-xl font-semibold text-gray-50">Logs</h2>
          <p className="mt-1 text-xs text-gray-400">
            The server's latest lines, newest first. They start over when the server restarts.
          </p>
          {state.status === "loading" && <p className="mt-6 text-gray-400">Loading…</p>}
          {state.status === "loaded" &&
            (state.entries.length === 0 ? (
              <p className="mt-6 text-gray-400">Nothing logged yet.</p>
            ) : (
              <ol className="mt-4 divide-y divide-gray-800 border-t border-gray-800 font-mono text-xs">
                {state.entries.map((entry) => (
                  <li
                    key={entry.id}
                    className={`py-1.5 break-words whitespace-pre-wrap ${levelStyle[entry.level]}`}
                  >
                    <time dateTime={entry.at} className="mr-2 text-gray-500">
                      {timeFormat.format(new Date(entry.at))}
                    </time>
                    {entry.message}
                  </li>
                ))}
              </ol>
            ))}
        </div>
      </main>
    </div>
  );
}
