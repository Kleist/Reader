import { z } from "zod";
import { feedbackFor, type Gesture, gestures } from "./feedback.ts";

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
  /** The owner's latest rating, or null while unrated (never rated, or undone). */
  rating: z.enum(gestures).nullable(),
  /**
   * The preference model's predicted chance (0 to 1) that the owner likes it.
   * Null before there is a model, or while the article has no embedding the
   * model can use.
   */
  score: z.number().min(0).max(1).nullable(),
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

/** The most articles one GET /api/history or /api/loved response carries. */
export const HISTORY_LIMIT = 500;

/** Body of GET /api/reading-list, /api/history and /api/loved. */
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
  /** Rated articles, most recently rated first; only loved ones if `loved`. */
  fetchHistory(options?: { loved?: boolean }): Promise<ArticleHeadline[]>;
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
  const ratings = new Map<number, Gesture>();
  const readLater = new Set<number>();
  const withRating = (article: ArticleCard): ArticleCard => ({
    ...article,
    rating: ratings.get(article.id) ?? null,
  });
  const headline = ({ contentHtml: _, ...rest }: ArticleCard): ArticleHeadline => rest;
  const known = (articleId: number) => {
    if (!articles.some((article) => article.id === articleId)) {
      throw new Error(`Unknown article ${articleId}`);
    }
  };
  const client: ReaderClient = {
    async fetchArticle(articleId) {
      const article = articles.find((item) => item.id === articleId);
      if (!article) throw new Error(`Unknown article ${articleId}`);
      return withRating(article);
    },
    async fetchQueue() {
      return articles.filter((article) => !ratings.has(article.id));
    },
    async fetchReadingList() {
      return articles
        .filter((article) => readLater.has(article.id))
        .map((article) => headline(withRating(article)));
    },
    async fetchHistory(options = {}) {
      const ids = [...ratings.entries()]
        .filter(([, gesture]) => !options.loved || gesture === "love")
        .map(([id]) => id)
        .reverse();
      return ids.flatMap((id) => {
        const article = articles.find((item) => item.id === id);
        return article ? [headline(withRating(article))] : [];
      });
    },
    async sendFeedback(request) {
      known(request.articleId);
      sent.push(request);
      // Re-inserted, so the map keeps the order in which articles were last rated.
      ratings.delete(request.articleId);
      ratings.set(request.articleId, request.gesture);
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
      ratings.delete(request.articleId);
      readLater.delete(request.articleId);
    },
  };
  return {
    client,
    sent: sent as readonly FeedbackRequest[],
    undone: undone as readonly UndoRequest[],
  };
}
