import { useEffect } from "react";
import { currentPreview } from "./preview.ts";

/** Compact banner shown on PR preview deployments so the owner knows which PR is running. */
export function PreviewBanner() {
  useEffect(() => {
    if (currentPreview) {
      document.title = `Reader — PR #${currentPreview.number}`;
    }
  }, []);

  if (!currentPreview) return null;

  const label = `Preview: PR #${currentPreview.number} — ${currentPreview.title}`;
  return (
    <div
      role="status"
      title={label}
      className="truncate border-b border-amber-800/60 bg-amber-950/90 px-4 py-1 text-center text-xs font-medium text-amber-200"
    >
      {label}
    </div>
  );
}
