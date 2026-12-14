"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { env, isAllowedEmail } from "@/lib/env";
import { canSignIn, hasPendingInvite } from "@/lib/organization-invites";

const schema = z.object({ email: z.email("Enter a valid email address.") });

const passwordSchema = z.object({
  email: z.email("Enter a valid email address."),
  password: z.string().min(1, "Enter your password."),
});

export type LoginState = { ok: boolean; message: string } | null;

// Generic response used whether or not the email is allowed, so the form
// never reveals which addresses can sign in.
const SENT = {
  ok: true,
  message: "If that address can sign in, a magic link is on its way.",
} as const;

export async function requestMagicLink(
  _prev: LoginState,
  formData: FormData,
): Promise<LoginState> {
  const parsed = schema.safeParse({ email: formData.get("email") });
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? "Invalid email." };
  }

  const email = parsed.data.email;

  // Single-user app: only allowlisted emails get a link, and we never create
  // a new user from the login form.
  if (!(await canSignIn(email))) {
    return SENT;
  }

  // An organization owner invited by email has no account yet: create it on their first
  // magic link. Everyone else must already exist.
  const invited = !isAllowedEmail(email) && (await hasPendingInvite(email));
  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.signInWithOtp({
    email,
    options: {
      emailRedirectTo: `${env.APP_URL}/auth/callback`,
      shouldCreateUser: invited,
    },
  });

  if (error) {
    return { ok: false, message: error.message };
  }

  return SENT;
}

const RESET_SENT = {
  ok: true,
  message: "If that address can sign in, a password-reset link is on its way.",
} as const;

/**
 * Emails a password-reset link. PKCE flow: the link returns to
 * /auth/callback?code=…&next=/reset-password, which signs the user in with a
 * short recovery session and lands them on the set-new-password form.
 * Same generic response whether or not the email is allowlisted.
 */
export async function requestPasswordReset(
  _prev: LoginState,
  formData: FormData,
): Promise<LoginState> {
  const parsed = schema.safeParse({ email: formData.get("email") });
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? "Invalid email." };
  }
  if (!(await canSignIn(parsed.data.email))) return RESET_SENT;

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.resetPasswordForEmail(parsed.data.email, {
    redirectTo: `${env.APP_URL}/auth/callback?next=/reset-password`,
  });
  if (error) return { ok: false, message: error.message };

  return RESET_SENT;
}

const BAD_CREDS = {
  ok: false,
  message: "Invalid email or password.",
} as const;

export async function signInWithPassword(
  _prev: LoginState,
  formData: FormData,
): Promise<LoginState> {
  const parsed = passwordSchema.safeParse({
    email: formData.get("email"),
    password: formData.get("password"),
  });
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? "Invalid input." };
  }

  // Single-user app: same generic error whether the email is allowlisted or not.
  if (!(await canSignIn(parsed.data.email))) return BAD_CREDS;

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.signInWithPassword({
    email: parsed.data.email,
    password: parsed.data.password,
  });
  if (error) return BAD_CREDS;

  redirect("/dashboard"); // organization owners are forwarded to their organization by the app layout
}

/** One-click entry to the read-write demo account — credentials never touch
 *  the client, read server-side from env. No-ops with a clear message if no
 *  demo account is configured (DEMO_EMAIL/DEMO_PASSWORD unset). */
export async function tryDemoAction(
  _prev: LoginState,
  _formData: FormData,
): Promise<LoginState> {
  if (!env.DEMO_EMAIL || !env.DEMO_PASSWORD) {
    return { ok: false, message: "The demo account isn't configured yet." };
  }

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.signInWithPassword({
    email: env.DEMO_EMAIL,
    password: env.DEMO_PASSWORD,
  });
  if (error) return { ok: false, message: "Demo sign-in failed — try again shortly." };

  redirect("/dashboard");
}
