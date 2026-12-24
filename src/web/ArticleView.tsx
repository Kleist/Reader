import { useLayoutEffect, useRef, useState } from "react";
import type { ArticleCard, ReaderClient, StoryArticle } from "../shared/reader.ts";
import { cleanThreadTitle } from "../shared/threads.ts";
import { formatLkmlFragment, isLoreUrl } from "./lkml.ts";
import { RatingBadge } from "./RatingBadge.tsx";
import { SourceLabel } from "./SourceLabel.tsx";
import { sanitizeArticleHtml } from "./sanitize.ts";
import { seenBefore } from "./story.ts";
import { isImageUrl, webUrl } from "./url.ts";

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

export function formatDate(iso: string): string | null {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : dateFormat.format(date);
}

const bodyClass =
  "mt-6 text-[1.0625rem] leading-relaxed text-gray-200 [&_a]:text-sky-400 [&_a]:underline [&_blockquote]:mt-4 [&_blockquote]:border-l-2 [&_blockquote]:border-gray-600 [&_blockquote]:pl-4 [&_blockquote]:text-gray-400 [&_h2]:mt-6 [&_h2]:text-xl [&_h2]:font-semibold [&_h3]:mt-6 [&_h3]:text-lg [&_h3]:font-semibold [&_img]:mt-4 [&_img]:h-auto [&_img]:max-w-full [&_img]:rounded [&_li]:mt-1 [&_ol]:mt-4 [&_ol]:list-decimal [&_ol]:pl-6 [&_p]:mt-4 [&_pre]:mt-4 [&_pre]:overflow-x-auto [&_pre]:rounded [&_pre]:bg-gray-950 [&_pre]:p-3 [&_pre]:text-sm [&_ul]:mt-4 [&_ul]:list-disc [&_ul]:pl-6";

function ArticleBody({
  contentHtml,
  isLore,
  className = bodyClass,
}: {
  contentHtml: string | null;
  isLore: boolean;
  className?: string;
}) {
  const contentRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!contentHtml) return;
    const fragment = sanitizeArticleHtml(contentHtml);
    formatLkmlFragment(fragment, { isLore });
    contentRef.current?.replaceChildren(fragment);
  }, [contentHtml, isLore]);

  if (!contentHtml) {
    return (
      <p className="mt-4 text-sm text-gray-400 italic">
        No text in the feed. Open the original to read it.
      </p>
    );
  }
  return <div ref={contentRef} data-testid="article-content" className={className} />;
}

type FetchArticle = ReaderClient["fetchArticle"];

/** Another article about the same story, folded up. Its text is loaded when it is unfolded. */
function OtherArticle({
  other,
  fetchArticle,
}: {
  other: StoryArticle;
  fetchArticle: FetchArticle;
}) {
  const [loaded, setLoaded] = useState<Pick<ArticleCard, "contentHtml"> | "loading" | "failed">();
  const date = other.publishedAt ? formatDate(other.publishedAt) : null;
  const href = webUrl(other.url);

  function load() {
    if (loaded && loaded !== "failed") return;
    setLoaded("loading");
    fetchArticle(other.id).then(setLoaded, (cause: unknown) => {
      console.error(cause);
      setLoaded("failed");
    });
  }

  return (
    <details
      data-testid="story-article"
      className="border-t border-gray-800 first-of-type:border-t-0"
      onToggle={(e) => e.currentTarget.open && load()}
    >
      <summary className="cursor-pointer px-4 py-2.5 text-sm text-gray-200 hover:text-white">
        {other.title}
        <span className="mt-0.5 block text-xs text-gray-400">
          <SourceLabel article={other} />
          {date && (
            <>
              {" · "}
              <time dateTime={other.publishedAt ?? undefined}>{date}</time>
            </>
          )}
          {other.rating && " · Already rated"}
        </span>
      </summary>
      <div className="px-4 pb-4">
        {href && (
          <p className="text-xs">
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className="text-sky-400 underline"
            >
              Original
            </a>
          </p>
        )}
        {typeof loaded === "object" ? (
          <ArticleBody
            contentHtml={loaded.contentHtml}
            isLore={false}
            className={`${bodyClass} mt-2`}
          />
        ) : (
          <p className="mt-2 text-sm text-gray-400">
            {loaded === "failed" ? "Could not load that article." : "Loading…"}
          </p>
        )}
      </div>
    </details>
  );
}

