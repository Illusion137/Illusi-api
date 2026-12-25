CREATE TABLE "track_animated_artwork_table" (
	"track_id" uuid PRIMARY KEY,
	"file_id" varchar(64) NOT NULL,
	"width" integer,
	"height" integer,
	"duration_ms" integer NOT NULL,
	"uploaded_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"modified_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "track_animated_artwork_file_id_idx" ON "track_animated_artwork_table" ("file_id");--> statement-breakpoint
ALTER TABLE "track_animated_artwork_table" ADD CONSTRAINT "track_animated_artwork_table_track_id_tracks_table_id_fkey" FOREIGN KEY ("track_id") REFERENCES "tracks_table"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "track_animated_artwork_table" ADD CONSTRAINT "track_animated_artwork_table_uploaded_by_users_table_id_fkey" FOREIGN KEY ("uploaded_by") REFERENCES "users_table"("id") ON DELETE SET NULL;