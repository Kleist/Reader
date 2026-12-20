import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { SignedOutError } from "../shared/reader.ts";
import type { Source, SourceKind } from "../shared/sources.ts";
import { createHttpSourcesClient, type SourcesClient } from "./httpSourcesClient.ts";

const defaultClient = createHttpSourcesClient();

type Props = {
  open: boolean;
  onClose: () => void;
  client?: SourcesClient;
};

type EditingState = {
  id: number;
  title: string;
  url: string;
};

function sortSources(items: Source[]): Source[] {
  return [...items].sort((a, b) => {
    if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
    return a.title.localeCompare(b.title) || a.id - b.id;
  });
}

/** Modal for viewing, adding, editing, and enabling/disabling subscriptions. */
export function SourcesDialog({ open, onClose, client = defaultClient }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const sessionRef = useRef(0);
  const busyRef = useRef(false);
  const [sources, setSources] = useState<Source[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [signedOut, setSignedOut] = useState(false);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<EditingState | null>(null);
  const [newKind, setNewKind] = useState<SourceKind>("feed");
  const [newTitle, setNewTitle] = useState("");
  const [newUrl, setNewUrl] = useState("");

  const handleFailure = useCallback((cause: unknown, fallback: string) => {
    if (cause instanceof SignedOutError) {
      setSignedOut(true);
      setError("You have been signed out.");
      return;
    }
    setSignedOut(false);
    setError(cause instanceof Error ? cause.message : fallback);
  }, []);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) {
      dialog.close();
      setEditing(null);
      busyRef.current = false;
      setBusy(false);
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && dialog.contains(focused)) focused.blur();
    }
  }, [open]);

  useEffect(() => {
    if (!open) {
      sessionRef.current += 1;
      busyRef.current = false;
      setBusy(false);
      return;
    }
    const session = sessionRef.current + 1;
    sessionRef.current = session;
    busyRef.current = false;
    setBusy(false);
    setError(null);
    setSignedOut(false);
    setSources(null);
    client.listSources().then(
      (loaded) => {
        if (sessionRef.current === session) setSources(loaded);
      },
      (cause: unknown) => {
        if (sessionRef.current === session) handleFailure(cause, "Could not load sources.");
      },
    );
    return () => {
      sessionRef.current += 1;
    };
  }, [open, client, handleFailure]);

  async function toggleEnabled(source: Source) {
    if (busyRef.current) return;
    const session = sessionRef.current;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    setSignedOut(false);
    try {
      const updated = await client.updateSource(source.id, { enabled: !source.enabled });
      if (sessionRef.current !== session) return;
      // Update in place so the Enable/Disable button doesn't jump away under the cursor.
      setSources((prev) => prev?.map((item) => (item.id === updated.id ? updated : item)) ?? null);
    } catch (cause) {
      if (sessionRef.current !== session) return;
      handleFailure(cause, "Could not update source.");
    } finally {
      if (sessionRef.current === session) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  }

  async function saveEdit(e: FormEvent) {
    e.preventDefault();
    if (busyRef.current || !editing) return;
    const target = sources?.find((item) => item.id === editing.id);
    if (!target) return;
    const session = sessionRef.current;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    setSignedOut(false);
    try {
      const updated = await client.updateSource(target.id, {
        title: editing.title,
        ...(target.kind === "feed" && { url: editing.url }),
      });
      if (sessionRef.current !== session) return;
      setSources((prev) => prev?.map((item) => (item.id === updated.id ? updated : item)) ?? null);
      setEditing(null);
    } catch (cause) {
      if (sessionRef.current !== session) return;
      handleFailure(cause, "Could not save source.");
    } finally {
      if (sessionRef.current === session) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  }

  async function addSource(e: FormEvent) {
    e.preventDefault();
    if (busyRef.current || sources === null) return;
    const session = sessionRef.current;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    setSignedOut(false);
    try {
      const created =
        newKind === "feed"
          ? await client.createSource({ kind: "feed", title: newTitle, url: newUrl })
          : await client.createSource({ kind: "hackernews", title: newTitle });
      if (sessionRef.current !== session) return;
      setSources((prev) => (prev ? sortSources([...prev, created]) : prev));
      setNewTitle("");
      setNewUrl("");
    } catch (cause) {
      if (sessionRef.current !== session) return;
      handleFailure(cause, "Could not add source.");
    } finally {
      if (sessionRef.current === session) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  }

  return (
    <dialog
      ref={ref}
      aria-labelledby="sources-dialog-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      className="m-auto max-h-[85dvh] w-[min(40rem,calc(100%-2rem))] overflow-y-auto rounded-lg border border-gray-700 bg-gray-900 p-5 text-gray-100 backdrop:bg-black/60"
    >
      <div className="flex items-center justify-between">
        <h2 id="sources-dialog-title" className="text-lg font-semibold">
          Sources
        </h2>
        <button
          type="button"
          onClick={onClose}
          className="rounded px-2 text-gray-400 hover:bg-gray-800 hover:text-gray-200"
          aria-label="Close"
        >
          ✕
        </button>
      </div>

      {error && (
        <p role="alert" className="mt-3 rounded bg-red-950 px-3 py-2 text-sm text-red-200">
          {error}{" "}
          {signedOut && (
            <a href="/api/auth/login" className="font-medium underline">
              Sign in again
            </a>
          )}
        </p>
      )}

      {sources === null ? (
        !error && <p className="mt-4 text-sm text-gray-400">Loading sources…</p>
      ) : sources.length === 0 ? (
        <p className="mt-4 text-sm text-gray-400">No sources yet.</p>
      ) : (
        <ul className="mt-4 divide-y divide-gray-800">
          {sources.map((source) => (
            <li key={source.id} className="py-3">
              {editing?.id === source.id ? (
                <form onSubmit={saveEdit} className="flex flex-col gap-2">
                  <input
                    type="text"
                    required
                    maxLength={200}
                    value={editing.title}
                    onChange={(e) => setEditing({ ...editing, title: e.target.value })}
                    aria-label="Title"
                    className="rounded border border-gray-700 bg-gray-950 px-2.5 py-1.5 text-sm text-gray-100"
                  />
                  {source.kind === "feed" && (
                    <input
                      type="url"
                      required
                      maxLength={2048}
                      value={editing.url}
                      onChange={(e) => setEditing({ ...editing, url: e.target.value })}
                      aria-label="Feed URL"
                      className="rounded border border-gray-700 bg-gray-950 px-2.5 py-1.5 font-mono text-xs text-gray-100"
                    />
                  )}
                  <div className="flex gap-2">
                    <button
                      type="submit"
                      disabled={busy}
                      className="rounded bg-sky-600 px-3 py-1 text-sm font-medium text-white hover:bg-sky-500 disabled:opacity-50"
                    >
                      Save
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setEditing(null)}
                      className="rounded border border-gray-700 px-3 py-1 text-sm text-gray-300 hover:bg-gray-800 disabled:opacity-50"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              ) : (
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span
                        className={`truncate text-sm font-medium ${source.enabled ? "text-gray-100" : "text-gray-500 line-through"}`}
                      >
                        {source.title}
                      </span>
                      <span className="shrink-0 rounded bg-gray-800 px-1.5 py-0.5 text-[0.6875rem] text-gray-400">
                        {source.kind}
                      </span>
                    </div>
                    {source.url && (
                      <p
                        className="mt-0.5 truncate font-mono text-xs text-gray-500"
                        title={source.url}
                      >
                        {source.url}
                      </p>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      aria-label={`${source.enabled ? "Disable" : "Enable"} ${source.title}`}
                      onClick={() => toggleEnabled(source)}
                      className="rounded border border-gray-700 px-2 py-1 text-xs text-gray-300 hover:bg-gray-800 disabled:opacity-50"
                    >
                      {source.enabled ? "Disable" : "Enable"}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      aria-label={`Edit ${source.title}`}
                      onClick={() =>
                        setEditing({ id: source.id, title: source.title, url: source.url ?? "" })
                      }
                      className="rounded border border-gray-700 px-2 py-1 text-xs text-gray-300 hover:bg-gray-800 disabled:opacity-50"
                    >
                      Edit
                    </button>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      <form onSubmit={addSource} className="mt-5 border-t border-gray-800 pt-4">
        <h3 className="text-sm font-medium text-gray-300">Add source</h3>
        <div className="mt-2 flex flex-col gap-2">
          <div className="flex gap-2">
            <select
              value={newKind}
              disabled={busy || sources === null}
              onChange={(e) => setNewKind(e.target.value === "hackernews" ? "hackernews" : "feed")}
              aria-label="Source kind"
              className="rounded border border-gray-700 bg-gray-950 px-2 py-1.5 text-sm text-gray-100 disabled:opacity-50"
            >
              <option value="feed">Feed</option>
              <option value="hackernews">Hacker News</option>
            </select>
            <input
              type="text"
              required
              maxLength={200}
              disabled={busy || sources === null}
              placeholder="Title"
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              aria-label="New source title"
              className="min-w-0 flex-1 rounded border border-gray-700 bg-gray-950 px-2.5 py-1.5 text-sm text-gray-100 disabled:opacity-50"
            />
          </div>
          {newKind === "feed" && (
            <input
              type="url"
              required
              maxLength={2048}
              disabled={busy || sources === null}
              placeholder="https://..."
              value={newUrl}
              onChange={(e) => setNewUrl(e.target.value)}
              aria-label="New source URL"
              className="rounded border border-gray-700 bg-gray-950 px-2.5 py-1.5 font-mono text-xs text-gray-100 disabled:opacity-50"
            />
          )}
          <div>
            <button
              type="submit"
              disabled={busy || sources === null}
              className="rounded bg-sky-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-sky-500 disabled:opacity-50"
            >
              Add
            </button>
          </div>
        </div>
      </form>
    </dialog>
  );
}
