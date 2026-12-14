import { NextResponse } from "next/server";
import { safeNextPath } from "@/lib/auth-redirect";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { claimOrganizationInvites } from "@/lib/organization-invites";

/**
 * PKCE callback for the default Supabase magic-link email template
 * (`{{ .ConfirmationURL }}`), which redirects here with a `code` query param.
 */
export async function GET(request: Request) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get("code");
  const next = safeNextPath(searchParams.get("next"));

  if (code) {
    const supabase = await createSupabaseServerClient();
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) {
      const { data } = await supabase.auth.getUser();
      // Best effort: getAccess() claims again on the next request if this fails.
      if (data.user) await claimOrganizationInvites(data.user.id, data.user.email).catch(() => 0);
      return NextResponse.redirect(`${origin}${next}`);
    }
  }

  return NextResponse.redirect(`${origin}/login?error=auth`);
}
