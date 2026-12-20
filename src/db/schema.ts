import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  boolean,
  check,
  index,
  pgEnum,
  pgTable,
  smallint,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { gestures } from "../shared/feedback.ts";

export const sourceKind = pgEnum("source_kind", ["feed", "hackernews"]);
export const gesture = pgEnum("gesture", gestures);

/** A subscription. Private data: lives only in the database, never in git. */
export const sources = pgTable(
  "sources",
  {
    id: bigserial({ mode: "number" }).primaryKey(),
    kind: sourceKind().notNull(),
    title: text().notNull(),
    /** Feed URL for kind=feed; ignored for kind=hackernews. */
    url: text(),
    enabled: boolean().notNull().default(true),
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
    url: text(),
    title: text().notNull(),
    author: text(),
    contentHtml: text(),
    publishedAt: timestamp({ withTimezone: true }),
    fetchedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    readAt: timestamp({ withTimezone: true }),
    readLater: boolean().notNull().default(false),
  },
  (t) => [
    uniqueIndex("articles_source_external_id").on(t.sourceId, t.externalId),
    index("articles_unread").on(t.fetchedAt).where(sql`${t.readAt} is null`),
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
    label: smallint().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("feedback_events_article").on(t.articleId),
    check("feedback_events_label", sql`${t.label} in (-1, 1)`),
  ],
);
