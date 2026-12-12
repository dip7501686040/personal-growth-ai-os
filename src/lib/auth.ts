import type { User } from "@supabase/supabase-js";
import { getAccess, requirePersonalAppAccess } from "@/lib/access";

/** Returns the signed-in user, or null. */
export async function getCurrentUser(): Promise<User | null> {
  return (await getAccess())?.user ?? null;
}

/**
 * Returns the signed-in user of the *personal app* (platform admin or the demo
 * account), or redirects: to /login when signed out, to their shop when they are
 * a shop owner. This is the single choke point for every page, server action and
 * API route of the personal app, so a shop owner who obtains one of its action
 * ids still can't use it.
 */
export async function requireUser(): Promise<User> {
  return (await requirePersonalAppAccess()).user;
}
