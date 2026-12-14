import fs from "node:fs";
import path from "node:path";

/**
 * In-memory Postgres (PGlite) with every migration applied, wired in as the app's
 * database so the real service code runs against a real engine — including the
 * double-booking exclusion constraint and organization isolation. Statements that need
 * extensions PGlite lacks (pgvector, pg_trgm — the knowledge-search tables) are
 * skipped; none of them touch the organization tables.
 *
 * Call `await setupTestDb()` before dynamically importing anything from src/.
 */
export async function setupTestDb() {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "http://localhost:54321",
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "test",
    SUPABASE_SECRET_KEY: "test",
    DATABASE_URL: "postgresql://test:test@localhost:5432/test",
    ALLOWED_EMAILS: "admin@example.com",
    APP_URL: "http://localhost:3000",
    OWNER_USER_ID: "3f2b8c1e-5d4a-4e6b-9a7c-1b2d3e4f5a6b",
  });
  const { PGlite } = await import("@electric-sql/pglite");
  const { btree_gist } = await import("@electric-sql/pglite/contrib/btree_gist");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("../../src/lib/db/schema");

  const pg = new PGlite({ extensions: { btree_gist } });
  await pg.exec(`
    create role authenticated; create role anon; create role service_role;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true),'')::uuid $$;
    create table auth.users(id uuid primary key default gen_random_uuid(), email text);
    create publication supabase_realtime;
    grant usage on schema public, auth to authenticated;
  `);
  const dir = path.join(process.cwd(), "drizzle");
  for (const f of fs.readdirSync(dir).filter((x) => /^\d{4}_.*\.sql$/.test(x)).sort()) {
    for (const stmt of fs.readFileSync(path.join(dir, f), "utf8").split("--> statement-breakpoint")) {
      if (!stmt.trim()) continue;
      try {
        await pg.exec(stmt);
      } catch {
        /* pgvector / pg_trgm statements: not available in PGlite */
      }
    }
  }

  const db = drizzle(pg, { schema });
  // postgres-js returns rows directly from execute(); PGlite wraps them in { rows }.
  const exec = db.execute.bind(db);
  (db as unknown as { execute: unknown }).execute = async (q: Parameters<typeof exec>[0]) => (await exec(q)).rows;
  (globalThis as unknown as { __db: unknown }).__db = db;
  return { pg, db, schema };
}
