CREATE TYPE "public"."website_status" AS ENUM('draft', 'live', 'paused');--> statement-breakpoint
CREATE TABLE "websites" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"agent_id" text NOT NULL,
	"status" "website_status" DEFAULT 'draft' NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "websites_organization_agent_uq" UNIQUE("organization_id","agent_id")
);
--> statement-breakpoint
ALTER TABLE "websites" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "websites" ADD CONSTRAINT "websites_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
-- Owners may read their organization's websites through the Supabase API (the app itself uses a privileged role).
CREATE POLICY "members can read" ON "websites" FOR SELECT TO authenticated USING (public.is_organization_member("organization_id"));
--> statement-breakpoint
-- An assigned agent becomes a website: switched on -> live, switched off -> paused. organization_agents is dropped in 0033.
INSERT INTO "websites" ("organization_id", "agent_id", "status", "created_at")
SELECT "organization_id", "agent_id", CASE WHEN "enabled" THEN 'live'::website_status ELSE 'paused'::website_status END, "created_at"
FROM "organization_agents"
ON CONFLICT DO NOTHING;
