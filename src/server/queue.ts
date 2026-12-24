import {
  and,
  count,
  countDistinct,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  not,
  or,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { Hono } from "hono";
import type { Executor } from "../db/client.ts";
import { articleEmbeddings, articles, feedbackEvents, sources } from "../db/schema.ts";
import { feedbackFor, type Gesture, gestures } from "../shared/feedback.ts";
import {
  type ArticleCard,
  type ArticleHeadline,
  type ArticleList,
  type FeedbackRequest,
  feedbackRequestSchema,
  HISTORY_LIMIT,
  type ListFilter,
  listQuerySchema,
  type SourceCounts,
  type StoryArticle,
  sourceCountsQuerySchema,
  type UndoRequest,
  undoRequestSchema,
} from "../shared/reader.ts";
import {
  groupKeyFor,
  groupThreadCards,
  isNumberedPatch,
  isPatchSubject,
  joinsSeries,
  type ThreadCandidate,
} from "../shared/threads.ts";
import { followSourceOf, unfollowSourceOf } from "./explore/follow.ts";
import { latestModel } from "./ranking/train.ts";

/**
 * The most articles one queue response carries. Each carries its full HTML, so
 * the page is kept small for phones; the client asks again as it runs low.
 */
export const QUEUE_LIMIT = 30;

/**
 * How much age counts against an article, in the model's units (log-odds)
 * per step of ln(1 + age in days): a day costs 0.7, a week 2.1, a month 3.4.
 * News goes stale, so a slightly less liked article from today beats a
 * liked one from last month.
 */
export const RECENCY_WEIGHT = 1;

/**
 * The model's score is clamped to ±this before the age penalty, so a strong
 * like can't keep a stale article on top: at most about two months' worth.
 */
export const SCORE_LIMIT = 4;

type Model = Awaited<ReturnType<typeof latestModel>>;

/**
 * SQL expression for the model's logit for an article, or null before there is
 * a model, and for articles not embedded yet (or embedded by another embedding
 * model than the one it was trained on).
 */
function modelLogit(model: Model) {
  // `<#>` is pgvector's negative inner product.
  return model
    ? sql<number | null>`case when ${articleEmbeddings.model} = ${model.embeddingModel}
        then -(${articleEmbeddings.embedding} <#> ${JSON.stringify(model.weights)}::vector)
          + ${model.bias}::float8
          + coalesce((${JSON.stringify(model.sourceBias)}::jsonb ->> ${articles.sourceId}::text)::float8, 0)
        end`
    : sql<number | null>`null::float8`;
}

/** SQL expression for an article's clamped preference score from `model`; 0 when it has none. */
function preferenceScore(model: Model) {
  return sql`least(greatest(coalesce(${modelLogit(model)}, 0), ${-SCORE_LIMIT}::float8), ${SCORE_LIMIT}::float8)`;
}

/** The article's latest feedback event: a gesture, `undo`, or null when never rated. */
const latestGesture = sql<string | null>`(
  select ${feedbackEvents.gesture} from ${feedbackEvents}
  where ${feedbackEvents.articleId} = ${articles.id}
  order by ${feedbackEvents.id} desc limit 1
)::text`;

/** SQL condition: never rated, or the latest rating was undone. */
export const isUnrated = sql<boolean>`coalesce(${latestGesture}, 'undo') = 'undo'`;

/** Columns every headline carries. Needs `sources` and `article_embeddings` joined. */
function headlineColumns(model: Model) {
  return {
    id: articles.id,
    title: articles.title,
    sourceId: articles.sourceId,
    sourceTitle: sources.title,
    author: articles.author,
    url: articles.url,
    publishedAt: articles.publishedAt,
    latestGesture,
    logit: modelLogit(model),
  };
}

type HeadlineRow = {
  publishedAt: Date | null;
  latestGesture: string | null;
  logit: number | null;
};

const sigmoid = (z: number) => 1 / (1 + Math.exp(-z));

function toRating(latest: string | null): Gesture | null {
  return gestures.find((gesture) => gesture === latest) ?? null;
}

/** Turns a row selected with headlineColumns into what the API sends. */
function toHeadline<T extends HeadlineRow>({ latestGesture, logit, publishedAt, ...rest }: T) {
  return {
    ...rest,
    publishedAt: publishedAt?.toISOString() ?? null,
    rating: toRating(latestGesture),
    score: logit === null ? null : sigmoid(Number(logit)),
  };
}

const MAX_THREAD_DEPTH = 20;
/** The most mails loaded to complete the threads of the queue candidates. */
const MAX_THREAD_ROWS = 1000;

async function loadThreadMembers(
  db: Executor,
  candidates: readonly ThreadCandidate[],
): Promise<ThreadCandidate[]> {
  const byId = new Map<number, ThreadCandidate>();
  for (const row of candidates) byId.set(row.id, row);

  const maxRows = candidates.length + MAX_THREAD_ROWS;
  const fetchedParents = new Set<string>();
  const fetchedChildren = new Set<string>();
  let frontier: ThreadCandidate[] = [...candidates];

  for (
    let depth = 0;
    depth < MAX_THREAD_DEPTH && frontier.length > 0 && byId.size < maxRows;
    depth++
  ) {
    const parentIdsBySource = new Map<number, Set<string>>();
    const childKeysBySource = new Map<number, Set<string>>();

    for (const row of frontier) {
      if (row.inReplyTo && (!isPatchSubject(row.title) || isNumberedPatch(row.title))) {
        const key = `${row.sourceId}\0${row.inReplyTo}`;
        if (!fetchedParents.has(key)) {
          fetchedParents.add(key);
          let set = parentIdsBySource.get(row.sourceId);
          if (!set) {
            set = new Set<string>();
            parentIdsBySource.set(row.sourceId, set);
          }
          set.add(row.inReplyTo);
        }
      }
      // The parent's other replies too: they belong together even if it was never fetched.
      const sharesParent = row.inReplyTo && parentIdsBySource.get(row.sourceId)?.has(row.inReplyTo);
      for (const externalId of [row.externalId, ...(sharesParent ? [row.inReplyTo] : [])]) {
        const childKey = `${row.sourceId}\0${externalId}`;
        if (externalId === null || fetchedChildren.has(childKey)) continue;
        fetchedChildren.add(childKey);
        let set = childKeysBySource.get(row.sourceId);
        if (!set) {
          set = new Set<string>();
          childKeysBySource.set(row.sourceId, set);
        }
        set.add(externalId);
      }
    }

    const sourceIds = new Set<number>([...parentIdsBySource.keys(), ...childKeysBySource.keys()]);
    if (sourceIds.size === 0) break;

    const conditions = [];
    for (const sourceId of sourceIds) {
      const parentIds = [...(parentIdsBySource.get(sourceId) ?? [])];
      const childKeys = [...(childKeysBySource.get(sourceId) ?? [])];
      const match =
        parentIds.length > 0 && childKeys.length > 0
          ? or(inArray(articles.externalId, parentIds), inArray(articles.inReplyTo, childKeys))
          : parentIds.length > 0
            ? inArray(articles.externalId, parentIds)
            : inArray(articles.inReplyTo, childKeys);
      conditions.push(and(eq(articles.sourceId, sourceId), match));
    }

    const remaining = maxRows - byId.size;
    if (remaining <= 0) break;

    const found = await db
      .select({
        id: articles.id,
        sourceId: articles.sourceId,
        externalId: articles.externalId,
        inReplyTo: articles.inReplyTo,
        title: articles.title,
        sourceTitle: sources.title,
        author: articles.author,
        url: articles.url,
        publishedAt: articles.publishedAt,
        fetchedAt: articles.fetchedAt,
        contentHtml: articles.contentHtml,
        read: sql<boolean>`coalesce(${latestGesture}, 'undo') <> 'undo'`,
      })
      .from(articles)
      .innerJoin(sources, eq(sources.id, articles.sourceId))
      .where(or(...conditions))
      .limit(remaining + byId.size);

    const mailKey = (sourceId: number, externalId: string | null) => `${sourceId}\0${externalId}`;
    const mails = new Map(
      [...byId.values(), ...found].map((mail) => [mailKey(mail.sourceId, mail.externalId), mail]),
    );
    const nextFrontier: ThreadCandidate[] = [];
    for (const row of found) {
      if (byId.has(row.id)) continue;
      if (byId.size >= maxRows) break;
      const requestedAsParent = parentIdsBySource.get(row.sourceId)?.has(row.externalId) ?? false;
      // Leave out patches that start their own card, such as a new version sent in reply.
      if (!requestedAsParent && isPatchSubject(row.title)) {
        const parent = mails.get(mailKey(row.sourceId, row.inReplyTo));
        if (!joinsSeries(row, parent)) continue;
      }
      const candidate: ThreadCandidate = { ...row, rating: null, score: null };
      byId.set(row.id, candidate);
      nextFrontier.push(candidate);
    }
    frontier = nextFrontier;
  }

  return [...byId.values()];
}

/** The most rated articles listed on a story's card: a long-running story can have hundreds. */
const MAX_RATED_IN_STORY = 5;

/**
 * The articles of some stories, newest first: every unrated one the queue would show, since
 * they are rated with the card, and the latest few rated ones.
 */
async function loadStories(
  db: Executor,
  storyIds: readonly number[],
): Promise<Map<number, StoryArticle[]>> {
  const stories = new Map<number, StoryArticle[]>();
  if (storyIds.length === 0) return stories;
  const rows = await db
    .select({
      storyId: articles.storyId,
      id: articles.id,
      title: articles.title,
      sourceTitle: sources.title,
      author: articles.author,
      url: articles.url,
      publishedAt: articles.publishedAt,
      latestGesture,
    })
    .from(articles)
    .innerJoin(sources, eq(sources.id, articles.sourceId))
    .where(
      and(
        inArray(articles.storyId, [...storyIds]),
        or(not(isUnrated), and(eq(sources.enabled, true), eq(sources.followed, true))),
      ),
    )
    .orderBy(
      desc(sql`coalesce(${articles.publishedAt}, ${articles.fetchedAt})`),
      desc(articles.id),
    );
  for (const { storyId, latestGesture: gesture, publishedAt, ...row } of rows) {
    if (storyId === null) continue;
    const article = {
      ...row,
      publishedAt: publishedAt?.toISOString() ?? null,
      rating: toRating(gesture),
    };
    const story = stories.get(storyId) ?? [];
    const rated = story.filter(({ rating }) => rating !== null).length;
    if (article.rating !== null && rated >= MAX_RATED_IN_STORY) continue;
    stories.set(storyId, [...story, article]);
  }
  return stories;
}

/** SQL condition for the articles a list is filtered to; undefined (no condition) for all. */
function matchesFilter({ sourceId }: ListFilter) {
  return sourceId === undefined ? undefined : eq(articles.sourceId, sourceId);
}

/**
 * Unrated articles from enabled sources, best first: by the latest
 * preference model's score minus an age penalty. An article is unrated when
 * it has no feedback, or when its latest feedback is an undo. Before there is
 * a model, and for articles not embedded yet (or embedded by another embedding
 * model than the one it was trained on), the score is 0, which leaves newest
 * first. With `followed` false, from the sites on trial in Explore instead.
 * A mailing-list thread or patch series is one card, including previously read messages so they can be uncollapsed.
 * So is a news story: its best unrated article, with the others about it, rated or not.
 */
export async function loadQueue(
  db: Executor,
  {
    limit = QUEUE_LIMIT,
    followed = true,
    ...filter
  }: ListFilter & { limit?: number; followed?: boolean } = {},
): Promise<ArticleCard[]> {
  const model = await latestModel(db);
  const ageDays = sql`greatest(0, extract(epoch from now() - coalesce(${articles.publishedAt}, ${articles.fetchedAt})) / 86400.0)`;
  const preference = preferenceScore(model);
  const selectCandidates = (candidateLimit: number) =>
    db
      .select({
        ...headlineColumns(model),
        externalId: articles.externalId,
        inReplyTo: articles.inReplyTo,
        fetchedAt: articles.fetchedAt,
        contentHtml: articles.contentHtml,
        storyId: articles.storyId,
      })
      .from(articles)
      .innerJoin(sources, eq(sources.id, articles.sourceId))
      .leftJoin(articleEmbeddings, eq(articleEmbeddings.articleId, articles.id))
      .where(
        and(
          eq(sources.enabled, true),
          eq(sources.followed, followed),
          isUnrated,
          matchesFilter(filter),
        ),
      )
      .orderBy(
        desc(sql`${preference} - ${RECENCY_WEIGHT}::float8 * ln(1 + ${ageDays})`),
        desc(sql`coalesce(${articles.publishedAt}, ${articles.fetchedAt})`),
        desc(articles.id),
      )
      .limit(candidateLimit);

  // One long thread or story can fill all the candidates, so take more until there are enough cards.
  for (let candidateLimit = Math.max(limit * 4, 100); ; candidateLimit *= 2) {
    const rows = await selectCandidates(candidateLimit);
    // An article of a story leads its card if none ranks higher. Explore has no stories; an article
    // there can still have one, from when its site was followed.
    const storyOfLead = new Map<number, number>();
    const ledStories = new Set<number>();
    const leads = rows.filter(({ id, storyId }) => {
      if (!followed || storyId === null) return true;
      if (ledStories.has(storyId)) return false;
      ledStories.add(storyId);
      storyOfLead.set(id, storyId);
      return true;
    });
    const candidates: ThreadCandidate[] = leads.map(
      ({ latestGesture: gesture, logit, storyId: _, ...row }) => ({
        ...row,
        rating: toRating(gesture),
        score: logit === null ? null : sigmoid(Number(logit)),
        read: false,
      }),
    );
    const cards = groupThreadCards(candidates, await loadThreadMembers(db, candidates), limit);
    if (cards.length < limit && rows.length === candidateLimit) continue;
    const stories = await loadStories(
      db,
      cards.flatMap((card) => storyOfLead.get(card.id) ?? []),
    );
    return cards.map((card) => {
      // A mailing-list thread has a card of its own kind.
      if (card.messages) return card;
      const story = stories
        .get(storyOfLead.get(card.id) ?? 0)
        ?.filter((article) => article.id !== card.id);
      return story?.length ? { ...card, story } : card;
    });
  }
}

/**
 * Loads one article with its full HTML by id, regardless of source enabled
 * state or read status so saved articles from disabled sources still open.
 */
export async function loadArticle(db: Executor, id: number): Promise<ArticleCard | null> {
  const model = await latestModel(db);
  const [row] = await db
    .select({ ...headlineColumns(model), contentHtml: articles.contentHtml })
    .from(articles)
    .innerJoin(sources, eq(sources.id, articles.sourceId))
    .leftJoin(articleEmbeddings, eq(articleEmbeddings.articleId, articles.id))
    .where(eq(articles.id, id));
  return row ? toHeadline(row) : null;
}

/**
 * All articles marked for read later, ordered with the most likely interesting
 * article at the top (by preference model score, falling back to newest first).
 */
export async function loadReadingList(
  db: Executor,
  filter: ListFilter = {},
): Promise<ArticleHeadline[]> {
  const model = await latestModel(db);
  const preference = preferenceScore(model);
  const rows = await db
    .select(headlineColumns(model))
    .from(articles)
    .innerJoin(sources, eq(sources.id, articles.sourceId))
    .leftJoin(articleEmbeddings, eq(articleEmbeddings.articleId, articles.id))
    .where(and(eq(articles.readLater, true), matchesFilter(filter)))
    .orderBy(
      desc(sql`${preference}`),
      desc(sql`coalesce(${articles.publishedAt}, ${articles.fetchedAt})`),
      desc(articles.id),
    );
  return rows.map(toHeadline);
}

/**
 * Rated articles (latest event not an undo), most recently rated first. Only
 * loved ones when `loved`. Includes articles from disabled sources: the owner
 * rated them.
 */
export async function loadHistory(
  db: Executor,
  {
    loved = false,
    limit = HISTORY_LIMIT,
    ...filter
  }: ListFilter & { loved?: boolean; limit?: number } = {},
): Promise<ArticleHeadline[]> {
  const model = await latestModel(db);
  const latest = db
    .selectDistinctOn([feedbackEvents.articleId], {
      articleId: feedbackEvents.articleId,
      gesture: sql<string>`${feedbackEvents.gesture}::text`.as("latest_gesture"),
      eventId: sql<number>`${feedbackEvents.id}`.as("latest_event_id"),
    })
    .from(feedbackEvents)
    .orderBy(feedbackEvents.articleId, desc(feedbackEvents.id))
    .as("latest");
  const rows = await db
    // The latest gesture is already at hand: no need for the per-row subquery.
    .select({ ...headlineColumns(model), latestGesture: latest.gesture })
    .from(latest)
    .innerJoin(articles, eq(articles.id, latest.articleId))
    .innerJoin(sources, eq(sources.id, articles.sourceId))
    .leftJoin(articleEmbeddings, eq(articleEmbeddings.articleId, articles.id))
    .where(
      and(loved ? eq(latest.gesture, "love") : ne(latest.gesture, "undo"), matchesFilter(filter)),
    )
    .orderBy(desc(latest.eventId))
    .limit(limit);
  return rows.map(toHeadline);
}

/**
 * How many cards each source has in the whole queue. Mailing-list threads
 * count once, grouped by the same rule as the cards (groupKeyFor), and so do
 * stories, though a story counts for each source that has an article in it.
 */
async function countQueueCards(db: Executor): Promise<SourceCounts> {
  const reply = alias(articles, "reply");
  const hasReplies = sql`exists (
    select 1 from ${articles} as ${sql.identifier("reply")}
    where ${reply.sourceId} = ${articles.sourceId} and ${reply.inReplyTo} = ${articles.externalId}
  )`;
  const inQueue = and(eq(sources.enabled, true), eq(sources.followed, true));
  const cards = countDistinct(sql`coalesce(${articles.storyId}, ${articles.id})`);
  const isSingle = and(inQueue, isUnrated, isNull(articles.inReplyTo), not(hasReplies));
  const single = await db
    .select({ sourceId: articles.sourceId, count: cards })
    .from(articles)
    .innerJoin(sources, eq(sources.id, articles.sourceId))
    .where(isSingle)
    .groupBy(articles.sourceId);
  // Not the sum of those: sources can share a story.
  const [all] = await db
    .select({ count: cards })
    .from(articles)
    .innerJoin(sources, eq(sources.id, articles.sourceId))
    .where(isSingle);
  let total = all?.count ?? 0;
  // Rated mails with replies are needed too: they link unrated replies to their thread.
  const mails = await db
    .select({
      sourceId: articles.sourceId,
      externalId: articles.externalId,
      inReplyTo: articles.inReplyTo,
      title: articles.title,
      unrated: isUnrated,
    })
    .from(articles)
    .innerJoin(sources, eq(sources.id, articles.sourceId))
    .where(and(inQueue, or(hasReplies, and(isNotNull(articles.inReplyTo), isUnrated))));

  const mailsBySource = new Map<number, Map<string, (typeof mails)[number]>>();
  for (const mail of mails) {
    const bySource = mailsBySource.get(mail.sourceId) ?? new Map();
    mailsBySource.set(mail.sourceId, bySource.set(mail.externalId, mail));
  }
  const counts = new Map(single.map((row) => [row.sourceId, row.count]));
  for (const [sourceId, byExternalId] of mailsBySource) {
    const threads = new Set<string>();
    for (const mail of byExternalId.values()) {
      if (mail.unrated) threads.add(groupKeyFor(mail, byExternalId));
    }
    total += threads.size;
    if (threads.size > 0) counts.set(sourceId, (counts.get(sourceId) ?? 0) + threads.size);
  }
  return { counts: [...counts].map(([sourceId, count]) => ({ sourceId, count })), total };
}

/** How many articles each source has in a list, without the list's own cap. */
export async function loadSourceCounts(db: Executor, list: ArticleList): Promise<SourceCounts> {
  if (list === "queue") return countQueueCards(db);
  const inList = {
    "reading-list": eq(articles.readLater, true),
    history: sql`${latestGesture} <> 'undo'`,
    loved: sql`${latestGesture} = 'love'`,
  }[list];
  const counts = await db
    .select({ sourceId: articles.sourceId, count: count() })
    .from(articles)
    .where(inList)
    .groupBy(articles.sourceId);
  return { counts, total: counts.reduce((sum, row) => sum + row.count, 0) };
}

/**
 * Stores a gesture as training data and applies what it means to the article
 * (read, saved for later). Liking an article from Explore makes its site one of
 * the owner's sources. Returns false if the article does not exist.
 *
 * A second gesture on the same article (another tab, a retry after a lost
 * response) is stored too, not refused: the log keeps what happened, and
 * training uses each article's latest event.
 */
export async function recordFeedback(db: Executor, request: FeedbackRequest): Promise<boolean> {
  const feedback = feedbackFor(request.gesture);
  return db.transaction(async (tx) => {
    const [article] = await tx
      .select({ id: articles.id, sourceId: articles.sourceId })
      .from(articles)
      .where(eq(articles.id, request.articleId))
      // Serializes with undoFeedback, which reads the latest event under the same lock.
      .for("update");
    if (!article) return false;
    await tx
      .insert(feedbackEvents)
      .values({ articleId: article.id, gesture: request.gesture, label: feedback.label });
    if (feedback.label === 1) await followSourceOf(tx, article);
    if (feedback.markRead || feedback.readLater) {
      await tx
        .update(articles)
        .set({
          ...(feedback.markRead && {
            readAt: sql`coalesce(${articles.readAt}, now())`,
            readLater: false,
          }),
          ...(feedback.readLater && { readLater: true }),
        })
        .where(eq(articles.id, article.id));
    }
    return true;
  });
}

/**
 * Cancels an article's latest rating: appends an undo event, so training
 * treats the article as unrated, and puts it back in the queue (unread, not
 * saved for later). A site followed because of the rating goes back to Explore.
 * Ratings only come from lists where articles are
 * unrated, so there is no earlier state to restore. Undoing an article that
 * has no rating, or whose rating is already undone, changes nothing. Returns
 * false if the article does not exist.
 */
export async function undoFeedback(db: Executor, { articleId }: UndoRequest): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [article] = await tx
      .select({ id: articles.id })
      .from(articles)
      .where(eq(articles.id, articleId))
      .for("update");
    if (!article) return false;
    const [latest] = await tx
      .select({ gesture: feedbackEvents.gesture })
      .from(feedbackEvents)
      .where(eq(feedbackEvents.articleId, article.id))
      .orderBy(desc(feedbackEvents.id))
      .limit(1);
    if (!latest || latest.gesture === "undo") return true;
    await tx.insert(feedbackEvents).values({ articleId: article.id, gesture: "undo", label: null });
    await unfollowSourceOf(tx, article.id);
    await tx
      .update(articles)
      .set({ readAt: null, readLater: false })
      .where(eq(articles.id, article.id));
    return true;
  });
}

