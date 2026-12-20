export type PreviewInfo = {
  number: string;
  title: string;
};

/** Extracts PR preview metadata from Vite build-time env vars, or null outside previews. */
export function previewInfo(env: Record<string, string | boolean | undefined>): PreviewInfo | null {
  const number =
    typeof env.VITE_PREVIEW_PR_NUMBER === "string" ? env.VITE_PREVIEW_PR_NUMBER.trim() : "";
  const title =
    typeof env.VITE_PREVIEW_PR_TITLE === "string" ? env.VITE_PREVIEW_PR_TITLE.trim() : "";
  if (!number || !title) return null;
  return { number, title };
}

export const currentPreview = previewInfo(import.meta.env);
