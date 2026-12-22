CREATE TYPE "public"."explore_reason" AS ENUM('random', 'liked', 'hackernews');--> statement-breakpoint
CREATE TABLE "explored_sites" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"site" text NOT NULL,
	"reason" "explore_reason" NOT NULL,
	"via_title" text,
	"source_id" bigint,
	"followed_by_article_id" bigint,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "explored_sites_site_unique" UNIQUE("site"),
	CONSTRAINT "explored_sites_sourceId_unique" UNIQUE("source_id")
);
--> statement-breakpoint
ALTER TABLE "sources" ADD COLUMN "followed" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "explored_sites" ADD CONSTRAINT "explored_sites_source_id_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."sources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "explored_sites" ADD CONSTRAINT "explored_sites_followed_by_article_id_articles_id_fk" FOREIGN KEY ("followed_by_article_id") REFERENCES "public"."articles"("id") ON DELETE set null ON UPDATE no action;