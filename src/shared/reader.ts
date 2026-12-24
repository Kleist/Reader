import { z } from "zod";
import { foundSchema } from "./explore.ts";
import { feedbackFor, type Gesture, gestureForRestOfStory, gestures } from "./feedback.ts";

/**
 * The headline fields shared between the reading queue and the reading list.
 * Field types follow the `articles` table in src/db/schema.ts; dates travel as ISO 8601 strings.
 */
export const articleHeadlineSchema = z.object({
  id: z.number().int().positive(),
  title: z.string(),
  sourceId: z.number().int().positive(),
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
  /** Only in Explore: how the article's site was found. */
  found: foundSchema.optional(),
});
export type ArticleHeadline = z.infer<typeof articleHeadlineSchema>;

/** One email inside a grouped mailing-list thread card, in chronological order. */
export const threadMessageSchema = z.object({
  id: z.number().int().positive(),
  title: z.string(),
  author: z.string().nullable(),
  url: z.string().nullable(),
  publishedAt: z.iso.datetime({ offset: true }).nullable(),
  /** Untrusted HTML from the source: sanitize before rendering. */
  contentHtml: z.string().nullable(),
  /** True when this mail was already rated/read earlier: shown collapsed by default. */
  read: z.boolean(),
});
export type ThreadMessage = z.infer<typeof threadMessageSchema>;

/** Another article about the same news story as the one a card shows. */
export const storyArticleSchema = articleHeadlineSchema.pick({
  id: true,
  title: true,
  sourceTitle: true,
  author: true,
  url: true,
  publishedAt: true,
  rating: true,
});
export type StoryArticle = z.infer<typeof storyArticleSchema>;

/**
 * The client's view of the reading queue: what the reading view needs to show
 * one article and to report a gesture on it.
 */
export const articleCardSchema = articleHeadlineSchema.extend({
  /** Untrusted HTML from the source: sanitize before rendering. */
  contentHtml: z.string().nullable(),
  /** Present when multiple mailing-list messages share this card, oldest first. */
  messages: z.array(threadMessageSchema).optional(),
  /**
   * Present when there are other articles about the same story, newest first. Unrated ones
   * share this card; rated ones, of which only the newest are listed, mean the owner has
   * seen the story before. Their text is loaded when it is asked for.
   */
  story: z.array(storyArticleSchema).optional(),
});
export type ArticleCard = z.infer<typeof articleCardSchema>;

/**
 * The unread article IDs that rating a card applies to: all unread mails in a thread, else the
 * card itself and the unrated articles about the same story.
 */
export function unreadArticleIds(article: ArticleCard): number[] {
  if (article.messages && article.messages.length > 0) {
    const unread = article.messages.filter((m) => !m.read).map((m) => m.id);
    return unread.length > 0 ? unread : [article.id];
  }
  const story = article.story ?? [];
  return [article.id, ...story.filter((other) => other.rating === null).map((other) => other.id)];
}

/** The feedback a gesture on a card gives, one for each of its unread articles. */
export function feedbackForCard(article: ArticleCard, gesture: Gesture): FeedbackRequest[] {
  const rest = new Set(article.story?.map((other) => other.id));
  return unreadArticleIds(article).map((articleId) => ({
    articleId,
    gesture: rest.has(articleId) ? gestureForRestOfStory(gesture) : gesture,
  }));
}

/** Query string of GET /api/queue, /api/reading-list, /api/history and /api/loved. */
export const listQuerySchema = z.object({
  /** Only articles from the source with this id. */
  source: z
    .string()
    .regex(/^[1-9]\d*$/)
    .transform(Number)
    .pipe(z.number().int())
    .optional(),
});

/** Which articles a list holds: all of them, or those from one source. */
export type ListFilter = { sourceId?: number | undefined };

/** The article lists, by the name they have in the API and in navigation. */
export const articleLists = ["queue", "reading-list", "history", "loved"] as const;
export type ArticleList = (typeof articleLists)[number];

