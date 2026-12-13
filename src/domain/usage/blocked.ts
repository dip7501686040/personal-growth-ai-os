import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { shops } from "@/lib/db/schema";
import { bump } from "./meter";

/**
 * Counts a request a rate limit turned away against the shop it was for. A flood must not become a flood of
 * database writes, so this keeps a tally in memory and writes at most once per shop every 10 seconds.
 */
const pending = new Map<string, { n: number; flushedAt: number }>();
const FLUSH_MS = 10_000;

export async function recordBlocked(slug: string, now: number = Date.now()): Promise<void> {
  const p = pending.get(slug) ?? { n: 0, flushedAt: 0 };
  p.n++;
  pending.set(slug, p);
  if (now - p.flushedAt < FLUSH_MS) return;
  const n = p.n;
  p.n = 0;
  p.flushedAt = now;
  try {
    const [shop] = await db.select({ id: shops.id }).from(shops).where(eq(shops.slug, slug)).limit(1);
    if (shop) await bump(shop.id, { blocked: n });
  } catch {
    /* counting must never break the response */
  }
}

export function resetBlockedTally() {
  pending.clear();
}
