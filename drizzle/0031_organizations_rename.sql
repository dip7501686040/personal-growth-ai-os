-- Rename "shop" -> "organization" everywhere. Pure rename: no data is touched.
-- Take a Supabase backup first; the reverse of every statement is a rename too.
-- Deploy the new app version immediately after this runs (old code uses the old names).

-- Tables
ALTER TABLE "shops" RENAME TO "organizations";
--> statement-breakpoint
ALTER TABLE "shop_members" RENAME TO "organization_members";
--> statement-breakpoint
ALTER TABLE "shop_invites" RENAME TO "organization_invites";
--> statement-breakpoint
ALTER TABLE "shop_agents" RENAME TO "organization_agents";
--> statement-breakpoint
ALTER TABLE "shop_services" RENAME TO "organization_services";
--> statement-breakpoint
ALTER TABLE "shop_resources" RENAME TO "organization_resources";
--> statement-breakpoint
ALTER TABLE "shop_hours" RENAME TO "organization_hours";
--> statement-breakpoint
ALTER TABLE "shop_closures" RENAME TO "organization_closures";
--> statement-breakpoint
ALTER TABLE "shop_customers" RENAME TO "organization_customers";
--> statement-breakpoint
ALTER TABLE "shop_usage_daily" RENAME TO "organization_usage_daily";
--> statement-breakpoint
ALTER TABLE "shop_limits" RENAME TO "organization_limits";
--> statement-breakpoint
-- Columns: shop_id -> organization_id (every table that has one)
ALTER TABLE "organization_members" RENAME COLUMN "shop_id" TO "organization_id";
--> statement-breakpoint
ALTER TABLE "organization_invites" RENAME COLUMN "shop_id" TO "organization_id";
--> statement-breakpoint
ALTER TABLE "organization_agents" RENAME COLUMN "shop_id" TO "organization_id";
--> statement-breakpoint
ALTER TABLE "organization_services" RENAME COLUMN "shop_id" TO "organization_id";
--> statement-breakpoint
ALTER TABLE "organization_resources" RENAME COLUMN "shop_id" TO "organization_id";
--> statement-breakpoint
ALTER TABLE "organization_hours" RENAME COLUMN "shop_id" TO "organization_id";
--> statement-breakpoint
ALTER TABLE "organization_closures" RENAME COLUMN "shop_id" TO "organization_id";
--> statement-breakpoint
ALTER TABLE "organization_customers" RENAME COLUMN "shop_id" TO "organization_id";
--> statement-breakpoint
ALTER TABLE "organization_usage_daily" RENAME COLUMN "shop_id" TO "organization_id";
--> statement-breakpoint
ALTER TABLE "organization_limits" RENAME COLUMN "shop_id" TO "organization_id";
--> statement-breakpoint
ALTER TABLE "agent_events" RENAME COLUMN "shop_id" TO "organization_id";
--> statement-breakpoint
ALTER TABLE "agent_runs" RENAME COLUMN "shop_id" TO "organization_id";
--> statement-breakpoint
ALTER TABLE "approvals" RENAME COLUMN "shop_id" TO "organization_id";
--> statement-breakpoint
ALTER TABLE "bookings" RENAME COLUMN "shop_id" TO "organization_id";
--> statement-breakpoint
ALTER TABLE "catalog_items" RENAME COLUMN "shop_id" TO "organization_id";
--> statement-breakpoint
ALTER TABLE "conversations" RENAME COLUMN "shop_id" TO "organization_id";
--> statement-breakpoint
ALTER TABLE "messages" RENAME COLUMN "shop_id" TO "organization_id";
--> statement-breakpoint
ALTER TABLE "order_items" RENAME COLUMN "shop_id" TO "organization_id";
--> statement-breakpoint
ALTER TABLE "orders" RENAME COLUMN "shop_id" TO "organization_id";
--> statement-breakpoint
ALTER TABLE "ai_usage" RENAME COLUMN "shop_id" TO "organization_id";
--> statement-breakpoint
-- Enums
ALTER TYPE "public"."shop_role" RENAME TO "organization_role";
--> statement-breakpoint
ALTER TYPE "public"."shop_status" RENAME TO "organization_status";
--> statement-breakpoint
-- Membership helper: SQL-function bodies are text, so a rename isn't enough. Create the new one,
-- repoint the policies, then drop the old one.
CREATE OR REPLACE FUNCTION public.is_organization_member(p_organization uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.organization_members m
    WHERE m.organization_id = p_organization AND m.user_id = (SELECT auth.uid())
  )
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.is_organization_member(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.is_organization_member(uuid) TO authenticated;
--> statement-breakpoint
DROP POLICY "members can read shop" ON "organizations";
--> statement-breakpoint
DROP POLICY "read own membership" ON "organization_members";
--> statement-breakpoint
DROP POLICY "members can read" ON "organization_agents";
--> statement-breakpoint
DROP POLICY "members can read" ON "organization_services";
--> statement-breakpoint
DROP POLICY "members can read" ON "organization_resources";
--> statement-breakpoint
DROP POLICY "members can read" ON "organization_hours";
--> statement-breakpoint
DROP POLICY "members can read" ON "organization_closures";
--> statement-breakpoint
DROP POLICY "members can read" ON "organization_customers";
--> statement-breakpoint
DROP POLICY "members can read" ON "organization_usage_daily";
--> statement-breakpoint
DROP POLICY "members can read" ON "organization_limits";
--> statement-breakpoint
DROP POLICY "members can read" ON "conversations";
--> statement-breakpoint
DROP POLICY "members can read" ON "messages";
--> statement-breakpoint
DROP POLICY "members can read" ON "bookings";
--> statement-breakpoint
DROP POLICY "members can read" ON "catalog_items";
--> statement-breakpoint
DROP POLICY "members can read" ON "orders";
--> statement-breakpoint
DROP POLICY "members can read" ON "order_items";
--> statement-breakpoint
DROP POLICY "members can read" ON "agent_events";
--> statement-breakpoint
DROP POLICY "shop members can read" ON "agent_runs";
--> statement-breakpoint
DROP POLICY "shop members can read" ON "approvals";
--> statement-breakpoint
CREATE POLICY "members can read organization" ON "organizations" FOR SELECT TO authenticated USING (public.is_organization_member("id"));
--> statement-breakpoint
CREATE POLICY "read own membership" ON "organization_members" FOR SELECT TO authenticated USING ((select auth.uid()) = "user_id");
--> statement-breakpoint
CREATE POLICY "members can read" ON "organization_agents" FOR SELECT TO authenticated USING (public.is_organization_member("organization_id"));
--> statement-breakpoint
CREATE POLICY "members can read" ON "organization_services" FOR SELECT TO authenticated USING (public.is_organization_member("organization_id"));
--> statement-breakpoint
CREATE POLICY "members can read" ON "organization_resources" FOR SELECT TO authenticated USING (public.is_organization_member("organization_id"));
--> statement-breakpoint
CREATE POLICY "members can read" ON "organization_hours" FOR SELECT TO authenticated USING (public.is_organization_member("organization_id"));
--> statement-breakpoint
CREATE POLICY "members can read" ON "organization_closures" FOR SELECT TO authenticated USING (public.is_organization_member("organization_id"));
--> statement-breakpoint
CREATE POLICY "members can read" ON "organization_customers" FOR SELECT TO authenticated USING (public.is_organization_member("organization_id"));
--> statement-breakpoint
CREATE POLICY "members can read" ON "organization_usage_daily" FOR SELECT TO authenticated USING (public.is_organization_member("organization_id"));
--> statement-breakpoint
CREATE POLICY "members can read" ON "organization_limits" FOR SELECT TO authenticated USING (public.is_organization_member("organization_id"));
--> statement-breakpoint
CREATE POLICY "members can read" ON "conversations" FOR SELECT TO authenticated USING (public.is_organization_member("organization_id"));
--> statement-breakpoint
CREATE POLICY "members can read" ON "messages" FOR SELECT TO authenticated USING (public.is_organization_member("organization_id"));
--> statement-breakpoint
CREATE POLICY "members can read" ON "bookings" FOR SELECT TO authenticated USING (public.is_organization_member("organization_id"));
--> statement-breakpoint
CREATE POLICY "members can read" ON "catalog_items" FOR SELECT TO authenticated USING (public.is_organization_member("organization_id"));
--> statement-breakpoint
CREATE POLICY "members can read" ON "orders" FOR SELECT TO authenticated USING (public.is_organization_member("organization_id"));
--> statement-breakpoint
CREATE POLICY "members can read" ON "order_items" FOR SELECT TO authenticated USING (public.is_organization_member("organization_id"));
--> statement-breakpoint
CREATE POLICY "members can read" ON "agent_events" FOR SELECT TO authenticated USING (public.is_organization_member("organization_id"));
--> statement-breakpoint
CREATE POLICY "organization members can read" ON "agent_runs" FOR SELECT TO authenticated USING ("organization_id" IS NOT NULL AND public.is_organization_member("organization_id"));
--> statement-breakpoint
CREATE POLICY "organization members can read" ON "approvals" FOR SELECT TO authenticated USING ("organization_id" IS NOT NULL AND public.is_organization_member("organization_id"));
--> statement-breakpoint
DROP FUNCTION public.is_shop_member(uuid);
--> statement-breakpoint
-- Constraint / index names: shop -> organization (the same rewrite drizzle's snapshot gets).
DO $$
DECLARE r record; nn text;
BEGIN
  FOR r IN
    SELECT c.conname AS name, c.conrelid::regclass::text AS tbl
    FROM pg_constraint c JOIN pg_namespace ns ON ns.oid = c.connamespace
    WHERE ns.nspname = 'public' AND c.conname LIKE '%shop%'
  LOOP
    nn := replace(replace(r.name, 'shops', 'organizations'), 'shop', 'organization');
    IF length(nn) > 63 THEN RAISE EXCEPTION 'constraint name too long: %', nn; END IF;
    EXECUTE format('ALTER TABLE %s RENAME CONSTRAINT %I TO %I', r.tbl, r.name, nn);
  END LOOP;
  FOR r IN
    SELECT indexname AS name FROM pg_indexes WHERE schemaname = 'public' AND indexname LIKE '%shop%'
  LOOP
    nn := replace(replace(r.name, 'shops', 'organizations'), 'shop', 'organization');
    IF length(nn) > 63 THEN RAISE EXCEPTION 'index name too long: %', nn; END IF;
    EXECUTE format('ALTER INDEX public.%I RENAME TO %I', r.name, nn);
  END LOOP;
END $$;
