import { z } from "zod";
import { fetchArticleContent } from "./content.ts";
import { type Fetch, httpGet } from "./http.ts";
import type { HostLookup } from "./publicUrl.ts";
import type { FetchedArticle } from "./store.ts";
import { httpUrl } from "./url.ts";

const API = "https://hacker-news.firebaseio.com/v0";
const CONTENT_CONCURRENCY = 4;

const storyIds = z.array(z.number().int().positive());

// The API answers null for an id it does not know.
const item = z
  .object({
    id: z.number().int().positive(),
    type: z.string(),
    title: z.string().optional(),
    url: z.string().optional(),
    by: z.string().optional(),
    text: z.string().optional(),
    time: z.number().optional(),
    deleted: z.boolean().optional(),
    dead: z.boolean().optional(),
  })
  .nullable();

export type HackerNewsOptions = {
  /** Returns external ids whose content is already stored and should not be re-fetched. */
  skipContent?: (externalIds: string[]) => Promise<ReadonlySet<string>>;
  /** Overrides DNS resolution for linked-page SSRF checks (used in tests). */
  lookup?: HostLookup;
};

async function getJson<T>(fetchFn: Fetch, url: string, schema: z.ZodType<T>): Promise<T> {
  const response = await httpGet(fetchFn, url, { Accept: "application/json" });
  return schema.parse(await response.json());
}

/**
 * Reads the current top `limit` stories and fetches linked page content for stories
 * without inline text. Text posts (Ask HN), and stories whose link is not http(s),
 * link to their HN page.
 */
export async function fetchHackerNews(
  fetchFn: Fetch,
  limit = 30,
  options: HackerNewsOptions = {},
): Promise<FetchedArticle[]> {
  const ids = await getJson(fetchFn, `${API}/topstories.json`, storyIds);
  const results = await Promise.allSettled(
    ids.slice(0, limit).map((id) => getJson(fetchFn, `${API}/item/${id}.json`, item)),
  );
  // One item that fails or has an odd shape must not lose the other stories. Only when
  // every item fails is the source broken.
  const rejected = results.find((result) => result.status === "rejected");
  if (rejected && results.every((result) => result.status === "rejected")) {
    throw rejected.reason;
  }
  const stories = results.flatMap((result) => {
    if (result.status !== "fulfilled") return [];
    const story = result.value;
    if (story?.type !== "story" || story.deleted || story.dead || !story.title) {
      return [];
    }
    return [
      {
        story,
        title: story.title,
        externalId: String(story.id),
        safeUrl: httpUrl(story.url),
      },
    ];
  });
  const needContent = stories.filter(({ story, safeUrl }) => !story.text && safeUrl !== null);
  const skipped =
    options.skipContent && needContent.length > 0
      ? await options.skipContent(needContent.map((entry) => entry.externalId))
      : new Set<string>();
  const toFetch = needContent.filter((entry) => !skipped.has(entry.externalId));
  const fetched = new Map<string, string | null>();
  let next = 0;
  const worker = async () => {
    while (next < toFetch.length) {
      const entry = toFetch[next];
      next += 1;
      if (entry?.safeUrl) {
        fetched.set(
          entry.externalId,
          await fetchArticleContent(fetchFn, entry.safeUrl, options.lookup),
        );
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(CONTENT_CONCURRENCY, toFetch.length) }, () => worker()),
  );
  return stories.map(({ story, title, externalId, safeUrl }) => ({
    externalId,
    title,
    url: safeUrl ?? `https://news.ycombinator.com/item?id=${story.id}`,
    author: story.by ?? null,
    contentHtml: story.text || fetched.get(externalId) || null,
    publishedAt: story.time === undefined ? null : new Date(story.time * 1000),
  }));
}
