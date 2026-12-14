/*!
 * Chat widget for an organization's own website. Add one line before </body>:
 *
 *   <script src="https://YOUR-APP/widget.js" data-org="raju-salon" async></script>
 *
 * Optional: data-agent="booking" or "orders" (needed only if the organization has both agents),
 * data-label="Chat with us", data-color="#111827".
 */
(function () {
  var s = document.currentScript;
  if (!s) return;
  var organization = s.getAttribute("data-org") || s.getAttribute("data-organization") || s.getAttribute("data-shop"); // data-shop: embeds installed before the rename
  if (!organization || !/^[a-z0-9][a-z0-9-]*$/.test(organization)) return;
  var agent = s.getAttribute("data-agent");
  var label = s.getAttribute("data-label") || "Chat with us";
  var color = s.getAttribute("data-color") || "#111827";
  var origin = new URL(s.src, location.href).origin;
  var src = origin + "/o/" + organization + (agent && /^[a-z-]+$/.test(agent) ? "/" + agent : "") + "?embed=1";

  var btn = document.createElement("button");
  btn.type = "button";
  btn.textContent = label;
  btn.setAttribute("aria-expanded", "false");
  btn.style.cssText =
    "position:fixed;right:16px;bottom:16px;z-index:2147483000;padding:12px 18px;border:0;border-radius:999px;" +
    "background:" + color + ";color:#fff;font:600 14px system-ui,sans-serif;cursor:pointer;box-shadow:0 4px 16px rgba(0,0,0,.25)";

  var frame = null;
  function open() {
    if (!frame) {
      frame = document.createElement("iframe");
      frame.src = src;
      frame.title = label;
      frame.style.cssText =
        "position:fixed;right:16px;bottom:72px;z-index:2147483000;width:min(380px,calc(100vw - 32px));" +
        "height:min(600px,calc(100vh - 96px));border:0;border-radius:16px;background:#fff;box-shadow:0 8px 32px rgba(0,0,0,.3)";
      document.body.appendChild(frame);
    }
    frame.style.display = "block";
    btn.textContent = "Close";
    btn.setAttribute("aria-expanded", "true");
  }
  function close() {
    if (frame) frame.style.display = "none";
    btn.textContent = label;
    btn.setAttribute("aria-expanded", "false");
  }
  btn.addEventListener("click", function () {
    if (frame && frame.style.display !== "none") close();
    else open();
  });
  document.body.appendChild(btn);
})();
