// Tara start page (replaces the browser's new-tab page).
//
// The browser's own new-tab page can't run extensions, so a gaze-only user who opened
// the browser (or a new tab) had no sidebar and was stuck. This page loads Tara's
// normal scripts (sidebar, gaze, voice, dwell — see start.html), adds big tiles for
// favourite sites, Search, Quick Talk and Calibrate, and gives those tiles to the same
// dwell engine as the sidebar (content.js asks window.Drishti.startPage for zones).
//
// The top half of this file is pure helpers (unit-tested in tests/start-page.test.js).

(() => {
  "use strict";

  const SITES_KEY = "drishti:startSites"; // the caregiver's tile list (settings page)
  const HINT_KEY = "drishti:startHintDone"; // first-time hint hidden after the first gaze open
  const MAX_SITES = 6;

  // The big tiles sit right in the path the eyes take to the sidebar, and a new tab
  // opens with the eyes in the middle of the screen. So they are deliberately slower
  // than the sidebar (testers found they fired before they could look away):
  const TILE_DWELL = {
    graceMs: 1500, //    after the page appears, the tiles don't react at all
    dwellScale: 2, //    twice the user's dwell time…
    maxDwellMs: 3000, // …but never more than 3 s
    startDelayMs: 350, // the ring starts only after the pointer has rested this long
  };

  const DEFAULT_SITES = [
    { name: "YouTube", url: "https://www.youtube.com/" },
    { name: "Google", url: "https://www.google.com/" },
    { name: "Wikipedia", url: "https://www.wikipedia.org/" },
    { name: "WhatsApp", url: "https://web.whatsapp.com/" },
    { name: "Facebook", url: "https://www.facebook.com/" },
    { name: "News", url: "https://www.bbc.com/news" },
  ];

  const TIPS = [
    "Try saying “open YouTube”",
    "Try saying “search for cricket scores”",
    "Say “quick talk” to speak a phrase out loud",
    "Say “calibrate” if the pointer drifts",
    "Look at Links in the sidebar to click a link by gaze",
    "Say “dwell slower” if tiles open too quickly",
  ];

  /** "Good morning" / "Good afternoon" / "Good evening" for an hour 0–23. */
  function greeting(hour) {
    if (hour >= 5 && hour < 12) return "Good morning";
    if (hour >= 12 && hour < 17) return "Good afternoon";
    return "Good evening";
  }

  /**
   * A web address a caregiver typed, made safe to open: adds https:// when missing,
   * allows only http(s) (never javascript:, file:, chrome: …). Returns null if invalid.
   */
  function cleanUrl(raw) {
    let s = String(raw || "").trim();
    if (!s) return null;
    if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) s = "https://" + s;
    let u;
    try { u = new URL(s); } catch { return null; }
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    if (!u.hostname.includes(".") && u.hostname !== "localhost") return null;
    return u.href;
  }

  /** The name shown on a tile: the given name, else the site's host ("bbc.com"). */
  function siteName(name, url) {
    const n = String(name || "").replace(/\s+/g, " ").trim().slice(0, 24);
    if (n) return n;
    try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return "Site"; }
  }

  /**
   * The tile list from storage: valid entries only, at most 6, names filled in.
   * Nothing saved (or nothing valid) → the defaults, so the page is never empty.
   */
  function normalizeSites(list) {
    if (!Array.isArray(list)) return DEFAULT_SITES.map((s) => ({ ...s }));
    const out = [];
    for (const item of list) {
      const url = cleanUrl(item?.url);
      if (!url) continue;
      out.push({ name: siteName(item.name, url), url });
      if (out.length === MAX_SITES) break;
    }
    return out.length ? out : DEFAULT_SITES.map((s) => ({ ...s }));
  }

  /** The tiles, in dwell order: Search, the sites, Quick Talk, Calibrate. */
  function tileList(sites) {
    return [
      { id: "start-search", kind: "search", label: "Search the web" },
      ...sites.map((s, i) => ({ id: `start-site-${i}`, kind: "site", label: s.name, url: s.url })),
      { id: "start-talk", kind: "talk", label: "Quick Talk" },
      { id: "start-calibrate", kind: "calibrate", label: "Calibrate" },
    ];
  }

  const api = { SITES_KEY, HINT_KEY, MAX_SITES, TILE_DWELL, DEFAULT_SITES, TIPS, greeting, cleanUrl, siteName, normalizeSites, tileList };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof window === "undefined") return;
  window.Drishti = window.Drishti || {};
  window.Drishti.start = api;

  // ---------------------------------------------------------------------------------
  // The page itself (only on start.html)
  // ---------------------------------------------------------------------------------
  const root = document.getElementById("tara-start");
  if (!root) return;

  const ext = typeof chrome !== "undefined" ? chrome : typeof browser !== "undefined" ? browser : null;
  const $ = (id) => document.getElementById(id);
  const tileEls = new Map(); // id -> { el, tile }
  let tiles = [];

  // Clock + greeting, refreshed every 10 s.
  function tick() {
    const d = new Date();
    $("clock").textContent = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    $("greeting").textContent = greeting(d.getHours());
  }
  tick();
  setInterval(tick, 10_000);

  // Rotating voice tip.
  let tipIndex = Math.floor(Math.random() * TIPS.length);
  const showTip = () => { $("tip").textContent = TIPS[tipIndex++ % TIPS.length]; };
  showTip();
  setInterval(showTip, 9000);

  // Site icon: the browser's own cached icon for the site (needs the "favicon"
  // permission); a big first letter if there isn't one. For a site the browser hasn't
  // visited it returns a grey "blank page" picture, so each icon is compared with the
  // one it gives for an address that can't exist, and that picture is never shown.
  const faviconUrl = (pageUrl) => ext.runtime.getURL(`/_favicon/?pageUrl=${encodeURIComponent(pageUrl)}&size=64`);
  const pixels = (img) => {
    try {
      const c = document.createElement("canvas");
      c.width = c.height = 32;
      const g = c.getContext("2d", { willReadFrequently: true });
      g.drawImage(img, 0, 0, 32, 32);
      return g.getImageData(0, 0, 32, 32).data.join(",");
    } catch { return null; }
  };
  const blankIcon = new Promise((resolve) => {
    if (!ext?.runtime?.getURL) return resolve(null);
    const img = new Image();
    img.onload = () => resolve(pixels(img));
    img.onerror = () => resolve(null);
    img.src = faviconUrl("https://no-such-site.invalid/");
  });

  function iconFor(tile) {
    const wrap = document.createElement("span");
    wrap.className = "icon";
    if (tile.kind === "site") {
      const letter = document.createElement("span");
      letter.className = "letter";
      letter.textContent = tile.label.charAt(0).toUpperCase();
      wrap.appendChild(letter);
      if (ext?.runtime?.getURL) {
        const img = document.createElement("img");
        img.alt = "";
        img.src = faviconUrl(tile.url);
        img.addEventListener("load", async () => {
          const blank = await blankIcon;
          if (blank === null || pixels(img) !== blank) wrap.replaceChildren(img);
        });
        img.addEventListener("error", () => img.remove());
      }
    } else {
      wrap.textContent = { search: "🔍", talk: "🗣️", calibrate: "🎯" }[tile.kind] || "";
    }
    return wrap;
  }

  function render(sites) {
    tiles = tileList(sites);
    tileEls.clear();
    const make = (tile, cls) => {
      const el = document.createElement("button");
      el.type = "button";
      el.className = `tile ${cls}`;
      el.dataset.id = tile.id;
      el.setAttribute("aria-label", tile.kind === "site" ? `Open ${tile.label}` : tile.label);
      const ring = document.createElement("span");
      ring.className = "ring";
      const label = document.createElement("span");
      label.className = "label";
      label.textContent = tile.kind === "search" ? "Search the web — look here, then say what to find" : tile.label; // text only, never HTML
      el.append(ring, iconFor(tile), label);
      el.addEventListener("click", () => fire(tile.id)); // keyboard / switch / carer's click
      tileEls.set(tile.id, { el, tile });
      return el;
    };
    $("search-slot").replaceChildren(make(tiles[0], "wide"));
    $("sites").replaceChildren(...tiles.filter((t) => t.kind === "site").map((t) => make(t, "site")));
    $("extras").replaceChildren(...tiles.filter((t) => t.kind === "talk" || t.kind === "calibrate").map((t) => make(t, "small")));
    window.__drishti?.refreshZones?.();
  }

  // Grace period: no tile reacts until TILE_DWELL.graceMs after the page appears
  // (opened, or switched back to). Then the tiles join the dwell zones.
  let readyAt = 0;
  let readyTimer = 0;
  function startGrace() {
    readyAt = performance.now() + TILE_DWELL.graceMs;
    clearTimeout(readyTimer);
    window.__drishti?.refreshZones?.(); // drop the tiles now…
    readyTimer = setTimeout(() => window.__drishti?.refreshZones?.(), TILE_DWELL.graceMs + 20); // …and add them back
  }
  startGrace();
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") startGrace(); });

  /** Zones for the dwell engine (same shape as the sidebar's, but slower: TILE_DWELL). */
  function getZones() {
    if (performance.now() < readyAt) return [];
    return tiles.filter((t) => tileEls.has(t.id)).map((t) => ({
      id: t.id,
      action: t.id,
      exact: true, // gaze counts only inside the tile (dwell.js), not its whole column
      dwellScale: TILE_DWELL.dwellScale,
      maxDwellMs: TILE_DWELL.maxDwellMs,
      startDelayMs: TILE_DWELL.startDelayMs,
      getRect: () => tileEls.get(t.id)?.el.getBoundingClientRect() || null,
    }));
  }

  /** Dwell progress → the tile's ring (0–1). */
  function renderDwell({ zoneId, progress }) {
    for (const [id, { el }] of tileEls) {
      const on = id === zoneId;
      el.classList.toggle("hovering", on);
      el.style.setProperty("--p", on ? String(progress) : "0");
    }
  }

  function hideHint() {
    $("hint").hidden = true;
    ext?.storage?.local.set({ [HINT_KEY]: true }).catch?.(() => {});
  }

  function fire(id) {
    const entry = tileEls.get(id);
    if (!entry) return;
    const { el, tile } = entry;
    el.classList.add("fired");
    setTimeout(() => el.classList.remove("fired"), 600);
    hideHint();
    const t = window.__drishti;
    switch (tile.kind) {
      case "site":
        location.href = tile.url;
        break;
      case "search": {
        const input = $("q");
        window.Drishti?.dictationInstance?.suppressAutoActivate?.(800);
        input.focus();
        const dictation = window.Drishti?.dictationInstance;
        if (dictation && t?.voice?.active) {
          dictation.activate(input);
          t.sidebar.toast("🔍 Say what to search for, then “send”", 4000);
        } else {
          t?.sidebar?.toast("🔍 Searching needs Voice: say “voice on” or look at Voice in the sidebar", 4000);
        }
        break;
      }
      case "talk":
        if (t?.sidebar && !t.sidebar.isAacOpen) t.sidebar.toggleAac();
        break;
      case "calibrate":
        t?.runCommand?.({ action: "calibrate" });
        break;
    }
  }

  // The search box: a real form, so voice "search for …" and dictation's "send"
  // submit it like any site's search box. Goes to Google.
  $("search-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const q = $("q").value.trim();
    if (q) location.href = `https://www.google.com/search?q=${encodeURIComponent(q)}`;
  });

  // Gaze / Voice status chips, from the saved settings.
  function showStatus(s) {
    const set = (id, on, onText, offText) => {
      const el = $(id);
      el.classList.toggle("on", !!on);
      el.textContent = on ? onText : offText;
    };
    set("chip-gaze", s.gazeEnabled, (s.trackingMode === "head" ? "👤 Head" : "👁️ Gaze") + " on", "👁️ Gaze off");
    set("chip-voice", s.voiceEnabled, "🎙️ Voice on", "🎙️ Voice off");
  }

  async function load() {
    const got = (await ext?.storage?.local.get([SITES_KEY, HINT_KEY, "drishti:settings"])) || {};
    render(normalizeSites(got[SITES_KEY]));
    $("hint").hidden = !!got[HINT_KEY];
    showStatus(got["drishti:settings"] || {});
  }
  ext?.storage?.onChanged?.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes[SITES_KEY]) render(normalizeSites(changes[SITES_KEY].newValue));
    if (changes["drishti:settings"]?.newValue) showStatus(changes["drishti:settings"].newValue);
  });
  load().catch(() => render(normalizeSites(null)));

  window.Drishti.startPage = { getZones, renderDwell, fire };
})();
