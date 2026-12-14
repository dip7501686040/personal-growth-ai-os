CREATE TYPE "public"."automation_kind" AS ENUM('agent', 'task');--> statement-breakpoint
CREATE TYPE "public"."automation_status" AS ENUM('draft', 'setup', 'live', 'paused');--> statement-breakpoint
CREATE TABLE "automations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"name" text NOT NULL,
	"kind" "automation_kind" DEFAULT 'agent' NOT NULL,
	"agent_id" text,
	"website_id" uuid,
	"phone" text DEFAULT '' NOT NULL,
	"status" "automation_status" DEFAULT 'draft' NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "automations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "automations" ADD CONSTRAINT "automations_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automations" ADD CONSTRAINT "automations_website_id_websites_id_fk" FOREIGN KEY ("website_id") REFERENCES "public"."websites"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "automations_organization_idx" ON "automations" USING btree ("organization_id");
--> statement-breakpoint
-- Owners may read their organization's automations through the Supabase API (the app uses a privileged role).
CREATE POLICY "members can read" ON "automations" FOR SELECT TO authenticated USING (public.is_organization_member("organization_id"));
