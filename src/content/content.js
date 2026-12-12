// Drishti 2.0 — Content script (injected into every page)
//
// Role (per plan §3):
//   • Hosts the Shadow-DOM sidebar (Up/Down + 6 action buttons) — added in Step 2
//   • Runs the WebGazer gaze loop — added in Step 3
//   • Drives the dwell state machine — added in Step 2
//   • Talks to the service worker for settings + API calls
//
// Step 1 skeleton: confirm injection, reach the service worker, read settings,
// and mount an (empty) Shadow-DOM host so later steps have a stable anchor.

(() => {
  "use strict";

  // Guard against double-injection (SPA navigations, re-injection via scripting API).
  if (window.__drishtiInjected) return;
  window.__drishtiInjected = true;

  const MSG = {
    PING: "drishti:ping",
    GET_SETTINGS: "drishti:get-settings",
    SET_SETTINGS: "drishti:set-settings",
    CAPTURE_SCREENSHOT: "drishti:capture-screenshot",
    NAVIGATE: "drishti:navigate",
    TAB: "drishti:tab", // must match service-worker.js MSG.TAB
    SAVE_FILE: "drishti:save-file", // CSV export (tracking log)
    OPEN_OPTIONS: "drishti:open-options", // voice "caregiver settings"
  };

  const HOST_ID = "drishti-host";

  // Cross-browser extension handle (Chrome/Edge = chrome, Firefox = browser).
  const ext = window.Drishti?.platform?.ext || (typeof chrome !== "undefined" ? chrome : browser);

  function send(type, extra = {}) {
    return ext.runtime.sendMessage({ type, ...extra });
  }

  /**
   * Save CSV lines to Downloads. The service worker does it (validated file name);
   * files too big for a data: URL (> 2 MB) are saved from here as a Blob instead.
   */
  async function saveCsv(filename, lines) {
    const text = lines.join("\r\n");
    const res = await send(MSG.SAVE_FILE, { filename, text, mime: "text/csv" });
    if (res?.ok || res?.error !== "too-large") return res;
    const url = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
    try {
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.style.display = "none";
      (document.body || document.documentElement).appendChild(a);
      a.click();
      a.remove();
      return { ok: true, via: "page" };
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    }
  }

  // Mount a single host element. The sidebar UI attaches a shadow root here so the
  // host page's CSS can never touch our UI, and vice-versa (plan §8).
  function mountHost() {
    if (document.getElementById(HOST_ID)) return document.getElementById(HOST_ID);
    const host = document.createElement("div");
    host.id = HOST_ID;
    // Keep the host itself out of layout; the shadow content positions itself.
    host.style.setProperty("all", "initial", "important");
    (document.body || document.documentElement).appendChild(host);
    return host;
  }

  // Read aloud the most relevant text on the page (voice "read aloud"; §6 read-aloud).
  // DOM-independent: uses SpeechSynthesis, no site markup needed. Toggles on repeat.
  function readAloud(sidebar) {
    const synth = window.speechSynthesis;
    if (!synth) {
      sidebar.toast("Read-aloud not supported in this browser");
      return;
    }
    // Asking again while speaking = stop (barge-in comes in Step 5).
    if (synth.speaking) {
      synth.cancel();
      sidebar.toast("Stopped reading");
      return;
    }
    // Prefer a selected passage; else the main article/first heading + paragraphs.
    const sel = String(window.getSelection?.() || "").trim();
    let text = sel;
    if (!text) {
      const main = document.querySelector("main, article, #content, #mw-content-text") || document.body;
      const bits = [document.title];
      main.querySelectorAll("h1, h2, p").forEach((n) => {
        const t = n.textContent.trim();
        if (t) bits.push(t);
      });
      text = bits.join(". ").slice(0, 1200); // cap so it doesn't run forever
    }
    if (!text) {
      sidebar.toast("Nothing to read here");
      return;
    }
    const u = new SpeechSynthesisUtterance(text);
    u.rate = 1;
    synth.speak(u);
    sidebar.toast("Reading aloud… (say \"stop reading\" to stop)");
  }

  // Share the current page link (src/content/share.js). "share" / Alt+S try the
  // share sheet, then copy; "copy link" only copies.
  const toastOf = (sidebar) => (msg, ms) => sidebar.toast(msg, ms);
  function shareLink(sidebar) {
    const S = window.Drishti?.share;
    if (S) S.shareLink(toastOf(sidebar));
  }
  function copyLink(sidebar) {
    const S = window.Drishti?.share;
    if (S) S.copyLink(toastOf(sidebar));
  }

  // "send to caregiver": open WhatsApp in a new tab with the page title + link
  // already typed. With a saved number (Drishti settings) it opens that chat; with
  // none (or "share on WhatsApp") WhatsApp asks for the contact. The user presses
  // Send. Nothing is sent automatically.
  async function sendToCaregiver(sidebar, { pick = false } = {}) {
    const S = window.Drishti?.share;
    if (!S) return;
    let phone = "";
    let name = "";
    if (!pick) {
      try {
        const r = await send(MSG.GET_SETTINGS);
        phone = r?.settings?.caregiverPhone || "";
        name = r?.settings?.caregiverName || "";
      } catch (e) {
        // no settings → contact picker
      }
    }
    const url = S.whatsappUrl(phone, S.shareMessage(document.title, location.href));
    if (phone) sidebar.toast(`💬 Opening WhatsApp for ${name || "your caregiver"} — check the message, then Send`, 2500);
    else if (pick) sidebar.toast("💬 Opening WhatsApp — pick a contact, then Send", 2500);
    else sidebar.toast("💬 No caregiver number saved — pick a contact in WhatsApp. Say \"caregiver settings\" to save one.", 4500);
    // Brief pause so the toast is seen before the new tab takes focus.
    await new Promise((r) => setTimeout(r, phone || pick ? 1200 : 2500));
    const res = await send(MSG.TAB, { op: "new", url }).catch(() => null);
    if (!res?.ok) sidebar.toast("Couldn't open WhatsApp: " + (res?.error || "no reply"), 3000);
  }

  // Voice "like": press the like button of the current item (e.g. the YouTube video)
  function likeCurrentItem(sidebar) {
    const ytLikeBtn = document.querySelector(
      "like-button-view-model button, #segmented-like-button button, ytd-like-button-renderer button"
    );
    if (ytLikeBtn) {
      if (ytLikeBtn.getAttribute("aria-pressed") === "true") {
        sidebar.toast("👍 Already liked"); // pressing again would un-like it
        return;
      }
      ytLikeBtn.click();
      sidebar.toast("👍 Liked YouTube video");
      return;
    }

    // Other sites: a visible button whose label means "like" — never "Dislike" /
    // "Unlike" (see like-match.js).
    const isLike = window.Drishti?.isLikeLabel;
    const genericLike = isLike && [...document.querySelectorAll('button[aria-label], [role="button"][aria-label]')]
      .find((el) => isLike(el.getAttribute("aria-label")) && el.getClientRects().length > 0);
    if (genericLike) {
      if (genericLike.getAttribute("aria-pressed") === "true") {
        sidebar.toast("👍 Already liked");
        return;
      }
      genericLike.click();
      sidebar.toast("👍 Liked item");
      return;
    }

    sidebar.toast("No like button found on this page");
  }

  // Voice "screenshot": capture the visible tab and save it to Downloads
  async function takeScreenshot(sidebar) {
    sidebar.toast("📸 Capturing screenshot…", 2500);
    try {
      const res = await send(MSG.CAPTURE_SCREENSHOT);
      if (!res?.ok) {
        sidebar.toast("Screenshot failed: " + (res?.error || "unknown error"));
        return;
      }
      if (res.downloaded) {
        sidebar.toast("📸 Screenshot saved to Downloads!", 3000);
        return;
      }
      if (res.dataUrl) {
        const fetchRes = await fetch(res.dataUrl);
        const blob = await fetchRes.blob();
        const blobUrl = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = blobUrl;
        a.download = `drishti-screenshot-${Date.now()}.png`;
        (document.body || document.documentElement).appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);
        sidebar.toast("📸 Screenshot saved to Downloads!", 3000);
      }
    } catch (err) {
      sidebar.toast("Screenshot error: " + (err?.message || err));
    }
  }

  // Step 2+: what happens when a zone fires. DOM-independent actions (scroll,
  // Quick Talk) are wired now — they need no site markup so they never break (§4, §8).
  // Site-specific actions (like/comment/react) arrive with the APIs in Step 6.
  function makeFireHandler(sidebar) {
    return (zone) => {
      sidebar.flashFire(zone.id);

      // Handle AAC Quick-Reply phrase buttons
      if (zone.id.startsWith("aac-")) {
        window.Drishti?.aacInstance?.triggerPhrase(zone.id, sidebar);
        return;
      }

      switch (zone.id) {
        case "up":
          window.scrollBy({ top: -0.8 * window.innerHeight, behavior: "smooth" });
          break;
        case "down":
          window.scrollBy({ top: 0.8 * window.innerHeight, behavior: "smooth" });
          break;
        case "talk":
          sidebar.toggleAac(); // opens the phrase drawer; its Close tile brings these back
          break;
        default:
          window.Drishti?.log?.(`[Drishti] FIRE '${zone.id}'`);
      }
    };
  }

  // Context-Aware On-Page Search Bar Discovery
  function findSiteSearchInput() {
    const selectors = [
      'input[name="search_query"]', // YouTube
      'input#search',               // YouTube
      'input[name="search"]',       // Wikipedia
      'input#searchInput',          // Wikipedia
      'input#twotabsearchtextbox',  // Amazon
      'input[type="search"]',
      'textarea[name="q"]',         // Google modern
      'input[name="q"]',            // Google, GitHub, Reddit
      '[role="searchbox"]',
      'form[role="search"] input:not([type="hidden"])',
      'input[aria-label*="search" i]',
      'input[placeholder*="search" i]',
      'input[name*="search" i]:not([type="hidden"])',
      'input[id*="search" i]:not([type="hidden"])',
    ];

    for (const sel of selectors) {
      const matches = document.querySelectorAll(sel);
      for (const el of matches) {
        if (el.closest && el.closest("#drishti-host")) continue;
        if (el.disabled || el.readOnly) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width > 20 && rect.height > 10) {
          const style = window.getComputedStyle(el);
          if (style.display !== "none" && style.visibility !== "hidden" && style.opacity !== "0") {
            return el;
          }
        }
      }
    }
    return null;
  }

  // React & Web Framework Input Value Setter
  function setInputValue(el, value) {
    el.focus();
    const proto =
      el.tagName === "TEXTAREA"
        ? window.HTMLTextAreaElement.prototype
        : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (setter) {
      setter.call(el, value);
    } else {
      el.value = value;
    }
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }

  // Submit Search on Active Page
  function submitSearch(input) {
    // YouTube search submit button
    const ytBtn = document.querySelector(
      "#search-icon-legacy, ytd-searchbox button#search-icon-legacy"
    );
    if (ytBtn && ytBtn.offsetParent !== null) {
      ytBtn.click();
      return;
    }

    // Amazon search submit button
    const amzBtn = document.querySelector("#nav-search-submit-button");
    if (amzBtn && amzBtn.offsetParent !== null) {
      amzBtn.click();
      return;
    }

    // Inside same form submit button
    const form = input.form || input.closest("form");
    const submitBtn = form?.querySelector(
      'button[type="submit"], input[type="submit"], button[aria-label*="search" i]'
    );
    if (submitBtn && submitBtn.offsetParent !== null) {
      submitBtn.click();
      return;
    }

    // Dispatch Enter key events
    const enterOpts = {
      key: "Enter",
      code: "Enter",
      keyCode: 13,
      which: 13,
      bubbles: true,
      cancelable: true,
    };
    input.dispatchEvent(new KeyboardEvent("keydown", enterOpts));
    input.dispatchEvent(new KeyboardEvent("keypress", enterOpts));
    input.dispatchEvent(new KeyboardEvent("keyup", enterOpts));

    // Fallback: form requestSubmit
    if (form) {
      try {
        if (typeof form.requestSubmit === "function") {
          form.requestSubmit();
        } else {
          form.submit();
        }
      } catch (e) {
        /* best effort */
      }
    }
  }

  // Search-by-URL for well-known sites. Keys match SEARCH_SITES in voice-parser.js.
  const enc = encodeURIComponent;
  const SITE_SEARCH = {
    youtube: { label: "YouTube", host: /(^|\.)youtube\.com$/, url: (q) => `https://www.youtube.com/results?search_query=${enc(q)}` },
    wikipedia: {
      label: "Wikipedia",
      host: /(^|\.)wikipedia\.org$/,
      // Keep the reader's language edition (bn.wikipedia.org); the portal has no search page.
      url: (q, h) => {
        const host = /^[a-z-]+\.wikipedia\.org$/.test(h) && !/^www\./.test(h) ? h : "en.wikipedia.org";
        return `https://${host}/w/index.php?search=${enc(q)}`;
      },
    },
    google: { label: "Google", host: /(^|\.)google\.[a-z.]+$/, url: (q) => `https://www.google.com/search?q=${enc(q)}` },
    amazon: { label: "Amazon", host: /(^|\.)amazon\.[a-z.]+$/, url: (q, h) => `https://${/amazon\./.test(h) ? h : "www.amazon.com"}/s?k=${enc(q)}` },
    reddit: { label: "Reddit", host: /(^|\.)reddit\.com$/, url: (q) => `https://www.reddit.com/search/?q=${enc(q)}` },
    github: { label: "GitHub", host: /(^|\.)github\.com$/, url: (q) => `https://github.com/search?q=${enc(q)}` },
    bing: { label: "Bing", host: /(^|\.)bing\.com$/, url: (q) => `https://www.bing.com/search?q=${enc(q)}` },
    duckduckgo: { label: "DuckDuckGo", host: /(^|\.)duckduckgo\.com$/, url: (q) => `https://duckduckgo.com/?q=${enc(q)}` },
    x: { label: "X", host: /(^|\.)(x|twitter)\.com$/, url: (q) => `https://x.com/search?q=${enc(q)}` },
  };
  SITE_SEARCH.twitter = SITE_SEARCH.x;

  function currentSearchSite() {
    const h = location.hostname;
    return Object.keys(SITE_SEARCH).find((k) => SITE_SEARCH[k].host.test(h)) || null;
  }

  // Perform Contextual Site Search (unknown sites: use their on-page search box)
  function performSiteSearch(query, sidebar) {
    const searchInput = findSiteSearchInput();
    if (!searchInput) return false;

    const host = location.hostname.replace(/^www\./, "").split(".")[0];
    const siteName = host.charAt(0).toUpperCase() + host.slice(1);

    sidebar.toast(`🔍 Searching ${siteName} for: "${query}"`, 3000);
    // Our own focus() must not switch on dictation.
    window.Drishti?.dictationInstance?.suppressAutoActivate?.(1500);
    setInputValue(searchInput, query);

    setTimeout(() => {
      submitSearch(searchInput);
    }, 100);

    return true;
  }

  // Explicitly start dictation (voice "dictate" or Alt+D): the focused text field,
  // else the first visible one.
  function startDictationOnPage(sidebar) {
    const dictation = window.Drishti?.dictationInstance;
    if (!dictation) return;
    const target = document.activeElement;
    if (dictation._isEditable(target)) {
      dictation.activate(target);
      return;
    }
    const candidates = document.querySelectorAll('textarea, input[type="text"], input:not([type]), [contenteditable="true"]');
    const candidate = Array.from(candidates).find((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && dictation._isEditable(el);
    });
    if (candidate) {
      dictation.suppressAutoActivate?.(500); // our focus() shouldn't double-activate
      candidate.focus();
      dictation.activate(candidate);
    } else {
      sidebar.toast("No text box found on this page.");
    }
  }

  // Multimodal Voice Action Handler
  function handleVoiceCommand(cmd, sidebar) {
    switch (cmd.action) {
      case "navigate":
        if (cmd.url) {
          send(MSG.NAVIGATE, { url: cmd.url });
        }
        break;
      case "search": {
        const query = cmd.query;
        if (!query) break;

        // 1. Named site ("search youtube for X") or a known current site: open the
        //    site's own search URL. DOM-independent, so site redesigns can't break it,
        //    and it never focuses a text box (which used to switch on dictation).
        const known = cmd.site ? SITE_SEARCH[cmd.site] && cmd.site : currentSearchSite();
        if (known && !cmd.forceWeb) {
          const url = SITE_SEARCH[known].url(query, location.hostname);
          sidebar.toast(`🔍 Searching ${SITE_SEARCH[known].label} for: "${query}"`, 2500);
          send(MSG.NAVIGATE, { url });
          break;
        }

        // 2. Unknown site: try its on-page search box. 3. Fall back to Google.
        let handledOnSite = false;
        if (!cmd.forceWeb) {
          handledOnSite = performSiteSearch(query, sidebar);
        }

        if (!handledOnSite) {
          const searchUrl = `https://www.google.com/search?q=${encodeURIComponent(query)}`;
          sidebar.toast(`🔍 Searching Google: "${query}"`, 2500);
          send(MSG.NAVIGATE, { url: searchUrl });
        }
        break;
      }
      case "scroll-down": {
        const delta = Math.round(0.8 * window.innerHeight);
        if (document.scrollingElement) {
          document.scrollingElement.scrollBy({ top: delta, behavior: "smooth" });
        }
        window.scrollBy({ top: delta, behavior: "smooth" });
        break;
      }
      case "scroll-up": {
        const delta = Math.round(-0.8 * window.innerHeight);
        if (document.scrollingElement) {
          document.scrollingElement.scrollBy({ top: delta, behavior: "smooth" });
        }
        window.scrollBy({ top: delta, behavior: "smooth" });
        break;
      }
      case "scroll-top": {
        if (document.scrollingElement) {
          document.scrollingElement.scrollTo({ top: 0, behavior: "smooth" });
        }
        window.scrollTo({ top: 0, behavior: "smooth" });
        break;
      }
      case "scroll-bottom": {
        const bottom = Math.max(
          document.body?.scrollHeight || 0,
          document.documentElement?.scrollHeight || 0
        );
        if (document.scrollingElement) {
          document.scrollingElement.scrollTo({ top: bottom, behavior: "smooth" });
        }
        window.scrollTo({ top: bottom, behavior: "smooth" });
        break;
      }
      case "history-back":
        window.history.back();
        break;
      case "history-forward":
        window.history.forward();
        break;
      case "reload":
        window.location.reload();
        break;
      case "read-aloud":
        readAloud(sidebar);
        break;
      case "stop-audio":
        if (window.speechSynthesis?.speaking) {
          window.speechSynthesis.cancel();
          sidebar.toast("🔇 Audio stopped");
        }
        break;
      case "screenshot":
        takeScreenshot(sidebar);
        break;
      case "share":
        shareLink(sidebar);
        break;
      case "copy-link":
        copyLink(sidebar);
        break;
      case "caregiver":
        sendToCaregiver(sidebar, { pick: !!cmd.pick });
        break;
      case "open-settings":
        send(MSG.OPEN_OPTIONS).catch(() => sidebar.toast("Couldn't open Drishti settings"));
        break;
      case "like":
        likeCurrentItem(sidebar);
        break;
      case "show-links":
        window.Drishti?.hintsInstance?.show();
        break;
      case "click-link":
        // A deliberate click: if it lands in a text box, dictation may switch on.
        window.Drishti?.dictationInstance?.noteUserIntent?.();
        window.Drishti?.hintsInstance?.click(cmd.number);
        break;
      case "tab":
        send(MSG.TAB, { op: cmd.op, index: cmd.index, url: cmd.url, query: cmd.query })
          .then((res) => {
            if (!res?.ok) sidebar.toast(`Tab: ${res?.error || "failed"}`, 3000);
            else if (res.reachable === false) {
              sidebar.toast("This tab is a browser page — Drishti can't run there", 4000);
            }
          })
          .catch((err) => sidebar.toast(`Tab: ${err?.message || err}`, 3000));
        break;
      case "dictation-start":
        startDictationOnPage(sidebar);
        break;
      case "hide-links":
        window.Drishti?.hintsInstance?.hide();
        break;
      case "open-aac":
        sidebar.setAacOpen(true);
        break;
      case "close-aac":
        sidebar.setAacOpen(false);
        break;
      case "dictation-input":
        window.Drishti?.dictationInstance?.insertDictatedText(cmd.text);
        break;
      case "dictation-confirm":
        window.Drishti?.dictationInstance?.confirmAndSend();
        break;
      case "dictation-clear":
        window.Drishti?.dictationInstance?.clearText();
        break;
      case "dictation-exit":
        window.Drishti?.dictationInstance?.close();
        break;
      case "hud-log": {
        const rows = window.Drishti?.qualityLog || [];
        const csv = window.Drishti?.qualityCsv;
        if (!rows.length || !csv) {
          sidebar.toast("No tracking data yet — turn on Gaze first", 3000);
          break;
        }
        const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
        const saves = [saveCsv(`drishti-tracking-${stamp}.csv`, [csv.header(), ...rows])];
        // Accuracy runs (one row each, with provenance) + the raw samples behind them.
        // Check them with: node tools/recompute-accuracy.js <samples.csv> <accuracy.csv>
        const vRows = window.Drishti?.validationLog || [];
        const sRows = (window.Drishti?.validationSamples || []).flatMap((r) => r.rows);
        const cal = window.Drishti?.calibration;
        if (vRows.length && cal) {
          saves.push(saveCsv(`drishti-accuracy-${stamp}.csv`, [cal.validationCsvHeader(), ...vRows]));
          saves.push(saveCsv(`drishti-samples-${stamp}.csv`, [cal.samplesCsvHeader(), ...sRows]));
        }
        // Click/dwell errors behind the HUD's "recent clicks" figure (HUD part 2).
        const cRows = window.Drishti?.clickLog || [];
        const drift = window.Drishti?.drift;
        if (cRows.length && drift) saves.push(saveCsv(`drishti-clicks-${stamp}.csv`, [drift.CLICK_CSV_COLUMNS.join(","), ...cRows]));
        Promise.all(saves)
          .then((res) => {
            const bad = res.find((r) => !r?.ok);
            const extra = vRows.length ? ` + ${vRows.length} accuracy runs (${sRows.length} raw samples)` : "";
            const viaPage = res.some((r) => r?.via === "page");
            sidebar.toast(bad ? `Save failed: ${bad?.error || "unknown"}`
              : viaPage ? `💾 Download started: ${rows.length} tracking rows${extra} — check the browser's download prompt`
              : `💾 Saved ${rows.length} tracking rows${extra} to Downloads`, 4500);
          })
          .catch((err) => sidebar.toast(`Save failed: ${err?.message || err}`, 3500));
        break;
      }
      case "calibrate": {
        const g = window.__drishti?.gaze;
        if (!g) break;
        g.recalibrate().then((on) => window.__drishti?.syncGazeUi?.(on, { persist: true }));
        break;
      }
      case "validate": {
        const g = window.__drishti?.gaze;
        if (!g?.running) {
          sidebar.toast("Turn on Gaze or Head tracking first, then say “check accuracy”", 3500);
          break;
        }
        g.validate();
        break;
      }
      case "touch-up": {
        const g = window.__drishti?.gaze;
        if (!g) break;
        g.touchUp();
        break;
      }
      case "calib-forget":
        window.__drishti?.gaze?.forgetCalibration();
        break;
      case "hud": {
        const hud = window.Drishti?.hudInstance;
        if (!hud) break;
        if (!window.__drishti?.gaze?.running) {
          sidebar.toast("Turn on Gaze first — the tracking panel shows camera quality", 3500);
          break;
        }
        hud.setPinned(cmd.op === "show");
        sidebar.toast(cmd.op === "show" ? "📷 Tracking panel pinned (Alt+H to hide)" : "Tracking panel unpinned", 2500);
        break;
      }
      case "recenter":
        // (gaze lives inside init(); this handler is outside it)
        window.__drishti?.gaze?.recenter();
        break;
      case "smoothing": {
        // Plan item G: WebGazer ridge smoothing. Saved, so every tab and page uses it.
        const g = window.__drishti?.gaze;
        if (!g) {
          sidebar.toast("Camera tracking is unavailable on this page", 3000);
          break;
        }
        const changed = g.setSmoothing(cmd.level);
        send(MSG.SET_SETTINGS, { patch: { smoothing: g.smoothing } }).catch(() => {});
        sidebar.toast(changed
          ? `〰️ Smoothing: ${g.smoothing}. Say "check accuracy" to measure it`
          : `〰️ Smoothing is already ${g.smoothing}`, 3500);
        break;
      }
      case "face-switch": {
        // Plan item B: "blink click on", "mouth click off"…
        const d = window.__drishti;
        if (!d?.setFaceSwitch) {
          sidebar.toast("The facial switch needs camera tracking, which is unavailable on this page", 3500);
          break;
        }
        const mouth = cmd.kind === "mouth";
        const patch = mouth ? { switchMouth: cmd.on } : { switchBlink: cmd.on };
        // Turning the last switch off also ends "switch only", so dwell selects again.
        const cur = d.getSwitchSettings();
        if (!cmd.on && !(mouth ? cur.switchBlink : cur.switchMouth)) patch.switchOnly = false;
        d.setFaceSwitch(patch);
        const how = mouth ? "open your mouth wide for about half a second" : "close both eyes for about a second, then open them";
        let msg = cmd.on
          ? `${mouth ? "😮 Open-mouth" : "😑 Long-blink"} select on: look at a button, ${how}`
          : `${mouth ? "😮 Open-mouth" : "😑 Long-blink"} select off`;
        if (cmd.on && !d.gaze?.running) msg += ". Turn on Gaze or Head tracking to use it";
        sidebar.toast(msg, 5000);
        break;
      }
      case "switch-mode": {
        // Plan item B: "dwell only" / "switch only" / "dwell and switch".
        const d = window.__drishti;
        if (!d?.setFaceSwitch) {
          sidebar.toast("The facial switch needs camera tracking, which is unavailable on this page", 3500);
          break;
        }
        const cur = d.getSwitchSettings();
        if (cmd.mode === "dwell-only") {
          d.setFaceSwitch({ switchBlink: false, switchMouth: false, switchOnly: false });
          sidebar.toast("⏳ Dwell only: a button selects when its ring fills", 3500);
        } else if (cmd.mode === "switch-only") {
          if (!cur.switchBlink && !cur.switchMouth) {
            sidebar.toast('Turn a switch on first: say "blink click on" or "mouth click on"', 4500);
          } else {
            d.setFaceSwitch({ switchOnly: true });
            sidebar.toast("Switch only: the ring fills, then blink long or open your mouth to select", 4500);
          }
        } else {
          d.setFaceSwitch({ switchOnly: false });
          sidebar.toast(cur.switchBlink || cur.switchMouth
            ? "Dwell and switch: either one selects"
            : 'Dwell is on. Say "blink click on" or "mouth click on" to add a switch', 4000);
        }
        break;
      }
      case "tracking": {
        const setTracking = window.__drishti?.setTracking;
        if (!setTracking) {
          sidebar.toast("Camera tracking is unavailable on this page — mouse still works", 3500);
          break;
        }
        setTracking(cmd.op === "on", cmd.mode);
        break;
      }
      case "set-tracking-mode": {
        const g = window.__drishti?.gaze;
        if (cmd.mode && g) {
          g.setTrackingMode(cmd.mode);
          sidebar.setTrackingMode(cmd.mode);
          send(MSG.SET_SETTINGS, { patch: { trackingMode: cmd.mode } }).catch(() => {});
        }
        break;
      }
      default:
        window.Drishti?.log?.(`[Drishti] Voice action: ${cmd.action}`, cmd);
    }
  }

  async function init() {
    const host = mountHost();

    let settings = { dwellMs: 750, cooldownMs: 400 };
    const browserName = window.Drishti?.platform?.name || "unknown";
    try {
      const pong = await send(MSG.PING);
      const res = await send(MSG.GET_SETTINGS);
      settings = res?.settings || settings;
      console.log(`[Drishti] content script ready (browser: ${browserName}):`, {
        pong,
        settings,
        host,
      });
    } catch (err) {
      console.warn("[Drishti] could not reach service worker; using defaults:", err);
    }

    const { Sidebar, DwellEngine } = window.Drishti || {};
    if (!Sidebar || !DwellEngine) {
      console.error("[Drishti] sidebar/dwell modules missing — check manifest load order");
      return;
    }

    let sidebar, dwell;
    let noteDwell = () => {}; // set once gaze exists (click-based drift, HUD part 2)
    try {
      sidebar = new Sidebar(host);
      dwell = new DwellEngine({
        dwellMs: settings.dwellMs,
        cooldownMs: settings.cooldownMs,
        onState: (info) => sidebar.renderDwell(info),
        onFire: (() => {
          const fire = makeFireHandler(sidebar);
          // A facial-switch fire (meta.via) is not a dwell: the gaze samples around a
          // blink are not where the user looked, so it doesn't feed click-based drift.
          return (zone, meta) => { if (!meta?.via) noteDwell(zone); fire(zone); };
        })(),
      });
      dwell.setZones(sidebar.getZones());
      dwell.start();
    } catch (err) {
      console.error("[Drishti] sidebar construction failed:", err);
      return;
    }

    let lastMouseMoveTime = 0;

    // Facial switch (plan item B): a long blink or a held open mouth selects the
    // button under the pointer, through the dwell engine (dwell.fireAt).
    const FSW = window.Drishti?.facialSwitch;
    let switchSettings = {
      switchBlink: settings.switchBlink === true,
      switchMouth: settings.switchMouth === true,
      switchOnly: settings.switchOnly === true,
    };
    const switchCfg = () => (FSW ? FSW.switchConfig(switchSettings) : { blink: false, mouth: false, dwellFires: true });
    dwell.dwellFires = switchCfg().dwellFires;
    const aimHist = []; // recent tracker pointer points the dwell engine used {x, y, t}
    const AIM_LEAD_MS = 120; // eyelids start closing a moment before both eyes count as closed
    const AIM_MAX_AGE_MS = 1500; // an older point is not where the user is looking now
    let eyesShut = false; // long-blink candidate in progress: freeze the gaze pointer
    let blinkAim = null; // where the pointer was just before the eyes closed
    let mouthHold = null; // open-mouth build-up 0–1 while in progress
    const recentAim = (before) => {
      for (let i = aimHist.length - 1; i >= 0; i--) if (aimHist[i].t <= before) return aimHist[i];
      return null;
    };
    const applyHold = () => dwell.setHold(eyesShut || mouthHold != null, mouthHold);
    const clearSwitchState = () => {
      eyesShut = false;
      blinkAim = null;
      mouthHold = null;
      applyHold();
    };
    const handleFaceSwitch = (e) => {
      const now = performance.now();
      switch (e.type) {
        case "blink-start": {
          eyesShut = true;
          const a = recentAim(now - AIM_LEAD_MS) || aimHist[0] || null;
          blinkAim = a && now - a.t <= AIM_MAX_AGE_MS ? a : null;
          applyHold();
          break;
        }
        case "blink-end":
          eyesShut = false;
          blinkAim = null;
          applyHold();
          break;
        case "mouth-progress":
          mouthHold = e.progress;
          applyHold();
          break;
        case "mouth-end":
          mouthHold = null;
          applyHold();
          break;
        case "fire": {
          const last = aimHist[aimHist.length - 1];
          const aim = e.kind === "blink" ? blinkAim : last && now - last.t <= AIM_MAX_AGE_MS ? last : null;
          const zone = aim ? dwell.fireAt(aim.x, aim.y, { via: e.kind }) : null;
          console.log(`[Drishti] facial switch: ${e.kind} (${Math.round(e.heldMs)} ms) → ${zone ? zone.id : "no button"}`);
          if (!zone) {
            sidebar.toast(e.kind === "blink" ? "😑 Long blink: look at a button first" : "😮 Open mouth: look at a button first", 1800);
          }
          break;
        }
      }
    };

    // Input driver #1: the mouse. Always on as the fallback (§2 redundancy) — even
    // with gaze enabled, the mouse can still drive the same dwell engine.
    window.addEventListener("mousemove", (e) => {
      lastMouseMoveTime = Date.now();
      dwell.update(e.clientX, e.clientY, "mouse");
      window.Drishti?.dictationInstance?.updatePointer(e.clientX, e.clientY);
    }, {
      passive: true,
    });
    document.addEventListener("mouseleave", () => dwell.clearPoint(), { passive: true });

    // Input driver #2: gaze (Step 3). Lazy/opt-in — WebGazer only starts when the
    // user flips the sidebar toggle. It feeds the SAME dwell.update(x, y), so the
    // hover → ring → fire flow is identical to the mouse.
    let smoothedX = null;
    let smoothedY = null;
    let gaze = null;
    let voice = null;

    // Tracking-quality HUD (review-fix item 4). Visible only while tracking runs.
    const { TrackingHud, assessQuality } = window.Drishti || {};
    const hud = TrackingHud ? new TrackingHud() : null;
    window.Drishti.hudInstance = hud;
    // Tracking log for the measurement phase: last ~30 min at 5 Hz, in memory only,
    // downloaded as CSV only when the user says "save tracking log".
    const LOG_MAX_ROWS = 9000;
    const qualityLog = [];
    window.Drishti.qualityLog = qualityLog;
    // Accuracy results from validation dots (CSV rows), saved with the tracking log.
    const validationLog = [];
    window.Drishti.validationLog = validationLog;
    // Every raw gaze sample behind those results (drishti-samples-*.csv), so each
    // figure can be recomputed: node tools/recompute-accuracy.js samples.csv accuracy.csv
    const SAMPLES_MAX_ROWS = 30000;
    const validationSamples = []; // [{ runId, rows }] — trimmed by whole runs only
    window.Drishti.validationSamples = validationSamples;
    let resumeCheck = null; // posture check after a saved calibration is reused

    // HUD part 2 — click-based drift. When the user clicks with the mouse, or a gaze
    // dwell fires a button, they were looking at it: gaze just before vs the target is
    // an error sample with no extra task. Figures from before a calibration, touch-up,
    // recenter or mode switch are dropped (gaze.modelEpoch changes).
    const DR = window.Drishti?.drift;
    const gazeBuf = []; // recent gaze points {x, y, t}, eye-gaze mode only
    const clickDrift = DR ? new DR.ClickDrift() : null;
    const clickLog = [];
    window.Drishti.clickLog = clickLog;
    let driftEpoch = -1;
    let lastDriftToast = 0;
    const CLICK_TARGETS = "a[href], button, input, select, textarea, summary, label, [role=button], [role=link], [role=tab], [role=menuitem], [onclick]";
    const syncDriftEpoch = () => {
      if (gaze && gaze.modelEpoch !== driftEpoch) {
        driftEpoch = gaze.modelEpoch;
        clickDrift?.clear();
        gazeBuf.length = 0;
      }
    };
    const noteClick = (target, source) => {
      if (!clickDrift || !gaze?.running || gaze.trackingMode !== "gaze" || gaze._isCalibrating) return;
      syncDriftEpoch();
      const g = DR.gazeBefore(gazeBuf, performance.now());
      if (!g || !clickDrift.add(g, target, source)) return;
      clickLog.push(DR.clickCsvRow({ gaze: g, target, source, epoch: gaze.modelEpoch, offset: { dx: gaze.recenterOffsetX, dy: gaze.recenterOffsetY } }));
      if (clickLog.length > 2000) clickLog.shift();
    };
    noteDwell = (zone) => {
      if (dwell?.source !== "gaze") return;
      const r0 = zone.getRect?.();
      const r = r0?.rawRect || r0;
      if (!r) return;
      noteClick({ x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2, w: r.right - r.left, h: r.bottom - r.top }, "dwell");
    };
    document.addEventListener("click", (e) => {
      if (!e.isTrusted || e.button !== 0 || !Number.isFinite(e.clientX)) return;
      const el = e.target?.closest?.(CLICK_TARGETS); // small, definite targets only
      if (!el) return;
      const r = el.getBoundingClientRect();
      noteClick({ x: e.clientX, y: e.clientY, w: r.width, h: r.height }, "mouse");
    }, { capture: true, passive: true });

    const { GazeController } = window.Drishti || {};
    if (GazeController) {
      gaze = new GazeController({
        trackingMode: settings.trackingMode || "gaze",
        smoothing: settings.smoothing || "off",
        faceSwitch: switchCfg(),
        onFaceSwitch: handleFaceSwitch,
        onGaze: (x, y, mode) => {
          // Eyes shut for a possible long blink: these are not gaze predictions. Keep
          // the pointer where it was (head mode does not use the eyes, so it carries on).
          if (eyesShut && mode !== "head") return;
          if (DR && mode !== "head") {
            const t = performance.now();
            gazeBuf.push({ x, y, t });
            DR.trimGazeBuffer(gazeBuf, t);
          }
          if (Date.now() - lastMouseMoveTime > 1500) {
            const curX = Math.max(0, Math.min(window.innerWidth, x));
            const curY = Math.max(0, Math.min(window.innerHeight, y));

            if (smoothedX === null || smoothedY === null) {
              smoothedX = curX;
              smoothedY = curY;
            } else {
              const dx = curX - smoothedX;
              const dy = curY - smoothedY;
              const dist = Math.hypot(dx, dy);

              // Accela Non-Linear Velocity Damping Filter (Opentrack mathematical model):
              // 1. Deadband: freeze physiological micro-tremor and webcam sensor noise (< 3.0px)
              const DEAD_BAND_PX = 3.0;
              if (dist > DEAD_BAND_PX) {
                // 2. Continuous Linear Gain: fast convergence (alpha 0.38 - 0.92) eliminates trailing lag
                const SACCADE_DIST_PX = 65.0;
                const normDist = Math.min(1.0, (dist - DEAD_BAND_PX) / (SACCADE_DIST_PX - DEAD_BAND_PX));
                const alpha = 0.38 + (0.92 - 0.38) * normDist;

                let step = alpha * dist;
                // 3. Slew Rate Cap: 240px/frame allows instantaneous saccadic snapping
                const MAX_STEP_PX = 240;
                if (step > MAX_STEP_PX) {
                  step = MAX_STEP_PX;
                }

                smoothedX += (dx / dist) * step;
                smoothedY += (dy / dist) * step;
              }
            }

            // Natural Smooth Gaze Tracking:
            // Cursor follows smoothed gaze position. When hovering, gently bias 45% toward button center.
            let cursorX = smoothedX;
            let cursorY = smoothedY;
            if (dwell.zoneId) {
              const btnObj = sidebar.buttons.get(dwell.zoneId);
              if (btnObj?.el) {
                const r = btnObj.el.getBoundingClientRect();
                const centerX = r.left + r.width / 2;
                const centerY = r.top + r.height / 2;
                // Stronger magnetic pull (45%) locks the visual cursor onto the button center
                cursorX = 0.55 * smoothedX + 0.45 * centerX;
                cursorY = 0.55 * smoothedY + 0.45 * centerY;
              }
            }
            sidebar.updateGazeCursor(cursorX, cursorY, true);

            dwell.update(smoothedX, smoothedY, mode === "head" ? "head" : "gaze");
            aimHist.push({ x: smoothedX, y: smoothedY, t: performance.now() });
            if (aimHist.length > 40) aimHist.shift();
            window.Drishti?.dictationInstance?.updatePointer(cursorX, cursorY);
          } else {
            smoothedX = null;
            smoothedY = null;
            sidebar.updateGazeCursor(0, 0, false);
          }
        },
        onCalibComplete: () => {
          smoothedX = null;
          smoothedY = null;
        },
        onValidation: (rep, info) => {
          const cal = window.Drishti?.calibration;
          if (cal) {
            // One accuracy row (with where it came from) + every raw sample behind it.
            validationLog.push(cal.validationCsvRow(rep, {
              mode: info.mode, redone: info.redone, kind: info.kind, runId: info.runId,
              calibSource: info.calibSource, recenter: info.recenter, smoothing: info.smoothing,
            }));
            validationSamples.push({ runId: info.runId, rows: cal.sampleCsvRows(info.runId, info.raw || [], {
              viewportW: info.viewport?.w, viewportH: info.viewport?.h,
            }) });
            // Over the cap: drop the OLDEST WHOLE run — its samples and its accuracy row
            // together, so every remaining row stays recomputable.
            let total = validationSamples.reduce((a, r) => a + r.rows.length, 0);
            while (total > SAMPLES_MAX_ROWS && validationSamples.length > 1) {
              const old = validationSamples.shift();
              total -= old.rows.length;
              const i = validationLog.findIndex((row) => row.split(",")[1] === old.runId);
              if (i >= 0) validationLog.splice(i, 1);
            }
          }
          console.log(`[Drishti] accuracy run ${info.runId} (${info.kind}, ${info.mode}, calibration ${info.calibSource?.kind}): ${rep.accuracyPx} px ≈${rep.accuracyDeg}°, jitter ${rep.precisionPx} px, ${rep.measured}/${rep.total} dots, grade ${rep.grade}`, rep);
        },
        onPointerStop: () => {
          // The tracker stopped driving the pointer (no face, tracking off, overlay
          // open): drop its last point so nothing dwells or fires on a stale spot.
          // The mouse, if it is in use, keeps its own point.
          if (dwell.source !== "mouse" || Date.now() - lastMouseMoveTime > 1500) dwell.clearPoint();
          sidebar.updateGazeCursor(0, 0, false);
          smoothedX = null;
          smoothedY = null;
          aimHist.length = 0;
          clearSwitchState();
        },
        onRestored: () => {
          // Quick check after reusing a saved calibration: is the user still sitting
          // the way they were when it was made? Watch ~3 s of quality readings.
          resumeCheck = { until: Date.now() + 3000, n: 0, moved: 0 };
        },
        onQuality: (raw) => {
          if (!assessQuality) return;
          const q = assessQuality(raw);
          hud?.update(q, raw);
          // HUD part 2: what has been MEASURED for this setup (never a live accuracy claim).
          syncDriftEpoch();
          const eyeMode = gaze.trackingMode === "gaze";
          const clicks = eyeMode ? clickDrift?.summary({ distanceCm: raw.distanceCm }) : null;
          const la = gaze.lastAccuracy;
          const measured = eyeMode && la && la.epoch === gaze.modelEpoch ? la : null;
          const bubble = eyeMode && DR ? DR.bubbleRadius({ validatedPx: measured?.px, clickPx: clicks?.errPx }) : null;
          sidebar.setBubble(bubble);
          const arrow = clicks && DR ? DR.directionArrow(clicks.shift.dx, clicks.shift.dy) : "";
          hud?.setMeasured({ measured, clicks, arrow, mode: gaze.trackingMode });
          if (clicks?.suggest && !raw.calibrating && Date.now() - lastDriftToast > 5 * 60 * 1000) {
            lastDriftToast = Date.now();
            sidebar.toast(`Your gaze seems to land ${arrow} of where you click (≈${Math.round(clicks.shiftPx)} px). Say “touch up” to correct it`, 6000);
          }
          raw = {
            ...raw, offsetDx: gaze.recenterOffsetX, offsetDy: gaze.recenterOffsetY, modelEpoch: gaze.modelEpoch,
            measuredPx: measured?.px, measuredSource: measured?.source, clickN: clicks?.n,
            clickErrPx: clicks?.errPx, clickShiftDx: clicks?.shift.dx, clickShiftDy: clicks?.shift.dy, bubblePx: bubble,
          };
          if (resumeCheck && raw.faceFound && raw.baseline) {
            resumeCheck.n++;
            if (window.Drishti?.calibration?.poseMoved(q)) resumeCheck.moved++;
            if (Date.now() > resumeCheck.until) {
              if (resumeCheck.n >= 5 && resumeCheck.moved / resumeCheck.n > 0.6) {
                sidebar.toast(`You've moved since calibrating (${q.top}). Follow the tracking panel back, or say "calibrate"`, 6000);
              }
              resumeCheck = null;
            }
          }
          const csv = window.Drishti?.qualityCsv;
          if (csv) {
            qualityLog.push(csv.row(raw, q));
            if (qualityLog.length > LOG_MAX_ROWS) qualityLog.shift();
          }
        },
        onAudioState: (st) => {
          if (voice) voice.updateAudioState(st);
          sidebar.setAudioState?.(st);
        },
        toast: (m, ms) => sidebar.toast(m, ms),
      });

      // Synchronize tracking mode with sidebar
      sidebar.setTrackingMode(settings.trackingMode || "gaze");
      sidebar.onModeToggle(async (mode) => {
        gaze?.setTrackingMode(mode);
        try {
          await send(MSG.SET_SETTINGS, { patch: { trackingMode: mode } });
        } catch (_) {}
        sidebar.toast(mode === "head" ? "👤 Switched to Head Motion Mode" : "👁️ Switched to Eye Gaze Mode", 3000);
      });

      // gazeWanted = the user's saved choice (shared by all tabs). Like voice, only the
      // VISIBLE tab runs the camera: a hidden tab releases it, and tracking resumes when
      // the tab is shown again or a new page loads, reusing the saved calibration.
      let gazeWanted = !!settings.gazeEnabled;
      let gazeBusy = false;

      // Keep the sidebar button, HUD and cursor in step with the tracker.
      // persist: the user turned it on/off (not just a tab being hidden).
      const syncGazeUi = (on, { persist = false } = {}) => {
        sidebar.setGazeState(on);
        hud?.setVisible(on);
        if (!on) {
          sidebar.updateGazeCursor(0, 0, false);
          smoothedX = null;
          smoothedY = null;
        }
        // A tab hidden mid-calibration ends it; that is a pause, not "turn Gaze off".
        if (persist && (on || document.visibilityState === "visible")) {
          gazeWanted = on;
          send(MSG.SET_SETTINGS, { patch: { gazeEnabled: on } }).catch(() => {});
        }
      };

      const isVisible = () => document.visibilityState === "visible";
      const resumeGaze = async () => {
        if (!gazeWanted || gaze.running || gazeBusy || !isVisible()) return;
        gazeBusy = true;
        try {
          const on = await gaze.enable({ resume: true });
          if (on && !isVisible()) await gaze.disable({ silent: true }); // hidden meanwhile
          // Nothing to reuse (expired, window moved, none saved): switch the saved
          // preference off so every page load doesn't retry and toast again.
          syncGazeUi(gaze.running, { persist: !on && !!gaze.lastResumeFailure });
        } finally {
          gazeBusy = false;
        }
      };
      if (gazeWanted) resumeGaze();

      document.addEventListener("visibilitychange", () => {
        if (isVisible()) {
          resumeGaze();
        } else if (gaze.running) {
          gaze.disable({ silent: true }); // pause only: gazeWanted is unchanged
          syncGazeUi(false);
        }
      });

      ext.storage?.onChanged?.addListener((changes, area) => {
        const next = area === "local" ? changes["drishti:settings"]?.newValue : null;
        if (next && typeof next.gazeEnabled === "boolean") gazeWanted = next.gazeEnabled;
        if (next && (next.trackingMode === "gaze" || next.trackingMode === "head") && next.trackingMode !== gaze.trackingMode) {
          gaze.setTrackingMode(next.trackingMode);
          sidebar.setTrackingMode(next.trackingMode);
        }
        if (next && typeof next.smoothing === "string") gaze.setSmoothing(next.smoothing);
        if (next && ["switchBlink", "switchMouth", "switchOnly"].some((k) => k in next)) {
          switchSettings = { switchBlink: next.switchBlink === true, switchMouth: next.switchMouth === true, switchOnly: next.switchOnly === true };
          applySwitch();
        }
      });

      sidebar.onGazeToggle(async () => {
        if (gazeBusy) {
          sidebar.toast("Camera is starting… one moment", 2000);
          return;
        }
        gazeBusy = true;
        // Turning on waits for the camera AND the whole calibration; say so meanwhile
        // instead of showing "Gaze off" while the camera is running.
        if (!gaze.running) sidebar.setGazeStarting();
        try {
          const on = await gaze.toggle();
          syncGazeUi(on, { persist: true });
        } finally {
          gazeBusy = false;
        }
      });

      // Voice "gaze on" / "head on" / "tracking off". Same path as the sidebar Gaze
      // toggle (amber "starting" state, saved choice, auto-resume behave the same).
      // mode: which tracking to start (omitted = keep the current mode).
      const setTracking = async (on, mode) => {
        if (gazeBusy) {
          sidebar.toast("Camera is starting… one moment", 2000);
          return;
        }
        const switching = mode && mode !== gaze.trackingMode;
        if (switching) {
          gaze.setTrackingMode(mode);
          sidebar.setTrackingMode(mode);
          send(MSG.SET_SETTINGS, { patch: { trackingMode: mode } }).catch(() => {});
        }
        if (on === gaze.running) {
          if (!on) sidebar.toast("Tracking is already off", 2500);
          else if (switching) sidebar.toast(mode === "head" ? "👤 Switched to Head Motion Mode" : "👁️ Switched to Eye Gaze Mode", 3000);
          else sidebar.toast(gaze.trackingMode === "head" ? "👤 Head tracking is already on" : "👁️ Gaze is already on", 2500);
          return;
        }
        gazeBusy = true;
        try {
          if (on) {
            sidebar.setGazeStarting();
            syncGazeUi(await gaze.enable(), { persist: true });
          } else {
            await gaze.disable();
            syncGazeUi(false, { persist: true });
          }
        } finally {
          gazeBusy = false;
        }
      };

      // Plan item B: apply the facial-switch settings here, and save them (every tab
      // follows through storage.onChanged). Returns the effective configuration.
      function applySwitch() {
        const c = switchCfg();
        dwell.dwellFires = c.dwellFires;
        gaze.setFaceSwitch(c);
        if (!c.blink && !c.mouth) clearSwitchState();
        return c;
      }
      const setFaceSwitch = (patch) => {
        switchSettings = { ...switchSettings, ...patch };
        const c = applySwitch();
        send(MSG.SET_SETTINGS, { patch }).catch(() => {});
        return c;
      };

      window.__drishti = { host, settings, sidebar, dwell, gaze, MSG, syncGazeUi, setTracking, setFaceSwitch, getSwitchSettings: () => ({ ...switchSettings }) };
    } else {
      console.warn("[Drishti] GazeController missing — mouse only (check manifest)");
      window.__drishti = { host, settings, sidebar, dwell, MSG };
    }

    // Voice Engine (Multimodal Voice & Command Navigation)
    const { VoiceEngine } = window.Drishti || {};
    if (VoiceEngine) {
      voice = new VoiceEngine({
        onCommand: (cmd) => handleVoiceCommand(cmd, sidebar),
        onStatus: (st) => sidebar.setVoiceState(st.active),
        toast: (m, ms) => sidebar.toast(m, ms),
        startAudioProcessor: () => gaze?.startAudio?.(),
        stopAudioProcessor: () => gaze?.stopAudio?.(),
      });

      // voiceWanted = the user's saved choice (shared by all tabs). Only the VISIBLE
      // tab actually listens: Chrome/Edge allow one speech recognizer at a time, and
      // background tabs used to keep cancelling the foreground one ("Error: aborted").
      let voiceWanted = !!settings.voiceEnabled;
      const isVisible = () => document.visibilityState === "visible";

      const resumeVoice = (reason) => {
        if (!voiceWanted || voice.active || !isVisible()) return;
        voice.start(false).then((on) => {
          sidebar.setVoiceState(on);
          if (on) sidebar.toast(`🎙️ Voice ${reason} — say "help" for commands (Alt+V turns it off)`, 3500);
        }).catch((err) => console.warn("[Drishti] voice resume failed:", err));
      };

      // Auto-resume across page loads (only in the tab you are looking at)
      if (voiceWanted) {
        console.log("[Drishti] Auto-resuming Voice from saved settings");
        resumeVoice("resumed");
      }

      document.addEventListener("visibilitychange", () => {
        if (isVisible()) {
          resumeVoice("on in this tab");
        } else if (voice.active) {
          voice.stop(); // pause only; voiceWanted (the saved setting) is unchanged
          sidebar.setVoiceState(false);
        }
      });

      const toggleVoice = async () => {
        const on = await voice.toggle();
        voiceWanted = on;
        sidebar.setVoiceState(on);
        try {
          await send(MSG.SET_SETTINGS, { patch: { voiceEnabled: on } });
        } catch (e) {
          /* best effort */
        }
      };

      sidebar.onVoiceToggle(toggleVoice);

      // Quick keyboard shortcut Alt+V to toggle voice
      window.addEventListener("keydown", (e) => {
        if (e.altKey && (e.key === "v" || e.key === "V")) {
          e.preventDefault();
          toggleVoice();
        }
      });

      // Quick keyboard shortcut Alt+H to pin / unpin the tracking-quality panel
      window.addEventListener("keydown", (e) => {
        if (e.altKey && (e.key === "h" || e.key === "H")) {
          e.preventDefault();
          handleVoiceCommand({ action: "hud", op: window.Drishti?.hudInstance?.pinned ? "hide" : "show" }, sidebar);
        }
      });

      // Quick keyboard shortcut Alt+C to re-center pointer / head pose
      window.addEventListener("keydown", (e) => {
        if (e.altKey && (e.key === "c" || e.key === "C")) {
          e.preventDefault();
          gaze?.recenter();
        }
      });

      // Quick keyboard shortcut Alt+M to toggle tracking mode (Eye Gaze vs Head Motion)
      window.addEventListener("keydown", async (e) => {
        if (e.altKey && (e.key === "m" || e.key === "M")) {
          e.preventDefault();
          const next = gaze?.trackingMode === "head" ? "gaze" : "head";
          gaze?.setTrackingMode(next);
          sidebar.setTrackingMode(next);
          try {
            await send(MSG.SET_SETTINGS, { patch: { trackingMode: next } });
          } catch (_) {}
          sidebar.toast(next === "head" ? "👤 Switched to Head Motion Mode" : "👁️ Switched to Eye Gaze Mode", 3000);
        }
      });

      // Real-time multi-tab synchronization of voice state
      if (ext.storage?.onChanged) {
        ext.storage.onChanged.addListener((changes, area) => {
          if (area === "local" && changes["drishti:settings"]) {
            const next = changes["drishti:settings"].newValue;
            if (next && typeof next.voiceEnabled === "boolean") {
              voiceWanted = next.voiceEnabled;
              if (voiceWanted) {
                resumeVoice("on"); // no-op unless this tab is visible
              } else if (voice.active) {
                voice.stop();
                sidebar.setVoiceState(false);
              }
            }
          }
        });
      }

      window.__drishti.voice = voice;
    }

    // Numbered Link Hints Engine (Vimium-Style Hands-Free Clicker)
    const { HintsEngine } = window.Drishti || {};
    if (HintsEngine) {
      const hints = new HintsEngine({
        toast: (m, ms) => sidebar.toast(m, ms),
      });
      window.Drishti.hintsInstance = hints;
      window.__drishti.hints = hints;

      // Quick keyboard shortcut Alt+L to toggle link hints
      window.addEventListener("keydown", (e) => {
        if (e.altKey && (e.key === "l" || e.key === "L")) {
          e.preventDefault();
          hints.toggle();
        }
      });
    }

    // AAC Quick-Reply Speech Engine
    const { AacEngine } = window.Drishti || {};
    if (AacEngine) {
      const aac = new AacEngine({
        toast: (m, ms) => sidebar.toast(m, ms),
      });
      window.Drishti.aacInstance = aac;
      window.__drishti.aac = aac;

      // Sync dwell zones whenever AAC drawer opens or closes
      sidebar.onAacToggle((isOpen) => {
        dwell.setZones(sidebar.getZones());
        if (isOpen) {
          sidebar.toast("🗣️ Quick Talk Menu: Gaze at any phrase to speak aloud", 3000);
        }
      });

      // Quick keyboard shortcut Alt+A to toggle AAC mode
      window.addEventListener("keydown", (e) => {
        if (e.altKey && (e.key === "a" || e.key === "A")) {
          e.preventDefault();
          sidebar.toggleAac();
        }
      });
    }

    // Social Media Voice Dictation & Gaze Confirmation Guardrail
    const { DictationEngine } = window.Drishti || {};
    if (DictationEngine) {
      const dictation = new DictationEngine({
        sidebar,
        voiceEngine: window.__drishti?.voice,
        toast: (m, ms) => sidebar.toast(m, ms),
      });
      window.Drishti.dictationInstance = dictation;
      window.__drishti.dictation = dictation;

      // Quick keyboard shortcut Alt+D to toggle dictation on active input
      window.addEventListener("keydown", (e) => {
        if (e.altKey && (e.key === "d" || e.key === "D")) {
          e.preventDefault();
          startDictationOnPage(sidebar);
        }
      });
    }

    // Quick keyboard shortcut Alt+S to share the page. A key press lets the browser
    // open the share sheet (voice cannot); if it can't, the link is copied.
    window.addEventListener("keydown", (e) => {
      if (e.altKey && !e.ctrlKey && !e.shiftKey && (e.key === "s" || e.key === "S")) {
        e.preventDefault();
        shareLink(sidebar);
      }
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }
})();