/** Query string of GET /api/source-counts. */
export const sourceCountsQuerySchema = z.object({ list: z.enum(articleLists) });

/** How many articles a list holds from one source. */
const sourceCountSchema = z.object({
  sourceId: z.number().int().positive(),
  count: z.number().int().positive(),
});
export type SourceCount = z.infer<typeof sourceCountSchema>;

/** Body of GET /api/source-counts. */
export const sourceCountsResponseSchema = z.object({
  /** Sources without articles in the list are left out. */
  counts: z.array(sourceCountSchema),
  /** The whole list. Less than the sum of `counts` when sources share a story's card. */
  total: z.number().int().nonnegative(),
});
export type SourceCounts = z.infer<typeof sourceCountsResponseSchema>;

/** Body of GET /api/articles/:id. */
export const articleResponseSchema = z.object({ article: articleCardSchema });

/** Body of GET /api/queue and /api/explore. */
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
  fetchQueue(filter?: ListFilter): Promise<ArticleCard[]>;
  /** Unrated articles from sites the owner does not follow, best first. */
  fetchExplore(): Promise<ArticleCard[]>;
  /** All articles marked for read later, most likely interesting first. */
  fetchReadingList(filter?: ListFilter): Promise<ArticleHeadline[]>;
  /** Rated articles, most recently rated first; only loved ones if `loved`. */
  fetchHistory(options?: ListFilter & { loved?: boolean }): Promise<ArticleHeadline[]>;
  /** How many articles each source has in a list, in full: lists themselves are capped. */
  fetchSourceCounts(list: ArticleList): Promise<SourceCounts>;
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
  const headline = ({
    contentHtml: _,
    messages: __,
    story: ___,
    ...rest
  }: ArticleCard): ArticleHeadline => rest;
  const knownIds = new Set(
    articles.flatMap((article) => [article.id, ...unreadArticleIds(article)]),
  );
  const matches = (article: ArticleCard, { sourceId }: ListFilter) =>
    sourceId === undefined || article.sourceId === sourceId;
  const known = (articleId: number) => {
    if (!knownIds.has(articleId)) {
      throw new Error(`Unknown article ${articleId}`);
    }
  };
  const client: ReaderClient = {
    async fetchArticle(articleId) {
      const article = articles.find((item) => item.id === articleId);
      if (!article) throw new Error(`Unknown article ${articleId}`);
      return withRating(article);
    },
    async fetchQueue(filter = {}) {
      return articles.filter(
        (article) =>
          !article.found &&
          !unreadArticleIds(article).every((id) => ratings.has(id)) &&
          matches(article, filter),
      );
    },
    async fetchExplore() {
      return articles.filter((article) => article.found && !ratings.has(article.id));
    },
    async fetchReadingList(filter = {}) {
      return articles
        .filter(
          (article) =>
            (readLater.has(article.id) ||
              unreadArticleIds(article).some((id) => readLater.has(id))) &&
            matches(article, filter),
        )
        .map((article) => headline(withRating(article)));
    },
    async fetchHistory(options = {}) {
      const ids = [...ratings.entries()]
        .filter(([, gesture]) => !options.loved || gesture === "love")
        .map(([id]) => id)
        .reverse();
      return ids.flatMap((id) => {
        const article = articles.find((item) => item.id === id);
        return article && matches(article, options) ? [headline(withRating(article))] : [];
      });
    },
    async fetchSourceCounts(list) {
      const rows = await {
        queue: () => client.fetchQueue(),
        "reading-list": () => client.fetchReadingList(),
        history: () => client.fetchHistory(),
        loved: () => client.fetchHistory({ loved: true }),
      }[list]();
      const counts = new Map<number, number>();
      for (const { sourceId } of rows) counts.set(sourceId, (counts.get(sourceId) ?? 0) + 1);
      return {
        counts: [...counts].map(([sourceId, count]) => ({ sourceId, count })),
        total: rows.length,
      };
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
