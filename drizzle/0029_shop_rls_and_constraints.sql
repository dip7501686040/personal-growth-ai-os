-- Shop platform: constraints + row-level security.
-- (Tables/columns are in 0028_shop_platform.sql.)

-- A resource can't have two active bookings that overlap in time, even if two
-- customers chat at the same instant. Cancelled / completed / no-show bookings
-- don't block the slot.
CREATE EXTENSION IF NOT EXISTS btree_gist;
--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_time_chk" CHECK ("ends_at" > "starts_at");
--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_no_overlap"
  EXCLUDE USING gist ("resource_id" WITH =, tstzrange("starts_at", "ends_at") WITH &&)
  WHERE ("status" IN ('pending', 'confirmed'));
--> statement-breakpoint
-- Membership test used by the policies below. SECURITY DEFINER so the policy on
-- shop_members itself can't recurse; it only ever answers for the calling user.
CREATE OR REPLACE FUNCTION public.is_shop_member(p_shop uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.shop_members m
    WHERE m.shop_id = p_shop AND m.user_id = (SELECT auth.uid())
  )
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.is_shop_member(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.is_shop_member(uuid) TO authenticated;
--> statement-breakpoint
-- Reads through the Supabase API / Realtime are limited to a user's own shops.
-- (The app itself connects with a privileged role and scopes by shop_id in code.)
CREATE POLICY "members can read shop" ON "shops" FOR SELECT TO authenticated USING (public.is_shop_member("id"));
--> statement-breakpoint
CREATE POLICY "read own membership" ON "shop_members" FOR SELECT TO authenticated USING ((select auth.uid()) = "user_id");
--> statement-breakpoint
CREATE POLICY "members can read" ON "shop_agents" FOR SELECT TO authenticated USING (public.is_shop_member("shop_id"));
--> statement-breakpoint
CREATE POLICY "members can read" ON "shop_services" FOR SELECT TO authenticated USING (public.is_shop_member("shop_id"));
--> statement-breakpoint
CREATE POLICY "members can read" ON "shop_resources" FOR SELECT TO authenticated USING (public.is_shop_member("shop_id"));
--> statement-breakpoint
CREATE POLICY "members can read" ON "shop_hours" FOR SELECT TO authenticated USING (public.is_shop_member("shop_id"));
--> statement-breakpoint
CREATE POLICY "members can read" ON "shop_closures" FOR SELECT TO authenticated USING (public.is_shop_member("shop_id"));
--> statement-breakpoint
CREATE POLICY "members can read" ON "shop_customers" FOR SELECT TO authenticated USING (public.is_shop_member("shop_id"));
--> statement-breakpoint
CREATE POLICY "members can read" ON "conversations" FOR SELECT TO authenticated USING (public.is_shop_member("shop_id"));
--> statement-breakpoint
CREATE POLICY "members can read" ON "messages" FOR SELECT TO authenticated USING (public.is_shop_member("shop_id"));
--> statement-breakpoint
CREATE POLICY "members can read" ON "bookings" FOR SELECT TO authenticated USING (public.is_shop_member("shop_id"));
--> statement-breakpoint
CREATE POLICY "members can read" ON "catalog_items" FOR SELECT TO authenticated USING (public.is_shop_member("shop_id"));
--> statement-breakpoint
CREATE POLICY "members can read" ON "orders" FOR SELECT TO authenticated USING (public.is_shop_member("shop_id"));
--> statement-breakpoint
CREATE POLICY "members can read" ON "order_items" FOR SELECT TO authenticated USING (public.is_shop_member("shop_id"));
--> statement-breakpoint
CREATE POLICY "members can read" ON "agent_events" FOR SELECT TO authenticated USING (public.is_shop_member("shop_id"));
--> statement-breakpoint
CREATE POLICY "shop members can read" ON "agent_runs" FOR SELECT TO authenticated USING ("shop_id" IS NOT NULL AND public.is_shop_member("shop_id"));
--> statement-breakpoint
CREATE POLICY "shop members can read" ON "approvals" FOR SELECT TO authenticated USING ("shop_id" IS NOT NULL AND public.is_shop_member("shop_id"));
--> statement-breakpoint
DO $$ BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE bookings;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE orders;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE messages;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
