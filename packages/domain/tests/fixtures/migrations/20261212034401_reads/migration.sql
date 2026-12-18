CREATE SCHEMA "reads";
--> statement-breakpoint
CREATE TABLE "reads"."Article" (
	"id" uuid PRIMARY KEY,
	"type" text NOT NULL,
	CONSTRAINT "Article_id_type_unique" UNIQUE("id","type"),
	CONSTRAINT "Article_type_valid" CHECK ("type" IN ('Article'))
);
--> statement-breakpoint
CREATE TABLE "reads"."Article_version" (
	"id" uuid,
	"version" bigint,
	"words" double precision NOT NULL,
	"cites" text[] NOT NULL,
	CONSTRAINT "Article_version_pkey" PRIMARY KEY("id","version")
);
--> statement-breakpoint
CREATE TABLE "reads"."Notice" (
	"id" uuid PRIMARY KEY,
	"type" text NOT NULL,
	CONSTRAINT "Notice_id_type_unique" UNIQUE("id","type"),
	CONSTRAINT "Notice_type_valid" CHECK ("type" IN ('Notice'))
);
--> statement-breakpoint
CREATE TABLE "reads"."Notice_locale" (
	"id" uuid,
	"version" bigint,
	"locale" text,
	"headline_in_locale" text,
	"locale_base" boolean NOT NULL,
	"locale_revision" integer NOT NULL,
	"locale_lineage" text,
	CONSTRAINT "Notice_locale_pkey" PRIMARY KEY("id","version","locale")
);
--> statement-breakpoint
CREATE TABLE "reads"."notice_node" (
	"id" uuid PRIMARY KEY,
	"type" text NOT NULL,
	CONSTRAINT "notice_node_id_type_unique" UNIQUE("id","type")
);
--> statement-breakpoint
CREATE TABLE "reads"."notice_node_version" (
	"id" uuid,
	"version" bigint,
	"action" text NOT NULL,
	"timestamp" timestamp with time zone DEFAULT now() NOT NULL,
	"actor" text,
	CONSTRAINT "notice_node_version_pkey" PRIMARY KEY("id","version"),
	CONSTRAINT "notice_node_version_action_valid" CHECK ("action" IN ('create', 'update', 'delete'))
);
--> statement-breakpoint
CREATE TABLE "reads"."Notice_version" (
	"id" uuid,
	"version" bigint,
	"headline" text NOT NULL,
	"pinned" boolean NOT NULL,
	"open_statements" text,
	CONSTRAINT "Notice_version_pkey" PRIMARY KEY("id","version")
);
--> statement-breakpoint
CREATE TABLE "reads"."Person" (
	"id" uuid PRIMARY KEY,
	"type" text NOT NULL,
	CONSTRAINT "Person_id_type_unique" UNIQUE("id","type"),
	CONSTRAINT "Person_type_valid" CHECK ("type" IN ('Person'))
);
--> statement-breakpoint
CREATE TABLE "reads"."person_node" (
	"id" uuid PRIMARY KEY,
	"type" text NOT NULL,
	CONSTRAINT "person_node_id_type_unique" UNIQUE("id","type")
);
--> statement-breakpoint
CREATE TABLE "reads"."person_node_version" (
	"id" uuid,
	"version" bigint,
	"action" text NOT NULL,
	"timestamp" timestamp with time zone DEFAULT now() NOT NULL,
	"actor" text,
	CONSTRAINT "person_node_version_pkey" PRIMARY KEY("id","version"),
	CONSTRAINT "person_node_version_action_valid" CHECK ("action" IN ('create', 'update', 'delete'))
);
--> statement-breakpoint
CREATE TABLE "reads"."Person_version" (
	"id" uuid,
	"version" bigint,
	"name" text NOT NULL,
	"nickname" text,
	"address" jsonb NOT NULL,
	"open_statements" text,
	CONSTRAINT "Person_version_pkey" PRIMARY KEY("id","version")
);
--> statement-breakpoint
CREATE TABLE "reads"."Work" (
	"id" uuid PRIMARY KEY,
	"type" text NOT NULL,
	CONSTRAINT "Work_id_type_unique" UNIQUE("id","type"),
	CONSTRAINT "Work_type_valid" CHECK ("type" IN ('Work', 'Article'))
);
--> statement-breakpoint
CREATE TABLE "reads"."work_node" (
	"id" uuid PRIMARY KEY,
	"type" text NOT NULL,
	CONSTRAINT "work_node_id_type_unique" UNIQUE("id","type")
);
--> statement-breakpoint
CREATE TABLE "reads"."work_node_version" (
	"id" uuid,
	"version" bigint,
	"action" text NOT NULL,
	"timestamp" timestamp with time zone DEFAULT now() NOT NULL,
	"actor" text,
	CONSTRAINT "work_node_version_pkey" PRIMARY KEY("id","version"),
	CONSTRAINT "work_node_version_action_valid" CHECK ("action" IN ('create', 'update', 'delete'))
);
--> statement-breakpoint
CREATE TABLE "reads"."Work_version" (
	"id" uuid,
	"version" bigint,
	"title" text NOT NULL,
	"rating" double precision NOT NULL,
	"author" text NOT NULL,
	"published_at" double precision,
	"open_statements" text,
	CONSTRAINT "Work_version_pkey" PRIMARY KEY("id","version")
);
--> statement-breakpoint
ALTER TABLE "reads"."Article" ADD CONSTRAINT "Article_id_Work_id_fkey" FOREIGN KEY ("id") REFERENCES "reads"."Work"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "reads"."Article" ADD CONSTRAINT "Article_id_type_fk" FOREIGN KEY ("id","type") REFERENCES "reads"."Work"("id","type");--> statement-breakpoint
ALTER TABLE "reads"."Article_version" ADD CONSTRAINT "Article_version_id_Article_id_fkey" FOREIGN KEY ("id") REFERENCES "reads"."Article"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "reads"."Article_version" ADD CONSTRAINT "Article_version_Work_version_fk" FOREIGN KEY ("id","version") REFERENCES "reads"."Work_version"("id","version") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "reads"."Notice" ADD CONSTRAINT "Notice_id_notice_node_id_fkey" FOREIGN KEY ("id") REFERENCES "reads"."notice_node"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "reads"."Notice" ADD CONSTRAINT "Notice_id_type_fk" FOREIGN KEY ("id","type") REFERENCES "reads"."notice_node"("id","type");--> statement-breakpoint
ALTER TABLE "reads"."Notice_locale" ADD CONSTRAINT "Notice_locale_Notice_version_fk" FOREIGN KEY ("id","version") REFERENCES "reads"."Notice_version"("id","version") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "reads"."notice_node_version" ADD CONSTRAINT "notice_node_version_id_notice_node_id_fkey" FOREIGN KEY ("id") REFERENCES "reads"."notice_node"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "reads"."Notice_version" ADD CONSTRAINT "Notice_version_id_Notice_id_fkey" FOREIGN KEY ("id") REFERENCES "reads"."Notice"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "reads"."Notice_version" ADD CONSTRAINT "Notice_version_notice_node_version_fk" FOREIGN KEY ("id","version") REFERENCES "reads"."notice_node_version"("id","version") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "reads"."Person" ADD CONSTRAINT "Person_id_person_node_id_fkey" FOREIGN KEY ("id") REFERENCES "reads"."person_node"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "reads"."Person" ADD CONSTRAINT "Person_id_type_fk" FOREIGN KEY ("id","type") REFERENCES "reads"."person_node"("id","type");--> statement-breakpoint
ALTER TABLE "reads"."person_node_version" ADD CONSTRAINT "person_node_version_id_person_node_id_fkey" FOREIGN KEY ("id") REFERENCES "reads"."person_node"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "reads"."Person_version" ADD CONSTRAINT "Person_version_id_Person_id_fkey" FOREIGN KEY ("id") REFERENCES "reads"."Person"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "reads"."Person_version" ADD CONSTRAINT "Person_version_person_node_version_fk" FOREIGN KEY ("id","version") REFERENCES "reads"."person_node_version"("id","version") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "reads"."Work" ADD CONSTRAINT "Work_id_work_node_id_fkey" FOREIGN KEY ("id") REFERENCES "reads"."work_node"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "reads"."Work" ADD CONSTRAINT "Work_id_type_fk" FOREIGN KEY ("id","type") REFERENCES "reads"."work_node"("id","type");--> statement-breakpoint
ALTER TABLE "reads"."work_node_version" ADD CONSTRAINT "work_node_version_id_work_node_id_fkey" FOREIGN KEY ("id") REFERENCES "reads"."work_node"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "reads"."Work_version" ADD CONSTRAINT "Work_version_id_Work_id_fkey" FOREIGN KEY ("id") REFERENCES "reads"."Work"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "reads"."Work_version" ADD CONSTRAINT "Work_version_work_node_version_fk" FOREIGN KEY ("id","version") REFERENCES "reads"."work_node_version"("id","version") ON DELETE CASCADE;--> statement-breakpoint
CREATE VIEW "reads"."Article_view" AS (select "reads"."work_node_version"."id", "reads"."work_node_version"."version", "reads"."work_node_version"."action", "reads"."Work_version"."title", "reads"."Work_version"."rating", "reads"."Work_version"."author", "reads"."Work_version"."published_at", "reads"."Work_version"."open_statements", "reads"."Article_version"."words", "reads"."Article_version"."cites", "reads"."work_node_version"."timestamp", "version_zero"."timestamp" as "created_at" from "reads"."Article_version" inner join "reads"."work_node_version" on (("reads"."Article_version"."id" = "reads"."work_node_version"."id") and ("reads"."Article_version"."version" = "reads"."work_node_version"."version")) inner join "reads"."work_node" on "reads"."Article_version"."id" = "reads"."work_node"."id" inner join "reads"."Work_version" on (("reads"."Article_version"."id" = "reads"."Work_version"."id") and ("reads"."Article_version"."version" = "reads"."Work_version"."version")) inner join "reads"."work_node_version" "version_zero" on (("reads"."Article_version"."id" = "version_zero"."id") and ("version_zero"."version" = 0)) where not exists (select 1 from "reads"."work_node_version" "newer" where (("newer"."id" = "reads"."Article_version"."id") and ("newer"."version" > "reads"."Article_version"."version"))));--> statement-breakpoint
CREATE VIEW "reads"."Notice_view" AS (select "reads"."notice_node_version"."id", "reads"."notice_node_version"."version", "reads"."notice_node_version"."action", "reads"."Notice_version"."headline", "reads"."Notice_version"."pinned", "reads"."Notice_version"."open_statements", "reads"."notice_node_version"."timestamp", "version_zero"."timestamp" as "created_at" from "reads"."Notice_version" inner join "reads"."notice_node_version" on (("reads"."Notice_version"."id" = "reads"."notice_node_version"."id") and ("reads"."Notice_version"."version" = "reads"."notice_node_version"."version")) inner join "reads"."notice_node" on "reads"."Notice_version"."id" = "reads"."notice_node"."id" inner join "reads"."notice_node_version" "version_zero" on (("reads"."Notice_version"."id" = "version_zero"."id") and ("version_zero"."version" = 0)) where not exists (select 1 from "reads"."notice_node_version" "newer" where (("newer"."id" = "reads"."Notice_version"."id") and ("newer"."version" > "reads"."Notice_version"."version"))));--> statement-breakpoint
CREATE VIEW "reads"."Person_view" AS (select "reads"."person_node_version"."id", "reads"."person_node_version"."version", "reads"."person_node_version"."action", "reads"."Person_version"."name", "reads"."Person_version"."nickname", "reads"."Person_version"."address", "reads"."Person_version"."open_statements", "reads"."person_node_version"."timestamp", "version_zero"."timestamp" as "created_at" from "reads"."Person_version" inner join "reads"."person_node_version" on (("reads"."Person_version"."id" = "reads"."person_node_version"."id") and ("reads"."Person_version"."version" = "reads"."person_node_version"."version")) inner join "reads"."person_node" on "reads"."Person_version"."id" = "reads"."person_node"."id" inner join "reads"."person_node_version" "version_zero" on (("reads"."Person_version"."id" = "version_zero"."id") and ("version_zero"."version" = 0)) where not exists (select 1 from "reads"."person_node_version" "newer" where (("newer"."id" = "reads"."Person_version"."id") and ("newer"."version" > "reads"."Person_version"."version"))));--> statement-breakpoint
CREATE VIEW "reads"."Work_view" AS (select "reads"."work_node_version"."id", "reads"."work_node_version"."version", "reads"."work_node_version"."action", "reads"."Work_version"."title", "reads"."Work_version"."rating", "reads"."Work_version"."author", "reads"."Work_version"."published_at", "reads"."Work_version"."open_statements", "reads"."work_node_version"."timestamp", "version_zero"."timestamp" as "created_at" from "reads"."Work_version" inner join "reads"."work_node_version" on (("reads"."Work_version"."id" = "reads"."work_node_version"."id") and ("reads"."Work_version"."version" = "reads"."work_node_version"."version")) inner join "reads"."work_node" on "reads"."Work_version"."id" = "reads"."work_node"."id" inner join "reads"."work_node_version" "version_zero" on (("reads"."Work_version"."id" = "version_zero"."id") and ("version_zero"."version" = 0)) where not exists (select 1 from "reads"."work_node_version" "newer" where (("newer"."id" = "reads"."Work_version"."id") and ("newer"."version" > "reads"."Work_version"."version"))));