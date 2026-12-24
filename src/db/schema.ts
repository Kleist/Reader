import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  bigserial,
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  vector,
} from "drizzle-orm/pg-core";
import { exploreReasons } from "../shared/explore.ts";
import { gestures } from "../shared/feedback.ts";

export const sourceKind = pgEnum("source_kind", ["feed", "hackernews"]);
/**
 * What a feedback event records: a gesture, or `undo`, which cancels the
 * article's previous rating (the log is append-only, so undo is an event too).
 */
export const gesture = pgEnum("gesture", [...gestures, "undo"]);

/** A subscription, or a site on trial in Explore. Private data: lives only in the database, never in git. */
export const sources = pgTable(
  "sources",
  {
    id: bigserial({ mode: "number" }).primaryKey(),
    kind: sourceKind().notNull(),
    title: text().notNull(),
    /** Feed URL for kind=feed; ignored for kind=hackernews. */
    url: text(),
    enabled: boolean().notNull().default(true),
    /**
     * False for a site Explore found, until the owner likes one of its articles. Till then it
     * gets no new articles, and those it has show in Explore instead of the queue.
     */
    followed: boolean().notNull().default(true),
    /** Validators from the last feed response, sent back for a conditional GET. */
    etag: text(),
    lastModified: text(),
    lastFetchedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  // Postgres treats NULLs as distinct, so this only constrains sources that have a URL.
  (t) => [uniqueIndex("sources_url").on(t.url)],
);

export const articles = pgTable(
  "articles",
  {
    id: bigserial({ mode: "number" }).primaryKey(),
    sourceId: bigint({ mode: "number" })
      .notNull()
      .references(() => sources.id, { onDelete: "cascade" }),
    /** Stable id from the source (feed GUID, HN item id, Message-ID). */
    externalId: text().notNull(),
    /** Parent message id (e.g. Atom thr:in-reply-to ref) for mailing-list threading. */
    inReplyTo: text(),
    url: text(),
    title: text().notNull(),
    author: text(),
    contentHtml: text(),
    publishedAt: timestamp({ withTimezone: true }),
    fetchedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    readAt: timestamp({ withTimezone: true }),
    readLater: boolean().notNull().default(false),
    /** The READER_VERSION that read this article; an older one means it is due an update. */
    readerVersion: integer().notNull().default(0),
    /** When the stored text last changed. An embedding made before that is out of date. */
    contentChangedAt: timestamp({ withTimezone: true }),
    /**
     * The news story it is about, named by the id of the first article put in it (its own id
     * for a story with one article). Null until grouped, and always for mailing lists.
     */
    storyId: bigint({ mode: "number" }).references((): AnyPgColumn => articles.id, {
      onDelete: "set null",
    }),
  },
  (t) => [
    uniqueIndex("articles_source_external_id").on(t.sourceId, t.externalId),
    index("articles_unread").on(t.fetchedAt).where(sql`${t.readAt} is null`),
    index("articles_source_in_reply_to")
      .on(t.sourceId, t.inReplyTo)
      .where(sql`${t.inReplyTo} is not null`),
    index("articles_story").on(t.storyId),
  ],
);

/**
 * Append-only log of every gesture: the training data. Never update or delete rows.
 * `restrict` makes deleting a rated article (or its source) fail instead of silently
 * deleting training data: disable the source or strip `content_html` instead.
 */
export const feedbackEvents = pgTable(
  "feedback_events",
  {
    id: bigserial({ mode: "number" }).primaryKey(),
    articleId: bigint({ mode: "number" })
      .notNull()
      .references(() => articles.id, { onDelete: "restrict" }),
    gesture: gesture().notNull(),
    /** +1 or -1 for a gesture; null for undo, which has no label. */
    label: smallint(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("feedback_events_article").on(t.articleId),
    check("feedback_events_label", sql`${t.label} in (-1, 1)`),
    // Compared as text: a migration can't use a new enum value in the transaction that adds it.
    check(
      "feedback_events_undo_unlabelled",
      sql`(${t.label} is null) = (${t.gesture}::text = 'undo')`,
    ),
  ],
);

/** Length of every stored embedding; the embedding model is asked for exactly this many. */
export const EMBEDDING_DIMENSIONS = 1024;

/**
 * One embedding per article: its position in the embedding model's space, the
 * main input of the preference model. `model` names what produced it, so a
 * change of model can tell old embeddings from new ones.
 */
export const articleEmbeddings = pgTable("article_embeddings", {
  articleId: bigint({ mode: "number" })
    .primaryKey()
    .references(() => articles.id, { onDelete: "cascade" }),
  model: text().notNull(),
  embedding: vector({ dimensions: EMBEDDING_DIMENSIONS }).notNull(),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

/**
 * A trained preference model (logistic regression), newest row wins. Score of
 * an article = embedding · weights + bias + sourceBias[source id]; positive
 * means likely liked. Older rows are kept so a bad model can be compared or
 * rolled back. Derived data: can always be retrained from feedback_events.
 */
export const preferenceModels = pgTable("preference_models", {
  id: bigserial({ mode: "number" }).primaryKey(),
  trainedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  /** The newest feedback event it learned from; a newer one means it is out of date. */
  lastFeedbackEventId: bigint({ mode: "number" }).notNull(),
  exampleCount: integer().notNull(),
  /**
   * Rated articles with an embedding when it was trained, uncapped. Only ever
   * grows (ratings and their articles are never deleted), so a higher count
   * means a rated article got its embedding since.
   */
  ratedEmbeddedCount: integer().notNull(),
  /** The article_embeddings.model it was trained on; only those embeddings can be scored. */
  embeddingModel: text().notNull(),
  weights: vector({ dimensions: EMBEDDING_DIMENSIONS }).notNull(),
  bias: doublePrecision().notNull(),
  /** Learned offset per source id, as { "<source id>": number }. */
  sourceBias: jsonb().$type<Record<string, number>>().notNull(),
});

export const exploreReason = pgEnum("explore_reason", exploreReasons);

/**
 * A site Explore looked at, one row per site. Kept for good, so the same site
 * is not tried again once the owner has rated its posts. Private data, like
 * `sources`: it says what the owner reads.
 */
export const exploredSites = pgTable("explored_sites", {
  id: bigserial({ mode: "number" }).primaryKey(),
  /** Host name without `www.`, and the path for a Lemmy community: many share a host. */
  site: text().notNull().unique(),
  reason: exploreReason().notNull(),
  /** Title of the article that led here; null for a random pick. */
  viaTitle: text(),
  /** The source made for it, or null when no feed worth following was found there. */
  sourceId: bigint({ mode: "number" })
    .unique()
    .references(() => sources.id, { onDelete: "cascade" }),
  /** The article whose like made the owner follow it; undoing that like takes it back. */
  followedByArticleId: bigint({ mode: "number" }).references(() => articles.id, {
    onDelete: "set null",
  }),
  checkedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});
