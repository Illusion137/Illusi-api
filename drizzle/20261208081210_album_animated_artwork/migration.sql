CREATE TYPE "animated_artwork_status" AS ENUM('found', 'none', 'failed');--> statement-breakpoint
CREATE TABLE "album_animated_artwork_table" (
	"album_id" uuid PRIMARY KEY,
	"applemusic_id" varchar(32) NOT NULL,
	"status" "animated_artwork_status" NOT NULL,
	"square_id" varchar(64),
	"square_width" integer,
	"square_height" integer,
	"tall_id" varchar(64),
	"tall_width" integer,
	"tall_height" integer,
	"square_source" varchar(512),
	"tall_source" varchar(512),
	"bg_color" varchar(6),
	"attempts" integer DEFAULT 0 NOT NULL,
	"error" text,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"next_check_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"modified_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "album_animated_artwork_next_check_at_idx" ON "album_animated_artwork_table" ("next_check_at");--> statement-breakpoint
CREATE INDEX "album_animated_artwork_square_id_idx" ON "album_animated_artwork_table" ("square_id") WHERE "square_id" is not null;--> statement-breakpoint
CREATE INDEX "album_animated_artwork_tall_id_idx" ON "album_animated_artwork_table" ("tall_id") WHERE "tall_id" is not null;--> statement-breakpoint
ALTER TABLE "album_animated_artwork_table" ADD CONSTRAINT "album_animated_artwork_table_album_id_albums_table_id_fkey" FOREIGN KEY ("album_id") REFERENCES "albums_table"("id") ON DELETE CASCADE;