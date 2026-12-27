import { type ReactNode, useEffect, useRef } from "react";
import type { View } from "./navigation.ts";

const navItems: readonly { view: View; label: string }[] = [
  { view: "queue", label: "Queue" },
  { view: "reading-list", label: "Reading list" },
  { view: "loved", label: "Loved" },
  { view: "history", label: "History" },
  { view: "explore", label: "Explore" },
  { view: "quality", label: "Match quality" },
  { view: "logs", label: "Logs" },
];

/** Burger button that opens the navigation menu. */
export function MenuButton({ open, onClick }: { open: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label="Menu"
      aria-expanded={open}
      aria-controls="nav-menu"
      className="-ml-1.5 flex size-8 items-center justify-center rounded-md text-gray-300 hover:bg-gray-800 hover:text-white"
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        className="size-5"
      >
        <path d="M4 6h16M4 12h16M4 18h16" />
      </svg>
    </button>
  );
}

/** Slide-over navigation menu. Uses a modal dialog so shortcuts stay paused while it is open. */
export function NavMenu({
  open,
  view,
  onSelect,
  onOpenSources,
  onClose,
  account,
}: {
  open: boolean;
  view: View;
  onSelect: (view: View) => void;
  onOpenSources: () => void;
  onClose: () => void;
  /** Account controls (sign out), shown at the bottom of the menu. */
  account?: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) {
      dialog.close();
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && dialog.contains(focused)) focused.blur();
    }
  }, [open]);

  return (
    <dialog
      id="nav-menu"
      ref={ref}
      aria-label="Navigation"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      // Pairs with the backdrop onClick to satisfy lint/a11y/useKeyWithClickEvents.
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          onClose();
        }
      }}
      className="m-0 h-dvh max-h-none w-64 flex-col open:flex max-w-[80vw] border-r border-gray-800 bg-gray-950 p-0 text-gray-100 backdrop:bg-black/60"
    >
      <div className="flex items-center justify-between border-b border-gray-800 px-4 py-2">
        <span className="text-lg font-semibold">Reader</span>
        <button
          type="button"
          onClick={onClose}
          className="rounded px-2 py-1 text-gray-400 hover:bg-gray-800 hover:text-gray-200"
          aria-label="Close menu"
        >
          ✕
        </button>
      </div>
      <nav aria-label="Views" className="flex flex-col gap-1 p-2">
        {navItems.map((item) => {
          const active = item.view === view;
          return (
            <button
              key={item.view}
              type="button"
              aria-current={active ? "page" : undefined}
              onClick={() => {
                onSelect(item.view);
                onClose();
              }}
              className={`rounded-md px-3 py-2 text-left text-sm font-medium ${
                active
                  ? "bg-gray-800 text-white"
                  : "text-gray-300 hover:bg-gray-900 hover:text-white"
              }`}
            >
              {item.label}
            </button>
          );
        })}
        <hr className="my-1 border-gray-800" />
        <button
          type="button"
          onClick={() => {
            onClose();
            onOpenSources();
          }}
          className="rounded-md px-3 py-2 text-left text-sm font-medium text-gray-300 hover:bg-gray-900 hover:text-white"
        >
          Sources
        </button>
      </nav>
      {account && (
        <div className="mt-auto border-t border-gray-800 px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          {account}
        </div>
      )}
    </dialog>
  );
}
