CREATE TABLE "job_failures_table" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "job_failures_table_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"job" varchar(64) NOT NULL,
	"item" varchar(256),
	"error" text NOT NULL,
	"error_key" varchar(160) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "job_states_table" (
	"name" varchar(64) PRIMARY KEY,
	"state" varchar(16) NOT NULL,
	"current" text,
	"queue" integer,
	"processed" integer DEFAULT 0 NOT NULL,
	"failed" integer DEFAULT 0 NOT NULL,
	"recent" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"last_error_at" timestamp with time zone,
	"next_run_at" timestamp with time zone,
	"started_at" timestamp with time zone,
	"host" varchar(128),
	"heartbeat_at" timestamp with time zone,
	"paused" boolean DEFAULT false NOT NULL,
	"settings" jsonb DEFAULT '{}' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"modified_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "job_failures_job_key_idx" ON "job_failures_table" ("job","error_key");--> statement-breakpoint
CREATE INDEX "job_failures_created_at_idx" ON "job_failures_table" ("created_at");