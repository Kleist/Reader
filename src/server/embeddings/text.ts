/** Characters of article text sent for embedding: enough for the gist, and keeps cost flat. */
export const MAX_TEXT_CHARS = 4000;

const entities: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/** Readable text of untrusted HTML, for embedding only: never rendered. */
export function plainText(html: string): string {
  return (
    html
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
      // Only what starts like a tag, so a bare "<" in text ("a < b") is kept.
      .replace(/<\/?[a-z!][^>]*>/gi, " ")
      .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, name: string) => {
        if (name.startsWith("#")) {
          const code =
            name[1] === "x" || name[1] === "X"
              ? Number.parseInt(name.slice(2), 16)
              : Number(name.slice(1));
          return Number.isSafeInteger(code) && code <= 0x10ffff
            ? String.fromCodePoint(code)
            : match;
        }
        return entities[name.toLowerCase()] ?? match;
      })
      .replace(/\s+/g, " ")
      .trim()
  );
}

export type EmbeddableArticle = {
  title: string;
  sourceTitle: string;
  author: string | null;
  contentHtml: string | null;
};

/** What the embedding model sees of an article: title, where it is from, then its text. */
export function articleText(article: EmbeddableArticle): string {
  const byline = article.author
    ? `${article.sourceTitle} · ${article.author}`
    : article.sourceTitle;
  const body = article.contentHtml ? plainText(article.contentHtml) : "";
  const text = `${article.title}\n${byline}\n\n${body}`.trim().slice(0, MAX_TEXT_CHARS);
  // Don't end on half of a surrogate pair (an emoji cut in two).
  return /[\uD800-\uDBFF]$/.test(text) ? text.slice(0, -1) : text;
}
