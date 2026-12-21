export type PreviewInfo = {
  number: string;
  title: string;
};

export type CommitInfo = {
  sha: string;
  shortSha: string;
  url: string;
};

const REPO_URL = "https://github.com/Kleist/Reader";
const SHA_PATTERN = /^[0-9a-f]{7,40}$/i;

/** Extracts PR preview metadata from Vite build-time env vars, or null outside previews. */
export function previewInfo(env: Record<string, string | boolean | undefined>): PreviewInfo | null {
  const number =
    typeof env.VITE_PREVIEW_PR_NUMBER === "string" ? env.VITE_PREVIEW_PR_NUMBER.trim() : "";
  const title =
    typeof env.VITE_PREVIEW_PR_TITLE === "string" ? env.VITE_PREVIEW_PR_TITLE.trim() : "";
  if (!number || !title) return null;
  return { number, title };
}

/** Extracts deployed commit metadata from Vite build-time env vars, or null when unset/invalid. */
export function commitInfo(env: Record<string, string | boolean | undefined>): CommitInfo | null {
  const raw = typeof env.VITE_COMMIT_SHA === "string" ? env.VITE_COMMIT_SHA.trim() : "";
  if (!SHA_PATTERN.test(raw)) return null;
  const sha = raw.toLowerCase();
  return { sha, shortSha: sha.slice(0, 7), url: `${REPO_URL}/commit/${sha}` };
}

/**
 * The preview banner's text. The short SHA comes before the title, so a long
 * title can't truncate away which exact commit is running.
 */
export function previewLabel(preview: PreviewInfo, commit: CommitInfo | null): string {
  const at = commit ? ` @ ${commit.shortSha}` : "";
  return `Preview: PR #${preview.number}${at} — ${preview.title}`;
}

export const currentPreview = previewInfo(import.meta.env);
export const currentCommit = commitInfo(import.meta.env);
