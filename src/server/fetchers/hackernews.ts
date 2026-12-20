import { z } from "zod";
import { type Fetch, httpGet } from "./http.ts";
import type { FetchedArticle } from "./store.ts";
import { httpUrl } from "./url.ts";

const API = "https://hacker-news.firebaseio.com/v0";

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

async function getJson<T>(fetchFn: Fetch, url: string, schema: z.ZodType<T>): Promise<T> {
  const response = await httpGet(fetchFn, url, { Accept: "application/json" });
  return schema.parse(await response.json());
}

/**
 * Reads the current top `limit` stories. Text posts (Ask HN), and stories whose link is not
 * http(s), link to their HN page.
 */
export async function fetchHackerNews(fetchFn: Fetch, limit = 30): Promise<FetchedArticle[]> {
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
  const items = results.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []));
  return items.flatMap((story) => {
    if (story?.type !== "story" || story.deleted || story.dead || !story.title) {
      return [];
    }
    return {
      externalId: String(story.id),
      title: story.title,
      url: httpUrl(story.url) ?? `https://news.ycombinator.com/item?id=${story.id}`,
      author: story.by ?? null,
      contentHtml: story.text ?? null,
      publishedAt: story.time === undefined ? null : new Date(story.time * 1000),
    };
  });
}
