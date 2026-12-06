CREATE SCHEMA "domain";
--> statement-breakpoint
CREATE TABLE "domain"."Book" (
	"id" uuid PRIMARY KEY,
	"type" text NOT NULL,
	CONSTRAINT "Book_id_type_unique" UNIQUE("id","type"),
	CONSTRAINT "Book_type_valid" CHECK ("type" IN ('Book'))
);
--> statement-breakpoint
CREATE TABLE "domain"."Book_version" (
	"id" uuid,
	"version" bigint,
	"pages" integer NOT NULL,
	CONSTRAINT "Book_version_pkey" PRIMARY KEY("id","version"),
	CONSTRAINT "book_pages_positive" CHECK ("pages" > 0)
);
--> statement-breakpoint
CREATE TABLE "domain"."counter" (
	"id" uuid PRIMARY KEY,
	"type" text NOT NULL,
	CONSTRAINT "counter_id_type_unique" UNIQUE("id","type"),
	CONSTRAINT "counter_type_valid" CHECK ("type" IN ('counter'))
);
--> statement-breakpoint
CREATE TABLE "domain"."counter_version" (
	"id" uuid,
	"version" bigint,
	"title" text NOT NULL,
	"count" integer NOT NULL,
	CONSTRAINT "counter_version_pkey" PRIMARY KEY("id","version"),
	CONSTRAINT "counter_version_count_nonnegative" CHECK ("count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "domain"."document" (
	"hash" bytea PRIMARY KEY GENERATED ALWAYS AS (digest(document::text, 'sha256')) STORED,
	"document" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "domain"."node" (
	"id" uuid PRIMARY KEY,
	"type" text NOT NULL,
	CONSTRAINT "node_id_type_unique" UNIQUE("id","type")
);
--> statement-breakpoint
CREATE TABLE "domain"."node_version" (
	"id" uuid,
	"version" bigint,
	"action" text NOT NULL,
	"timestamp" timestamp with time zone DEFAULT now() NOT NULL,
	"actor" text,
	CONSTRAINT "node_version_pkey" PRIMARY KEY("id","version"),
	CONSTRAINT "node_version_action_valid" CHECK ("action" IN ('create', 'update', 'delete'))
);
--> statement-breakpoint
CREATE TABLE "domain"."outbox" (
	"seq" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "domain"."outbox_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"stream" text NOT NULL,
	"stream_version" bigint NOT NULL,
	"event_index" integer NOT NULL,
	"type" text NOT NULL,
	"payload" jsonb NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp with time zone,
	CONSTRAINT "outbox_stream_event_unique" UNIQUE("stream","stream_version","event_index")
);
--> statement-breakpoint
CREATE TABLE "domain"."Work" (
	"id" uuid PRIMARY KEY,
	"type" text NOT NULL,
	CONSTRAINT "Work_id_type_unique" UNIQUE("id","type"),
	CONSTRAINT "Work_type_valid" CHECK ("type" IN ('Work', 'Book'))
);
--> statement-breakpoint
CREATE TABLE "domain"."work_node" (
	"id" uuid PRIMARY KEY,
	"type" text NOT NULL,
	CONSTRAINT "work_node_id_type_unique" UNIQUE("id","type")
);
--> statement-breakpoint
CREATE TABLE "domain"."work_node_version" (
	"id" uuid,
	"version" bigint,
	"action" text NOT NULL,
	"timestamp" timestamp with time zone DEFAULT now() NOT NULL,
	"actor" text,
	CONSTRAINT "work_node_version_pkey" PRIMARY KEY("id","version"),
	CONSTRAINT "work_node_version_action_valid" CHECK ("action" IN ('create', 'update', 'delete'))
);
--> statement-breakpoint
CREATE TABLE "domain"."Work_version" (
	"id" uuid,
	"version" bigint,
	"title" text NOT NULL,
	"subtitle" text,
	"open_statements" text,
	CONSTRAINT "Work_version_pkey" PRIMARY KEY("id","version")
);
--> statement-breakpoint
CREATE INDEX "outbox_pending_idx" ON "domain"."outbox" ("seq") WHERE "published_at" IS NULL;--> statement-breakpoint
ALTER TABLE "domain"."Book" ADD CONSTRAINT "Book_id_Work_id_fkey" FOREIGN KEY ("id") REFERENCES "domain"."Work"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "domain"."Book" ADD CONSTRAINT "Book_id_type_fk" FOREIGN KEY ("id","type") REFERENCES "domain"."Work"("id","type") ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "domain"."Book_version" ADD CONSTRAINT "Book_version_id_Book_id_fkey" FOREIGN KEY ("id") REFERENCES "domain"."Book"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "domain"."Book_version" ADD CONSTRAINT "Book_version_Work_version_fk" FOREIGN KEY ("id","version") REFERENCES "domain"."Work_version"("id","version") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "domain"."counter" ADD CONSTRAINT "counter_id_node_id_fkey" FOREIGN KEY ("id") REFERENCES "domain"."node"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "domain"."counter" ADD CONSTRAINT "counter_id_type_fk" FOREIGN KEY ("id","type") REFERENCES "domain"."node"("id","type");--> statement-breakpoint
ALTER TABLE "domain"."counter_version" ADD CONSTRAINT "counter_version_id_counter_id_fkey" FOREIGN KEY ("id") REFERENCES "domain"."counter"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "domain"."counter_version" ADD CONSTRAINT "counter_version_node_version_fk" FOREIGN KEY ("id","version") REFERENCES "domain"."node_version"("id","version") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "domain"."node_version" ADD CONSTRAINT "node_version_id_node_id_fkey" FOREIGN KEY ("id") REFERENCES "domain"."node"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "domain"."Work" ADD CONSTRAINT "Work_id_work_node_id_fkey" FOREIGN KEY ("id") REFERENCES "domain"."work_node"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "domain"."Work" ADD CONSTRAINT "Work_id_type_fk" FOREIGN KEY ("id","type") REFERENCES "domain"."work_node"("id","type") ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "domain"."work_node_version" ADD CONSTRAINT "work_node_version_id_work_node_id_fkey" FOREIGN KEY ("id") REFERENCES "domain"."work_node"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "domain"."Work_version" ADD CONSTRAINT "Work_version_id_Work_id_fkey" FOREIGN KEY ("id") REFERENCES "domain"."Work"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "domain"."Work_version" ADD CONSTRAINT "Work_version_work_node_version_fk" FOREIGN KEY ("id","version") REFERENCES "domain"."work_node_version"("id","version") ON DELETE CASCADE;