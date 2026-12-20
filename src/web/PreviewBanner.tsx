import { useEffect } from "react";
import { currentCommit, currentPreview } from "./preview.ts";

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

/** Muted short-SHA link to the deployed commit on GitHub. */
export function VersionLink() {
  if (!currentCommit) return null;

  return (
    <a
      href={currentCommit.url}
      target="_blank"
      rel="noopener noreferrer"
      className="font-mono text-xs text-gray-500 hover:text-gray-300"
    >
      {currentCommit.shortSha}
    </a>
  );
}
