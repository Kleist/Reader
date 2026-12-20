ALTER TYPE "public"."gesture" ADD VALUE 'undo';--> statement-breakpoint
ALTER TABLE "feedback_events" ALTER COLUMN "label" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "feedback_events" ADD CONSTRAINT "feedback_events_undo_unlabelled" CHECK (("feedback_events"."label" is null) = ("feedback_events"."gesture"::text = 'undo'));