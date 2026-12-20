CREATE TYPE "public"."gesture" AS ENUM('swipeLeft', 'swipeRight', 'scrolledToEnd');--> statement-breakpoint
CREATE TYPE "public"."source_kind" AS ENUM('feed', 'hackernews');--> statement-breakpoint
CREATE TABLE "articles" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"source_id" bigint NOT NULL,
	"external_id" text NOT NULL,
	"url" text,
	"title" text NOT NULL,
	"author" text,
	"content_html" text,
	"published_at" timestamp with time zone,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
	"read_at" timestamp with time zone,
	"read_later" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "feedback_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"article_id" bigint NOT NULL,
	"gesture" "gesture" NOT NULL,
	"label" smallint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "feedback_events_label" CHECK ("feedback_events"."label" in (-1, 1))
);
--> statement-breakpoint
CREATE TABLE "sources" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"kind" "source_kind" NOT NULL,
	"title" text NOT NULL,
	"url" text,
	"enabled" boolean DEFAULT true NOT NULL,
	"last_fetched_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "articles" ADD CONSTRAINT "articles_source_id_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_events" ADD CONSTRAINT "feedback_events_article_id_articles_id_fk" FOREIGN KEY ("article_id") REFERENCES "public"."articles"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "articles_source_external_id" ON "articles" USING btree ("source_id","external_id");--> statement-breakpoint
CREATE INDEX "articles_unread" ON "articles" USING btree ("fetched_at") WHERE "articles"."read_at" is null;--> statement-breakpoint
CREATE INDEX "feedback_events_article" ON "feedback_events" USING btree ("article_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sources_url" ON "sources" USING btree ("url");