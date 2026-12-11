/**
 * True when running inside a Cloudflare Worker (workerd). Local-machine
 * features — headless Chrome PDFs, Gmail's ~/.config token, on-disk
 * `resume/` and `applications/` caches, local ONNX embeddings — can't work
 * there and should degrade or explain themselves instead of crashing.
 */
export function isWorkers(): boolean {
  return (
    typeof navigator !== "undefined" &&
    navigator.userAgent === "Cloudflare-Workers"
  );
}