/** The reading queue API, mounted at /api behind the session guard. */
export function queueRoutes(db: Executor) {
  const app = new Hono();

  app.get("/articles/:id", async (c) => {
    const rawId = c.req.param("id");
    if (!/^[1-9]\d*$/.test(rawId)) return c.json({ error: "Invalid article id" }, 400);
    const id = Number(rawId);
    if (!Number.isSafeInteger(id)) return c.json({ error: "Invalid article id" }, 400);
    const article = await loadArticle(db, id);
    if (!article) return c.json({ error: "Unknown article" }, 404);
    return c.json({ article });
  });

  const lists: Record<string, (filter: ListFilter) => Promise<ArticleHeadline[]>> = {
    "/queue": (filter) => loadQueue(db, filter),
    "/reading-list": (filter) => loadReadingList(db, filter),
    "/history": (filter) => loadHistory(db, filter),
    "/loved": (filter) => loadHistory(db, { ...filter, loved: true }),
  };
  for (const [path, load] of Object.entries(lists)) {
    app.get(path, async (c) => {
      const query = listQuerySchema.safeParse(c.req.query());
      if (!query.success) return c.json({ error: "Invalid source id" }, 400);
      return c.json({ articles: await load({ sourceId: query.data.source }) });
    });
  }

  app.get("/source-counts", async (c) => {
    const query = sourceCountsQuerySchema.safeParse(c.req.query());
    if (!query.success) return c.json({ error: "Invalid list" }, 400);
    return c.json(await loadSourceCounts(db, query.data.list));
  });

  app.post("/feedback", async (c) => {
    const body = feedbackRequestSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!body.success) return c.json({ error: "Invalid feedback" }, 400);
    if (!(await recordFeedback(db, body.data))) return c.json({ error: "Unknown article" }, 404);
    return c.body(null, 204);
  });

  app.post("/feedback/undo", async (c) => {
    const body = undoRequestSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!body.success) return c.json({ error: "Invalid undo" }, 400);
    if (!(await undoFeedback(db, body.data))) return c.json({ error: "Unknown article" }, 404);
    return c.body(null, 204);
  });

  return app;
}
