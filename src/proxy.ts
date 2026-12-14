import { type NextRequest } from "next/server";
import { updateSession } from "@/lib/supabase/middleware";

/**
 * Next.js 16 "proxy" (formerly middleware). Runs on the Node.js runtime.
 * Keeps the Supabase auth session fresh and redirects unauthenticated users
 * away from the app area.
 */
export async function proxy(request: NextRequest) {
  return updateSession(request);
}

export const config = {
  matcher: [
    /*
     * Match all request paths except:
     * - _next/static, _next/image (build assets)
     * - favicon.ico and common static image files
     * - /api routes (they do their own auth)
     * - /o/<organization> public customer chat (anonymous; no Supabase session needed)
     */
    "/((?!_next/static|_next/image|api|o/|widget\\.js|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
  ],
};
