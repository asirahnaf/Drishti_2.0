// Drishti 2.0 — Platform helper (cross-browser: Chrome + Edge, later Firefox)
//
// Chrome and Edge are both Chromium/MV3, so the `chrome.*` APIs are identical.
// Firefox uses the same MV3 surface under the `browser.*` namespace with promises.
// This helper gives later steps ONE place to ask "which browser?" and ONE API
// handle, so audio (§5), screen-share (§8) and the Firefox port (§10) don't grow
// scattered `if (chrome)` checks.

(() => {
  "use strict";
  const NS = (window.Drishti = window.Drishti || {});

  function detect() {
    const ua = navigator.userAgent;
    // Order matters: Edge's UA also contains "Chrome", so test Edg/ first.
    if (/\bEdg(A|iOS|)?\//.test(ua)) return "edge";
    // Detect Firefox by its UA, not by the `browser` global: newer Chromium (incl.
    // Edge) also exposes `browser` to extensions, which mislabelled Edge as Firefox.
    if (/\bFirefox\//.test(ua)) return "firefox";
    if (/\bChrome\//.test(ua)) return "chrome";
    return "unknown";
  }

  // Normalized extension API handle. `browser` on Firefox, `chrome` elsewhere.
  const ext =
    typeof browser !== "undefined" && browser.runtime
      ? browser
      : typeof chrome !== "undefined"
      ? chrome
      : null;

  NS.platform = {
    name: detect(),
    ext,
    isChromium: () => ["chrome", "edge"].includes(NS.platform.name),
  };

  // Debug logging switch. Off by default so the page console stays quiet.
  // Turn on without editing code: open the service worker console
  // (chrome://extensions → Drishti → "service worker") and run drishtiDebug(true).
  // Every open tab picks up the change live via storage.onChanged.
  const SETTINGS_KEY = "drishti:settings";
  NS.DEBUG = false;
  NS.log = (...args) => {
    if (NS.DEBUG) console.log(...args);
  };
  try {
    ext?.storage?.local.get(SETTINGS_KEY).then((stored) => {
      NS.DEBUG = !!stored?.[SETTINGS_KEY]?.debug;
    }).catch(() => {});
    ext?.storage?.onChanged.addListener((changes, area) => {
      if (area === "local" && changes[SETTINGS_KEY]) {
        NS.DEBUG = !!changes[SETTINGS_KEY].newValue?.debug;
      }
    });
  } catch (_) {
    /* storage unavailable — stay quiet */
  }
})();