/** One article's header and sanitized text (or a grouped mailing-list thread), styled for reading. */
export function ArticleView({
  article,
  fetchArticle,
  showRating = false,
}: {
  article: ArticleCard;
  /** Loads the text of the other articles about the same story; without it they are not shown. */
  fetchArticle?: FetchArticle | undefined;
  /** Show the owner's rating too, not just the predicted score (for rated articles). */
  showRating?: boolean;
}) {
  const rating = showRating ? article.rating : null;
  const [failedImageHref, setFailedImageHref] = useState<string | null>(null);
  const date = article.publishedAt ? formatDate(article.publishedAt) : null;
  const href = webUrl(article.url);
  const messages = article.messages;
  const seen = seenBefore(article.story ?? []);
  const isThread = messages !== undefined && messages.length >= 2;
  const isLore = isLoreUrl(article.url) || Boolean(messages?.some((m) => isLoreUrl(m.url)));
  const imageHref =
    !isThread && !article.contentHtml && href && isImageUrl(href) && failedImageHref !== href
      ? href
      : null;

  if (isThread) {
    const unreadCount = messages.filter((m) => !m.read).length;
    return (
      <div className="mx-auto max-w-2xl px-5 pt-6 pb-10">
        <header>
          <p className="text-sm text-gray-400">
            <SourceLabel article={article} />
          </p>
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
            {messages.length} messages
            {unreadCount > 0 && unreadCount < messages.length && ` · ${unreadCount} unread`}
            {date && (
              <>
                {" · "}
                <time dateTime={article.publishedAt ?? undefined}>{date}</time>
              </>
            )}
          </p>
          <p className="mt-2">
            <RatingBadge rating={rating} score={article.score} publishedAt={article.publishedAt} />
          </p>
        </header>
        {messages.map((message) => {
          const messageDate = message.publishedAt ? formatDate(message.publishedAt) : null;
          const messageHref = webUrl(message.url);
          // Says which patch of a series this is, or is about.
          const subject = cleanThreadTitle(message.title) === article.title ? null : message.title;
          if (message.read) {
            return (
              <details
                key={message.id}
                data-testid="thread-message-read"
                className="group mt-4 rounded-lg border border-gray-800 bg-gray-950/50"
              >
                <summary className="flex cursor-pointer items-center justify-between gap-2 px-4 py-3 text-sm text-gray-400 hover:text-gray-200">
                  <span className="flex min-w-0 items-center gap-2 truncate">
                    <span
                      aria-hidden="true"
                      className="inline-block shrink-0 text-xs transition-transform group-open:rotate-90"
                    >
                      ▸
                    </span>
                    <span className="truncate">
                      {subject && <span className="block truncate text-gray-200">{subject}</span>}
                      <span className="font-medium text-gray-300">
                        {message.author ?? "Unknown"}
                      </span>
                      {messageDate && (
                        <>
                          {" · "}
                          <time dateTime={message.publishedAt ?? undefined}>{messageDate}</time>
                        </>
                      )}
                    </span>
                  </span>
                  <span className="shrink-0 rounded bg-gray-800 px-1.5 py-0.5 text-[0.6875rem] text-gray-400">
                    Read
                  </span>
                </summary>
                <div className="border-t border-gray-800 px-4 pt-3 pb-4">
                  {messageHref && (
                    <p className="text-xs">
                      <a
                        href={messageHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-sky-400 underline"
                      >
                        Original message
                      </a>
                    </p>
                  )}
                  <ArticleBody
                    contentHtml={message.contentHtml}
                    isLore={isLore}
                    className={`${bodyClass} mt-2`}
                  />
                </div>
              </details>
            );
          }
          return (
            <section
              key={message.id}
              data-testid="thread-message-unread"
              className="mt-6 border-t border-gray-800 pt-5"
            >
              {subject && <h3 className="mb-1 text-base font-semibold text-gray-100">{subject}</h3>}
              <header className="flex flex-wrap items-baseline justify-between gap-2 text-sm text-gray-400">
                <p>
                  <span className="font-medium text-gray-200">{message.author ?? "Unknown"}</span>
                  {messageDate && (
                    <>
                      {" · "}
                      <time dateTime={message.publishedAt ?? undefined}>{messageDate}</time>
                    </>
                  )}
                </p>
                {messageHref && (
                  <a
                    href={messageHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-xs text-sky-400 underline"
                  >
                    Original
                  </a>
                )}
              </header>
              <ArticleBody
                contentHtml={message.contentHtml}
                isLore={isLore}
                className={`${bodyClass} mt-3`}
              />
            </section>
          );
        })}
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-2xl px-5 pt-6 pb-10">
      <header>
        <p className="text-sm text-gray-400">
          <SourceLabel article={article} />
        </p>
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
        <p className="mt-2">
          <RatingBadge rating={rating} score={article.score} publishedAt={article.publishedAt} />
        </p>
      </header>
      {article.story && fetchArticle && (
        <section
          aria-label="Same story"
          className="mt-5 rounded-lg border border-gray-800 bg-gray-950/50"
        >
          <h3 className="px-4 pt-3 pb-1 text-sm font-medium text-amber-300">
            {seen ? `More on a story you ${seen}` : "Also about this story"}
          </h3>
          {article.story.map((other) => (
            <OtherArticle key={other.id} other={other} fetchArticle={fetchArticle} />
          ))}
        </section>
      )}
      {article.contentHtml ? (
        <ArticleBody contentHtml={article.contentHtml} isLore={isLore} />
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
