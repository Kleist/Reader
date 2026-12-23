import { type AnyColumn, type SQL, sql } from "drizzle-orm";
import { plainText } from "./content.ts";

/** Longest plain text taken for a teaser of the linked page, not an article of its own. */
const MAX_TEASER_CHARS = 300;

/** Whether a feed gave no content, or only a line or two of text without any markup. */
export function isTeaser(contentHtml: string | null): boolean {
  return (
    contentHtml === null || (contentHtml.length <= MAX_TEASER_CHARS && !contentHtml.includes("<"))
  );
}

/** `isTeaser` in Postgres. */
export function isTeaserSql(contentHtml: AnyColumn | SQL): SQL<boolean> {
  return sql<boolean>`(${contentHtml} is null or (length(${contentHtml}) <= ${MAX_TEASER_CHARS} and strpos(${contentHtml}, '<') = 0))`;
}

/** The linked article's text below what the post itself says. */
export function withIntro(intro: string, content: string): string {
  return `${intro}<hr>${content}`;
}

/** The page's content, led by the feed's teaser unless the page says the same. */
export function withTeaser(teaser: string | null, content: string): string {
  if (teaser === null || plainText(content).includes(plainText(teaser))) return content;
  return `<p>${teaser}</p>${content}`;
}
