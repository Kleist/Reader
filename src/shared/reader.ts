import { z } from "zod";
import { gestures } from "./feedback.ts";

/**
 * The client's view of the reading queue: what the reading view needs to show
 * one article and to report a gesture on it. Field types follow the `articles`
 * table in src/db/schema.ts; dates travel as ISO 8601 strings.
 */
export const articleCardSchema = z.object({
  id: z.number().int().positive(),
  title: z.string(),
  sourceTitle: z.string(),
  author: z.string().nullable(),
  url: z.string().nullable(),
  publishedAt: z.iso.datetime({ offset: true }).nullable(),
  /** Untrusted HTML from the source: sanitize before rendering. */
  contentHtml: z.string().nullable(),
});
export type ArticleCard = z.infer<typeof articleCardSchema>;

/** Body of GET /api/queue. */
export const queueResponseSchema = z.object({ articles: z.array(articleCardSchema) });

/** Body of POST /api/feedback. */
export const feedbackRequestSchema = z.object({
  articleId: z.number().int().positive(),
  gesture: z.enum(gestures),
});
export type FeedbackRequest = z.infer<typeof feedbackRequestSchema>;

/** Body of POST /api/feedback/undo. */
export const undoRequestSchema = z.object({ articleId: z.number().int().positive() });
export type UndoRequest = z.infer<typeof undoRequestSchema>;

/** The session is gone (expired or signed out elsewhere): the owner must sign in again. */
export class SignedOutError extends Error {
  constructor() {
    super("Not signed in");
    this.name = "SignedOutError";
  }
}

/** Both methods reject with SignedOutError when the session is gone. */
export interface ReaderClient {
  /** Unrated articles, best first. */
  fetchQueue(): Promise<ArticleCard[]>;
  sendFeedback(request: FeedbackRequest): Promise<void>;
}

/**
 * A ReaderClient over a fixed list of articles, for development and tests
 * of the reading view. Rated articles leave the queue.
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
