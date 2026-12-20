import { z } from "zod";
import { feedbackFor, gestures } from "./feedback.ts";

/**
 * The headline fields shared between the reading queue and the reading list.
 * Field types follow the `articles` table in src/db/schema.ts; dates travel as ISO 8601 strings.
 */
export const articleHeadlineSchema = z.object({
  id: z.number().int().positive(),
  title: z.string(),
  sourceTitle: z.string(),
  author: z.string().nullable(),
  url: z.string().nullable(),
  publishedAt: z.iso.datetime({ offset: true }).nullable(),
});
export type ArticleHeadline = z.infer<typeof articleHeadlineSchema>;

/**
 * The client's view of the reading queue: what the reading view needs to show
 * one article and to report a gesture on it.
 */
export const articleCardSchema = articleHeadlineSchema.extend({
  /** Untrusted HTML from the source: sanitize before rendering. */
  contentHtml: z.string().nullable(),
});
export type ArticleCard = z.infer<typeof articleCardSchema>;

/** Body of GET /api/articles/:id. */
export const articleResponseSchema = z.object({ article: articleCardSchema });

/** Body of GET /api/queue. */
export const queueResponseSchema = z.object({ articles: z.array(articleCardSchema) });

/** Body of GET /api/reading-list. */
export const readingListResponseSchema = z.object({ articles: z.array(articleHeadlineSchema) });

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

/** Every method rejects with SignedOutError when the session is gone. */
export interface ReaderClient {
  /** One article with its full HTML, by id. */
  fetchArticle(articleId: number): Promise<ArticleCard>;
  /** Unrated articles, best first. */
  fetchQueue(): Promise<ArticleCard[]>;
  /** All articles marked for read later, most likely interesting first. */
  fetchReadingList(): Promise<ArticleHeadline[]>;
  sendFeedback(request: FeedbackRequest): Promise<void>;
  /** Cancels the article's latest rating, which puts it back in the queue. */
  undoFeedback(request: UndoRequest): Promise<void>;
}

/**
 * A ReaderClient over a fixed list of articles, for development and tests
 * of the reading view. Rated articles leave the queue; undone ones come back.
 */
export function createMemoryReaderClient(articles: readonly ArticleCard[]) {
  const sent: FeedbackRequest[] = [];
  const undone: UndoRequest[] = [];
  const rated = new Set<number>();
  const readLater = new Set<number>();
  const known = (articleId: number) => {
    if (!articles.some((article) => article.id === articleId)) {
      throw new Error(`Unknown article ${articleId}`);
    }
  };
  const client: ReaderClient = {
    async fetchArticle(articleId) {
      const article = articles.find((item) => item.id === articleId);
      if (!article) throw new Error(`Unknown article ${articleId}`);
      return article;
    },
    async fetchQueue() {
      return articles.filter((article) => !rated.has(article.id));
    },
    async fetchReadingList() {
      return articles
        .filter((article) => readLater.has(article.id))
        .map(({ contentHtml: _, ...headline }) => headline);
    },
    async sendFeedback(request) {
      known(request.articleId);
      sent.push(request);
      rated.add(request.articleId);
      const feedback = feedbackFor(request.gesture);
      if (feedback.readLater) {
        readLater.add(request.articleId);
      } else if (feedback.markRead) {
        readLater.delete(request.articleId);
      }
    },
    async undoFeedback(request) {
      known(request.articleId);
      undone.push(request);
      rated.delete(request.articleId);
      readLater.delete(request.articleId);
    },
  };
  return {
    client,
    sent: sent as readonly FeedbackRequest[],
    undone: undone as readonly UndoRequest[],
  };
}
