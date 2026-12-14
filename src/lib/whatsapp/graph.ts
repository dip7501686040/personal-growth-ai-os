import { env } from "@/lib/env";

/**
 * Admin-side calls to Meta's Graph API (adding a number, managing templates, reading status). Sending a customer
 * message lives in client.ts. Every call returns a result instead of throwing, with Meta's own error text, so the
 * admin UI can show exactly why Meta said no. Tests swap the transport (setGraphCall); nothing else should.
 */

export type GraphResult =
  | { ok: true; status: number; json: Record<string, unknown> }
  | { ok: false; status: number; code?: number; error: string };

export type GraphRequest = { method: "GET" | "POST"; path: string; query?: Record<string, string>; body?: unknown };
export type GraphCall = (req: GraphRequest) => Promise<GraphResult>;

export const graphVersion = () => env.WHATSAPP_GRAPH_VERSION ?? "v23.0";

export const realGraphCall: GraphCall = async ({ method, path, query, body }) => {
  if (!env.WHATSAPP_ACCESS_TOKEN) return { ok: false, status: 0, error: "WHATSAPP_ACCESS_TOKEN is not set" };
  const url = new URL(`https://graph.facebook.com/${graphVersion()}/${path.replace(/^\//, "")}`);
  for (const [k, v] of Object.entries(query ?? {})) url.searchParams.set(k, v);
  try {
    const res = await fetch(url, {
      method,
      headers: { authorization: `Bearer ${env.WHATSAPP_ACCESS_TOKEN}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (res.ok && json) return { ok: true, status: res.status, json };
    const err = (json?.error ?? {}) as { message?: string; code?: number; error_user_msg?: string };
    return {
      ok: false,
      status: res.status,
      code: err.code,
      error: `HTTP ${res.status}${err.code ? ` — ${err.code}` : ""} ${err.error_user_msg ?? err.message ?? ""}`.trimEnd(),
    };
  } catch (e) {
    return { ok: false, status: 0, error: e instanceof Error ? e.message : String(e) };
  }
};

const KEY = Symbol.for("personal-growth-ai-os.graphCall");
export function setGraphCall(c: GraphCall | undefined) {
  (globalThis as unknown as Record<symbol, GraphCall | undefined>)[KEY] = c;
}
export const graphCall: GraphCall = (req) => ((globalThis as unknown as Record<symbol, GraphCall | undefined>)[KEY] ?? realGraphCall)(req);

/** The platform's WhatsApp Business Account id, or an error message to show the admin. */
export function requireWaba(): { ok: true; id: string } | { ok: false; error: string } {
  return env.WHATSAPP_WABA_ID ? { ok: true, id: env.WHATSAPP_WABA_ID } : { ok: false, error: "WHATSAPP_WABA_ID is not set. Add your WhatsApp Business Account id (Meta → API Setup) to the environment." };
}
