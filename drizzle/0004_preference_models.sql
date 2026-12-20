CREATE TABLE "preference_models" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"trained_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_feedback_event_id" bigint NOT NULL,
	"example_count" integer NOT NULL,
	"rated_embedded_count" integer NOT NULL,
	"embedding_model" text NOT NULL,
	"weights" vector(1024) NOT NULL,
	"bias" double precision NOT NULL,
	"source_bias" jsonb NOT NULL
);
