import { Fragment, useEffect, useRef } from "react";
import { Kbd } from "./Kbd.tsx";
import { keyLabel, shortcutList } from "./shortcuts.ts";

/** A modal listing every keyboard shortcut. Escape, the button or "?" closes it. */
export function ShortcutHelp({ open, onClose }: { open: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) {
      dialog.close();
      // Focus normally returns to where it was, but must never stay on the closed help.
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && dialog.contains(focused)) focused.blur();
    }
  }, [open]);

  return (
    <dialog
      ref={ref}
      aria-labelledby="shortcut-help-title"
      onCancel={(e) => {
        // Escape or Android's back gesture. Close through state, like every other way out:
        // the native close event arrives a task later and could close a help reopened since.
        e.preventDefault();
        onClose();
      }}
      className="m-auto w-[min(28rem,calc(100%-2rem))] rounded-lg border border-gray-700 bg-gray-900 p-5 text-gray-100 backdrop:bg-black/60"
    >
      <div className="flex items-center justify-between">
        <h2 id="shortcut-help-title" className="text-lg font-semibold">
          Keyboard shortcuts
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
      <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
        {shortcutList.map(({ keys, description }) => (
          <Fragment key={description}>
            <dt className="flex flex-wrap gap-1">
              {keys.map((spec, i) => (
                <Fragment key={keyLabel(spec)}>
                  {i > 0 && <span className="text-gray-500">or</span>}
                  <Kbd>{keyLabel(spec)}</Kbd>
                </Fragment>
              ))}
            </dt>
            <dd className="text-gray-300">{description}</dd>
          </Fragment>
        ))}
      </dl>
    </dialog>
  );
}
