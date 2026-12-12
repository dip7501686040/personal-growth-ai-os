import { defineConfig } from "drizzle-kit";
import { config } from "dotenv";

// Same files Next.js reads: .env.local wins, then .env (dotenv keeps the first value it sees).
config({ path: [".env.local", ".env"], quiet: true });

export default defineConfig({
  schema: "./src/lib/db/schema",
  out: "./drizzle",
  dialect: "postgresql",
  dbCredentials: {
    // Use the direct connection (port 5432) for migrations when available,
    // otherwise fall back to the pooled URL.
    url: process.env.DIRECT_URL ?? process.env.DATABASE_URL!,
  },
  strict: true,
  verbose: true,
});
