CREATE TABLE "custom_albums_table" (
	"album_id" uuid PRIMARY KEY,
	"artwork_id" varchar(64),
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"modified_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "custom_albums_artwork_id_idx" ON "custom_albums_table" ("artwork_id") WHERE "artwork_id" is not null;--> statement-breakpoint
ALTER TABLE "custom_albums_table" ADD CONSTRAINT "custom_albums_table_album_id_albums_table_id_fkey" FOREIGN KEY ("album_id") REFERENCES "albums_table"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "custom_albums_table" ADD CONSTRAINT "custom_albums_table_created_by_users_table_id_fkey" FOREIGN KEY ("created_by") REFERENCES "users_table"("id") ON DELETE SET NULL;