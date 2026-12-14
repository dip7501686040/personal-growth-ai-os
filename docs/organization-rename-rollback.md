# Rolling back the shop → organization rename (migration 0031)

This undoes 0031 only, and only if 0032/0033 (websites) have not run yet — they replace `organization_agents`. Only needed if the migration ran but the new app can't be deployed. The migration is a pure rename, so the
reverse is a rename too. Run it in the Supabase SQL editor, then redeploy the previous app version, and delete the
`0031_organizations_rename` row from `drizzle.__drizzle_migrations` so it can run again later.

```sql
BEGIN;
-- constraint / index names
DO $$
DECLARE r record; nn text;
BEGIN
  FOR r IN SELECT c.conname AS name, c.conrelid::regclass::text AS tbl FROM pg_constraint c JOIN pg_namespace ns ON ns.oid = c.connamespace
           WHERE ns.nspname = 'public' AND c.conname LIKE '%organization%' LOOP
    nn := replace(replace(r.name, 'organizations', 'shops'), 'organization', 'shop');
    EXECUTE format('ALTER TABLE %s RENAME CONSTRAINT %I TO %I', r.tbl, r.name, nn);
  END LOOP;
  FOR r IN SELECT indexname AS name FROM pg_indexes WHERE schemaname = 'public' AND indexname LIKE '%organization%' LOOP
    nn := replace(replace(r.name, 'organizations', 'shops'), 'organization', 'shop');
    EXECUTE format('ALTER INDEX public.%I RENAME TO %I', r.name, nn);
  END LOOP;
END $$;

-- columns (every table with organization_id)
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT table_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'organization_id' LOOP
    EXECUTE format('ALTER TABLE public.%I RENAME COLUMN organization_id TO shop_id', r.table_name);
  END LOOP;
END $$;

-- tables, enums
ALTER TABLE organizations RENAME TO shops;
ALTER TABLE organization_members RENAME TO shop_members;
ALTER TABLE organization_invites RENAME TO shop_invites;
ALTER TABLE organization_agents RENAME TO shop_agents;
ALTER TABLE organization_services RENAME TO shop_services;
ALTER TABLE organization_resources RENAME TO shop_resources;
ALTER TABLE organization_hours RENAME TO shop_hours;
ALTER TABLE organization_closures RENAME TO shop_closures;
ALTER TABLE organization_customers RENAME TO shop_customers;
ALTER TABLE organization_usage_daily RENAME TO shop_usage_daily;
ALTER TABLE organization_limits RENAME TO shop_limits;
ALTER TYPE organization_role RENAME TO shop_role;
ALTER TYPE organization_status RENAME TO shop_status;

-- The membership function's body is text, so point it back at the renamed table
-- (the policies keep calling it under its new name, which is fine).
CREATE OR REPLACE FUNCTION public.is_organization_member(p_organization uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$ SELECT EXISTS (SELECT 1 FROM public.shop_members m WHERE m.shop_id = p_organization AND m.user_id = (SELECT auth.uid())) $$;
COMMIT;
```

The policies and the membership function keep their new names (`is_organization_member`); the old app never calls them, because it connects with a privileged role. Only Supabase-API/Realtime reads use them.
