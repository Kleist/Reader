import type { ArticleHeadline } from "../shared/reader.ts";
import { isLoreUrl } from "./lkml.ts";
import { siteName } from "./url.ts";

/**
 * The source an article came through and the site it is on, such as
 * "Hacker News · example.com": a source can carry other sites' articles, and
 * their text is shown inline. Mailing lists are all on lore, so they show no site.
 */
export function SourceLabel({
  article,
}: {
  article: Pick<ArticleHeadline, "sourceTitle" | "url">;
}) {
  const { sourceTitle, url } = article;
  const site = isLoreUrl(url) ? null : siteName(url);
  return (
    <>
      <span className="font-medium text-sky-400">{sourceTitle}</span>
      {site && site !== sourceTitle.toLowerCase() && (
        <>
          {" · "}
          <span data-testid="article-site" className="wrap-anywhere text-gray-300">
            {site}
          </span>
        </>
      )}
    </>
  );
}
