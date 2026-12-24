ALTER TABLE "articles" ADD COLUMN "story_id" bigint;--> statement-breakpoint
ALTER TABLE "articles" ADD CONSTRAINT "articles_story_id_articles_id_fk" FOREIGN KEY ("story_id") REFERENCES "public"."articles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "articles_story" ON "articles" USING btree ("story_id");