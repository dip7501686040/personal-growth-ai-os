import { env } from "@/lib/env";
import { graphCall } from "@/lib/whatsapp/graph";

/**
 * Downloading what a customer sent. Meta's webhook carries only a media id; the file is two requests away:
 * `GET /<media id>` returns a short-lived URL (5 minutes), and that URL, fetched with the access token,
 * returns the bytes. Size is checked against what Meta says before downloading and again on the bytes.
 */

export type MediaKind = "audio" | "image";
/** Voice notes and photos are small; the cap keeps one message from costing real money or memory. */
export const MEDIA_MAX_BYTES: Record<MediaKind, number> = { audio: 3_000_000, image: 3_000_000 };

export type MediaResult = { ok: true; bytes: Uint8Array; mime: string } | { ok: false; reason: "too_large" | "unavailable" };
export type MediaFetcher = (mediaId: string, kind: MediaKind) => Promise<MediaResult>;

export const realMediaFetcher: MediaFetcher = async (mediaId, kind) => {
  if (!/^\d{5,25}$/.test(mediaId) || !env.WHATSAPP_ACCESS_TOKEN) return { ok: false, reason: "unavailable" };
  const info = await graphCall({ method: "GET", path: mediaId });
  if (!info.ok) return { ok: false, reason: "unavailable" };
  const url = typeof info.json.url === "string" ? info.json.url : null;
  const size = typeof info.json.file_size === "number" ? info.json.file_size : null;
  const mime = typeof info.json.mime_type === "string" ? info.json.mime_type : "";
  if (!url || !/^https:\/\//.test(url)) return { ok: false, reason: "unavailable" };
  if (size !== null && size > MEDIA_MAX_BYTES[kind]) return { ok: false, reason: "too_large" };
  try {
    const res = await fetch(url, { headers: { authorization: `Bearer ${env.WHATSAPP_ACCESS_TOKEN}` }, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) return { ok: false, reason: "unavailable" };
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.byteLength > MEDIA_MAX_BYTES[kind]) return { ok: false, reason: "too_large" };
    return { ok: true, bytes, mime: res.headers.get("content-type")?.split(";")[0] || mime || "application/octet-stream" };
  } catch {
    return { ok: false, reason: "unavailable" };
  }
};

const KEY = Symbol.for("personal-growth-ai-os.mediaFetcher");
/** Tests swap the downloader; nothing else should. */
export function setMediaFetcher(f: MediaFetcher | undefined) {
  (globalThis as unknown as Record<symbol, MediaFetcher | undefined>)[KEY] = f;
}
export function getMediaFetcher(): MediaFetcher {
  return (globalThis as unknown as Record<symbol, MediaFetcher | undefined>)[KEY] ?? realMediaFetcher;
}
