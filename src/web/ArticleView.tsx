import { useLayoutEffect, useRef, useState } from "react";
import type { ArticleCard } from "../shared/reader.ts";
import { RatingBadge } from "./RatingBadge.tsx";
import { sanitizeArticleHtml } from "./sanitize.ts";
import { isImageUrl, webUrl } from "./url.ts";

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

export function formatDate(iso: string): string | null {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : dateFormat.format(date);
}

/** One article's header and sanitized text, styled for reading. */
export function ArticleView({
  article,
  showRating = false,
}: {
  article: ArticleCard;
  /** Show the owner's rating too, not just the predicted score (for rated articles). */
  showRating?: boolean;
}) {
  const rating = showRating ? article.rating : null;
  const contentRef = useRef<HTMLDivElement>(null);
  const [failedImageHref, setFailedImageHref] = useState<string | null>(null);
  const date = article.publishedAt ? formatDate(article.publishedAt) : null;
  const href = webUrl(article.url);
  const imageHref =
    !article.contentHtml && href && isImageUrl(href) && failedImageHref !== href ? href : null;

  useLayoutEffect(() => {
    if (!article.contentHtml) return;
    contentRef.current?.replaceChildren(sanitizeArticleHtml(article.contentHtml));
  }, [article.contentHtml]);

  return (
    <div className="mx-auto max-w-2xl px-5 pt-6 pb-10">
      <header>
        <p className="text-sm font-medium text-sky-400">{article.sourceTitle}</p>
        <h2 className="mt-1 text-2xl leading-tight font-semibold text-gray-50">
          {href ? (
            <a href={href} target="_blank" rel="noopener noreferrer">
              {article.title}
            </a>
          ) : (
            article.title
          )}
        </h2>
        <p className="mt-2 text-sm text-gray-400">
          {article.author}
          {article.author && date && " · "}
          {date && <time dateTime={article.publishedAt ?? undefined}>{date}</time>}
        </p>
        {(rating !== null || article.score !== null) && (
          <p className="mt-2">
            <RatingBadge rating={rating} score={article.score} />
          </p>
        )}
      </header>
      {article.contentHtml ? (
        <div
          ref={contentRef}
          data-testid="article-content"
          className="mt-6 text-[1.0625rem] leading-relaxed text-gray-200 [&_a]:text-sky-400 [&_a]:underline [&_blockquote]:mt-4 [&_blockquote]:border-l-2 [&_blockquote]:border-gray-600 [&_blockquote]:pl-4 [&_blockquote]:text-gray-400 [&_h2]:mt-6 [&_h2]:text-xl [&_h2]:font-semibold [&_h3]:mt-6 [&_h3]:text-lg [&_h3]:font-semibold [&_img]:mt-4 [&_img]:h-auto [&_img]:max-w-full [&_img]:rounded [&_li]:mt-1 [&_ol]:mt-4 [&_ol]:list-decimal [&_ol]:pl-6 [&_p]:mt-4 [&_pre]:mt-4 [&_pre]:overflow-x-auto [&_pre]:rounded [&_pre]:bg-gray-950 [&_pre]:p-3 [&_pre]:text-sm [&_ul]:mt-4 [&_ul]:list-disc [&_ul]:pl-6"
        />
      ) : imageHref ? (
        <div data-testid="article-content" className="mt-6">
          <img
            src={imageHref}
            alt={article.title}
            loading="lazy"
            referrerPolicy="no-referrer"
            onError={() => setFailedImageHref(imageHref)}
            className="h-auto max-w-full rounded"
          />
        </div>
      ) : (
        <p className="mt-6 text-gray-400 italic">
          No text in the feed. Open the original to read it.
        </p>
      )}
    </div>
  );
}
