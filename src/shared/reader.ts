import type { Gesture } from "./feedback.ts";

/**
 * The client's view of the reading queue: what the reading view needs to show
 * one article and to report a gesture on it. Field types follow the `articles`
 * table in src/db/schema.ts; dates travel as ISO 8601 strings.
 */
export type ArticleCard = {
  id: number;
  title: string;
  sourceTitle: string;
  author: string | null;
  url: string | null;
  publishedAt: string | null;
  /** Untrusted HTML from the source: sanitize before rendering. */
  contentHtml: string | null;
};

export type FeedbackRequest = { articleId: number; gesture: Gesture };

export interface ReaderClient {
  /** Unrated articles, best first. */
  fetchQueue(): Promise<ArticleCard[]>;
  sendFeedback(request: FeedbackRequest): Promise<void>;
}

/**
 * A ReaderClient over a fixed list of articles, for development and tests
 * until the API has authenticated endpoints. Rated articles leave the queue.
 */
export function createMemoryReaderClient(articles: readonly ArticleCard[]) {
  const sent: FeedbackRequest[] = [];
  const client: ReaderClient = {
    async fetchQueue() {
      const rated = new Set(sent.map((request) => request.articleId));
      return articles.filter((article) => !rated.has(article.id));
    },
    async sendFeedback(request) {
      if (!articles.some((article) => article.id === request.articleId)) {
        throw new Error(`Unknown article ${request.articleId}`);
      }
      sent.push(request);
    },
  };
  return { client, sent: sent as readonly FeedbackRequest[] };
}
