ALTER TABLE "artist_release_checks_table" ADD COLUMN "attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "artist_release_checks_table" ADD COLUMN "retry_after" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "artist_release_checks_table" ADD COLUMN "last_error" varchar(500);