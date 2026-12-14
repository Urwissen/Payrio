/*
 * Payrio chat widget: <script src="https://your-payrio/widget.js" data-location="LOCATION_ID" async></script>
 * Adds a chat button to the page; the chat with the reservation assistant opens in an iframe.
 * Optional: data-color="#1d4ed8", data-label="Tisch reservieren", data-position="left".
 */
(function () {
  var script = document.currentScript || document.querySelector("script[data-location][src*='widget.js']");
  if (!script || window.__payrioChat) return;
  window.__payrioChat = true;
  var origin = new URL(script.src).origin;
  var location = script.getAttribute("data-location");
  var color = script.getAttribute("data-color") || "#1d4ed8";
  var label = script.getAttribute("data-label") || "💬";
  var left = script.getAttribute("data-position") === "left";
  var side = left ? "left:20px;" : "right:20px;";

  var button = document.createElement("button");
  button.type = "button";
  button.setAttribute("aria-label", "Chat");
  button.textContent = label;
  button.style.cssText = "position:fixed;bottom:20px;" + side + "z-index:2147483000;border:none;border-radius:999px;min-width:56px;height:56px;padding:0 18px;background:" + color + ";color:#fff;font:600 16px system-ui,sans-serif;box-shadow:0 4px 16px rgba(0,0,0,.25);cursor:pointer";

  var frame = null;
  function open() {
    if (!frame) {
      frame = document.createElement("iframe");
      frame.src = origin + "/chat/" + encodeURIComponent(location) + "?embed=1";
      frame.title = "Chat";
      frame.style.cssText = "position:fixed;bottom:88px;" + side + "z-index:2147483000;width:min(380px,calc(100vw - 24px));height:min(600px,calc(100vh - 110px));border:none;border-radius:16px;box-shadow:0 8px 32px rgba(0,0,0,.3);background:#fff";
      document.body.appendChild(frame);
    }
    frame.style.display = "block";
  }
  function close() {
    if (frame) frame.style.display = "none";
  }
  button.addEventListener("click", function () {
    if (frame && frame.style.display !== "none") close();
    else open();
  });
  window.addEventListener("message", function (e) {
    if (e.origin === origin && e.data && e.data.payrioChat === "close") close();
  });
  document.body.appendChild(button);
})();
