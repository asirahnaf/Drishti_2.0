// Tara — Links by gaze (src/content/link-picker.js)
//
// Webcam gaze is accurate to ~100–200 px; links are ~15–20 px tall, so they can't be
// dwelled on directly. The big "Links" sidebar button opens a drawer instead:
//
//   1. AREAS  — the screen is split into 4 horizontal bands (A–D), shaded on the page;
//               the sidebar shows one big tile per band that has links. Dwell the band
//               your link is in. (≤ 5 links on screen → this step is skipped.)
//   2. LINKS  — up to 5 tiles, numbered 1–5, matching numbered badges on the page.
//               "More" shows the next 5 of that band; "Areas" goes back.
//   Dwelling a tile clicks its link. While a tile is being dwelled, its band or link is
//   highlighted on the page, so the user sees what will fire.
//
// Links from the main content come first; menus, headers, footers and side panels last
// (the link you want is usually in the content, so it is usually in the first group).
//
// The pure helpers at the top are unit-tested (tests/link-picker.test.js).

(() => {
  "use strict";
  const root = typeof window !== "undefined" ? window : globalThis;
  const NS = (root.Drishti = root.Drishti || {});

  const BANDS = 4;
  const PER_PAGE = 5;
  const BAND_NAMES = ["Top", "Upper", "Lower", "Bottom"];
  const LETTERS = "ABCD";
  const OVERLAY_ID = "drishti-links-overlay";

  // --- Pure helpers ------------------------------------------------------------------

  /** Collapse whitespace and shorten to max characters (with an ellipsis). */
  function cleanLabel(s, max = 48) {
    const t = String(s || "").replace(/\s+/g, " ").trim();
    return t.length > max ? t.slice(0, max - 1).trimEnd() + "…" : t;
  }

  /** What to call a link: its text, else its label / title / image text / field hint / address. */
  function linkLabel({ text, ariaLabel, title, alt, placeholder, href } = {}) {
    for (const c of [text, ariaLabel, title, alt, placeholder]) {
      const l = cleanLabel(c);
      if (l) return l;
    }
    if (href) {
      try {
        const u = new URL(href);
        const path = decodeURIComponent(u.pathname).replace(/\/$/, "").split("/").pop();
        return cleanLabel(path ? path.replace(/[-_]+/g, " ") : u.hostname);
      } catch (_) { /* not a URL */ }
    }
    return "(no name)";
  }

  /** Reading order: top to bottom in ~25 px rows, then left to right. */
  function readingOrder(a, b) {
    if (Math.abs(a.rect.top - b.rect.top) > 25) return a.rect.top - b.rect.top;
    return a.rect.left - b.rect.left;
  }

  /** Main-content links first (reading order), then menus / headers / footers. */
  function orderLinks(links) {
    const main = links.filter((l) => !l.inChrome).sort(readingOrder);
    const chrome = links.filter((l) => l.inChrome).sort(readingOrder);
    return [...main, ...chrome];
  }

  /** Drop links that go to the same address as an earlier one (keeps the first). The
   *  #part counts: a contents list links to different sections of the same page. */
  function dedupe(links) {
    const seen = new Set();
    return links.filter((l) => {
      if (!l.href) return true;
      const key = l.href;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  /** Split the viewport into BANDS horizontal bands by each link's centre; only bands with links. */
  function makeBands(links, viewportH, n = BANDS) {
    const h = viewportH / n;
    const bands = Array.from({ length: n }, (_, i) => ({ index: i, top: i * h, bottom: (i + 1) * h, links: [] }));
    for (const l of links) {
      const cy = (l.rect.top + l.rect.bottom) / 2;
      bands[Math.max(0, Math.min(n - 1, Math.floor(cy / h)))].links.push(l);
    }
    for (const b of bands) b.links = orderLinks(b.links);
    return bands.filter((b) => b.links.length);
  }

  /** A fresh picker state for these links. ≤ PER_PAGE links → straight to the link tiles. */
  function initialState(links, viewportH) {
    const all = orderLinks(dedupe(links));
    if (all.length <= PER_PAGE) return { stage: "links", bands: null, band: null, list: all, page: 0 };
    return { stage: "areas", bands: makeBands(all, viewportH), band: null, list: [], page: 0 };
  }

  /** The sidebar tiles for a state. Ids start with "lnk-" (content.js routes them here). */
  function tilesFor(state) {
    if (state.stage === "areas") {
      return [
        ...state.bands.map((b) => ({
          id: `lnk-band-${b.index}`, glyph: LETTERS[b.index],
          label: `${BAND_NAMES[b.index]} · ${b.links.length}`, hint: `Links in the ${BAND_NAMES[b.index].toLowerCase()} part of the screen`,
        })),
        { id: "lnk-next", glyph: "▼", label: "Next screen", hint: "Scroll down for more links" },
        { id: "lnk-close", glyph: "✕", label: "Close", hint: "Close the links menu" },
      ];
    }
    const start = state.page * PER_PAGE;
    const tiles = state.list.slice(start, start + PER_PAGE).map((l, i) => ({
      id: `lnk-${start + i}`, glyph: String(i + 1), label: l.label, hint: `Open: ${l.label}`,
    }));
    if (state.list.length > PER_PAGE) tiles.push({ id: "lnk-more", glyph: "▸", label: "More", hint: "Show the next links" });
    if (state.bands) tiles.push({ id: "lnk-back", glyph: "◂", label: "Areas", hint: "Back to the screen areas" });
    else {
      tiles.push({ id: "lnk-next", glyph: "▼", label: "Next screen", hint: "Scroll down for more links" });
      tiles.push({ id: "lnk-close", glyph: "✕", label: "Close", hint: "Close the links menu" });
    }
    return tiles;
  }

  /** The links whose badges show on the page in this state (with their 1–5 numbers). */
  function shownLinks(state) {
    if (state.stage !== "links") return [];
    const start = state.page * PER_PAGE;
    return state.list.slice(start, start + PER_PAGE).map((l, i) => ({ link: l, number: i + 1, id: `lnk-${start + i}` }));
  }

  /**
   * A tile fired. Returns the next state and what to do:
   * { type: "click", link } · { type: "scroll" } · { type: "close" } · null (just redraw).
   */
  function fire(state, id) {
    if (id === "lnk-close") return { state, action: { type: "close" } };
    if (id === "lnk-next") return { state, action: { type: "scroll" } };
    if (id === "lnk-back" && state.bands) return { state: { ...state, stage: "areas", band: null, list: [], page: 0 }, action: null };
    if (id === "lnk-more") {
      const pages = Math.ceil(state.list.length / PER_PAGE);
      return { state: { ...state, page: (state.page + 1) % Math.max(1, pages) }, action: null };
    }
    const band = /^lnk-band-(\d+)$/.exec(id);
    if (band && state.bands) {
      const b = state.bands.find((x) => x.index === Number(band[1]));
      if (b) return { state: { ...state, stage: "links", band: b.index, list: b.links, page: 0 }, action: null };
    }
    const link = /^lnk-(\d+)$/.exec(id);
    if (link && state.stage === "links") {
      const l = state.list[Number(link[1])];
      if (l) return { state, action: { type: "click", link: l } };
    }
    return { state, action: null };
  }

  // --- DOM: find the links on screen ---------------------------------------------------

  const SELECTOR = [
    "a[href]", "button", "input:not([type='hidden'])", "textarea", "select", "summary",
    "[role='button']", "[role='link']", "[role='menuitem']", "[role='tab']",
  ].join(", ");
  const CHROME = "nav, header, footer, aside, [role='navigation'], [role='banner'], [role='contentinfo'], [role='complementary'], [role='menubar']";

  /** Visible clickable elements in the viewport, as picker links. */
  function scanLinks(doc = document, win = window) {
    const out = [];
    for (const el of doc.querySelectorAll(SELECTOR)) {
      if (el.closest("#drishti-host, #drishti-hints-container, drishti-links")) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 8 || rect.height < 8) continue;
      if (rect.bottom < 4 || rect.top > win.innerHeight - 4 || rect.right < 4 || rect.left > win.innerWidth - 112) continue; // 112: under the sidebar
      const st = win.getComputedStyle(el);
      if (st.display === "none" || st.visibility === "hidden" || Number(st.opacity) === 0) continue;
      if (el.disabled) continue;
      const img = el.querySelector?.("img[alt]");
      out.push({
        el, rect,
        href: el.tagName === "A" ? el.href : "",
        inChrome: !!el.closest(CHROME),
        label: linkLabel({
          text: el.tagName === "INPUT" || el.tagName === "SELECT" ? "" : el.innerText,
          ariaLabel: el.getAttribute("aria-label"), title: el.getAttribute("title"),
          alt: img?.getAttribute("alt"), placeholder: el.getAttribute("placeholder"),
          href: el.tagName === "A" ? el.href : "",
        }),
      });
    }
    return out;
  }

  // --- The controller ------------------------------------------------------------------

  class LinkPicker {
    /** @param {{ sidebar: object, toast: (msg:string, ms?:number)=>void, onTiles: ()=>void }} opts */
    constructor({ sidebar, toast, onTiles }) {
      this.sidebar = sidebar;
      this.toast = toast || (() => {});
      this.onTiles = onTiles || (() => {});
      this.state = null;
      this.hoverId = null;
      this._onScroll = (e) => {
        // Only the page itself scrolling moves the links on screen. Carousels, chat
        // panels and lazy-loading lists scroll on their own and used to throw the user
        // back to the areas again and again.
        const t = e?.target;
        if (t && t !== document && t !== document.documentElement && t !== document.body) return;
        clearTimeout(this._scrollT);
        this._scrollT = setTimeout(() => this.isOpen && this._rescan(), 350);
      };
    }

    get isOpen() { return !!this.state; }

    open() {
      // Paused (More → Pause): only Resume works; link tiles mustn't replace it.
      if (window.Drishti?.paused) {
        this.toast("⏸ Tara is paused — look at Resume first", 3000);
        return;
      }
      if (this.sidebar.isAacOpen) this.sidebar.setAacOpen(false);
      window.addEventListener("scroll", this._onScroll, { passive: true, capture: true });
      this._rescan();
      if (this.isOpen) {
        const n = this.state.stage === "areas" ? this.state.bands.reduce((a, b) => a + b.links.length, 0) : this.state.list.length;
        const msg = !n ? "🔗 No links here — try “Next screen”"
          : this.state.stage === "areas" ? `🔗 ${n} links on screen. Look at the area (A–D) your link is in`
          : `🔗 Look at the number of the link you want`;
        this.toast(msg, 3500);
      }
    }

    close() {
      if (!this.state) return;
      this.state = null;
      window.removeEventListener("scroll", this._onScroll, { capture: true });
      clearTimeout(this._scrollT);
      this._root?.host.remove();
      this._root = null;
      this.sidebar.setLinkTiles(null);
      this.onTiles();
    }

    toggle() { this.isOpen ? this.close() : this.open(); }

    /** A "lnk-" tile fired. */
    fire(id) {
      if (!this.state) return;
      const { state, action } = fire(this.state, id);
      this.state = state;
      if (action?.type === "close") return this.close();
      if (action?.type === "scroll") {
        if (window.Drishti?.scroll) window.Drishti.scroll.scrollPage(1, { x: window.innerWidth / 2, y: window.innerHeight / 2 });
        else window.scrollBy({ top: 0.8 * window.innerHeight, behavior: "smooth" });
        return; // the scroll listener rescans when it settles
      }
      if (action?.type === "click") {
        const { el, label } = action.link;
        this.close();
        this.toast(`🔗 Opening: ${label}`, 2500);
        try {
          if (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable) el.focus();
          el.click();
        } catch (err) {
          console.warn("[Drishti] link click failed:", err);
        }
        return;
      }
      this._draw();
    }

    /** The dwell pointer is on this zone (or none): highlight its band / link on the page. */
    hover(zoneId) {
      if (!this.state || zoneId === this.hoverId) return;
      this.hoverId = zoneId;
      const o = this._overlay();
      if (!o) return;
      for (const el of o.querySelectorAll(".band, .lnk")) el.classList.toggle("hot", el.dataset.id === zoneId);
    }

    _rescan() {
      this.state = initialState(scanLinks(), window.innerHeight);
      // The new tiles reuse ids (lnk-0, lnk-1…) for DIFFERENT links: a ring that was
      // filling on "2" must not finish on whatever is number 2 now.
      NS.dwellInstance?.cancel?.();
      this._draw();
    }

    _draw() {
      this.sidebar.setLinkTiles(tilesFor(this.state));
      this.onTiles();
      this._drawOverlay();
    }

    /**
     * The page overlay (area bands / numbered badges) lives in its own element with a
     * CLOSED shadow root, like the sidebar: page CSS can't hide or restyle it (Wikipedia's
     * did), and page scripts can't read which link the user is about to open.
     */
    _overlay(create = false) {
      if (this._root?.host.isConnected) return this._root;
      if (!create) return null;
      const host = document.createElement("drishti-links");
      host.id = OVERLAY_ID;
      const css = { all: "initial", position: "fixed", inset: "0", display: "block", "pointer-events": "none", "z-index": "2147483644" };
      for (const [k, v] of Object.entries(css)) host.style.setProperty(k, v, "important");
      const root = host.attachShadow({ mode: "closed" });
      const style = document.createElement("style");
      style.textContent = `
        :host { all: initial; }
        * { font-family: system-ui, sans-serif; box-sizing: border-box; }
        .band { position:fixed; left:0; right:112px; border-top:2px dashed rgba(64,196,255,.6); background:rgba(64,196,255,.07); }
        .band.alt { background:rgba(64,196,255,.13); }
        .band b { position:absolute; left:8px; top:6px; font:800 28px system-ui; color:#fff; background:#0b6fa4; border-radius:8px; padding:2px 12px; }
        .band.hot { background:rgba(46,204,113,.28); border-top-color:#2ecc71; }
        .lnk { position:fixed; outline:3px solid #ffd400; outline-offset:2px; border-radius:4px; }
        .lnk b { position:absolute; left:-6px; top:-30px; font:800 20px system-ui; color:#111; background:#ffd400; border:2px solid #111; border-radius:8px; padding:0 9px; }
        .lnk.below b { top:auto; bottom:-30px; }
        .lnk.hot { outline:5px solid #2ecc71; background:rgba(46,204,113,.22); }
        .lnk.hot b { background:#2ecc71; color:#fff; transform:scale(1.25); }
      `;
      root.appendChild(style);
      document.documentElement.appendChild(host);
      this._root = root;
      return root;
    }

    _drawOverlay() {
      const o = this._overlay(true);
      for (const el of [...o.querySelectorAll(".band, .lnk")]) el.remove();
      const s = this.state;
      if (s.stage === "areas") {
        for (const b of s.bands) {
          const d = document.createElement("div");
          d.className = b.index % 2 ? "band alt" : "band";
          d.dataset.id = `lnk-band-${b.index}`;
          d.style.top = `${b.top}px`;
          d.style.height = `${b.bottom - b.top}px`;
          d.innerHTML = `<b>${LETTERS[b.index]}</b>`;
          o.appendChild(d);
        }
      } else {
        for (const { link, number, id } of shownLinks(s)) {
          const r = link.el.getBoundingClientRect();
          const d = document.createElement("div");
          d.className = r.top < 34 ? "lnk below" : "lnk"; // no room above: badge goes under the link
          d.dataset.id = id;
          d.style.cssText = `left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px`;
          d.innerHTML = `<b>${number}</b>`;
          o.appendChild(d);
        }
      }
      this.hoverId = null;
    }
  }

  NS.LinkPicker = LinkPicker;
  const api = { BANDS, PER_PAGE, cleanLabel, linkLabel, readingOrder, orderLinks, dedupe, makeBands, initialState, tilesFor, shownLinks, fire, LinkPicker };
  NS.linkPicker = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})();
