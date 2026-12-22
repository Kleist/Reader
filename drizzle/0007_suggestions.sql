CREATE TYPE "public"."suggestion_reason" AS ENUM('random', 'liked', 'hackernews');--> statement-breakpoint
CREATE TYPE "public"."suggestion_status" AS ENUM('open', 'followed', 'dismissed', 'unusable');--> statement-breakpoint
CREATE TABLE "suggestions" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"site" text NOT NULL,
	"status" "suggestion_status" NOT NULL,
	"reason" "suggestion_reason" NOT NULL,
	"via_title" text,
	"title" text NOT NULL,
	"feed_url" text,
	"home_url" text,
	"latest" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "suggestions_site_unique" UNIQUE("site")
);
