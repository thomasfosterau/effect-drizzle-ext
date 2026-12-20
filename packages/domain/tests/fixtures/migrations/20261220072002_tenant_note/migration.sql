CREATE TABLE "domain"."TenantNote" (
	"id" uuid PRIMARY KEY,
	"type" text NOT NULL,
	CONSTRAINT "TenantNote_id_type_unique" UNIQUE("id","type"),
	CONSTRAINT "TenantNote_type_valid" CHECK ("type" IN ('TenantNote'))
);
--> statement-breakpoint
CREATE TABLE "domain"."tenant_note_node" (
	"id" uuid PRIMARY KEY,
	"type" text NOT NULL,
	CONSTRAINT "tenant_note_node_id_type_unique" UNIQUE("id","type")
);
--> statement-breakpoint
CREATE TABLE "domain"."tenant_note_node_version" (
	"id" uuid,
	"version" bigint,
	"action" text NOT NULL,
	"timestamp" timestamp with time zone DEFAULT now() NOT NULL,
	"actor" text,
	CONSTRAINT "tenant_note_node_version_pkey" PRIMARY KEY("id","version"),
	CONSTRAINT "tenant_note_node_version_action_valid" CHECK ("action" IN ('create', 'update', 'delete'))
);
--> statement-breakpoint
CREATE TABLE "domain"."TenantNote_version" (
	"id" uuid,
	"version" bigint,
	"text" text NOT NULL,
	"tenant_id" text NOT NULL,
	"open_statements" text,
	CONSTRAINT "TenantNote_version_pkey" PRIMARY KEY("id","version")
);
--> statement-breakpoint
ALTER TABLE "domain"."TenantNote" ADD CONSTRAINT "TenantNote_id_tenant_note_node_id_fkey" FOREIGN KEY ("id") REFERENCES "domain"."tenant_note_node"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "domain"."TenantNote" ADD CONSTRAINT "TenantNote_id_type_fk" FOREIGN KEY ("id","type") REFERENCES "domain"."tenant_note_node"("id","type");--> statement-breakpoint
ALTER TABLE "domain"."tenant_note_node_version" ADD CONSTRAINT "tenant_note_node_version_id_tenant_note_node_id_fkey" FOREIGN KEY ("id") REFERENCES "domain"."tenant_note_node"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "domain"."TenantNote_version" ADD CONSTRAINT "TenantNote_version_id_TenantNote_id_fkey" FOREIGN KEY ("id") REFERENCES "domain"."TenantNote"("id") ON DELETE CASCADE ON UPDATE CASCADE;--> statement-breakpoint
ALTER TABLE "domain"."TenantNote_version" ADD CONSTRAINT "TenantNote_version_tenant_note_node_version_fk" FOREIGN KEY ("id","version") REFERENCES "domain"."tenant_note_node_version"("id","version") ON DELETE CASCADE;