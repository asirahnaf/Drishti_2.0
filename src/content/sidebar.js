// Drishti 2.0 — Shadow-DOM sidebar (plan §4, §8)
//
// The control surface: Up/Down + 6 action buttons, each a large gaze zone.
// Lives in a Shadow DOM so the host page's CSS can't touch it and vice-versa.
// This module only DRAWS and exposes zone rects + a dwell-progress hook; it does
// not decide timing (that's dwell.js) or perform actions (that's Step 4+).

(() => {
  "use strict";
  const NS = (window.Drishti = window.Drishti || {});

  // 5 large essential targets: Up, Links, Quick Talk, More, Down. Each takes a fifth of the button area.
  // Ids must NOT start with "aac-" or "lnk-": those prefixes route a fire to a drawer tile.
  const BUTTONS = [
    { id: "up", label: "Up", glyph: "▲", hint: "Scroll up" },
    { id: "links", label: "Links", glyph: "🔗", hint: "Choose a link on the page by gaze" },
    { id: "talk", label: "Quick Talk", glyph: "🗣️", hint: "Open Quick Talk phrases" },
    { id: "more", label: "More", glyph: "☰", hint: "Back, tabs, pause, voice, full screen" },
    { id: "down", label: "Down", glyph: "▼", hint: "Scroll down" },
  ];

  const RING_R = 44;
  const RING_C = 2 * Math.PI * RING_R; // circumference for stroke-dashoffset math

  // All UI lives inside the shadow root, so these rules can't leak to the page
  // and the page's rules can't reach in (plan §8: isolate UI in a Shadow DOM).
  const STYLE = `
    :host { all: initial; }
    .wrap {
      position: fixed; top: 0; right: 0;
      width: 108px; height: 100vh;
      display: flex; flex-direction: column;
      gap: 6px; padding: 8px 8px;
      box-sizing: border-box;
      background: rgba(12, 14, 20, 0.82);
      backdrop-filter: blur(4px);
      z-index: 2147483647;
      font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
      user-select: none;
    }
    .btn {
      position: relative; flex: 1 1 0;
      display: flex; flex-direction: column;
      align-items: center; justify-content: center;
      gap: 2px;
      border: 2px solid rgba(255,255,255,0.18);
      border-radius: 12px;
      background: rgba(255,255,255,0.06);
      color: #f2f5f8; cursor: pointer;
      transition: background 120ms, border-color 120ms;
    }
    .btn:hover, .btn.hovering {
      background: rgba(64, 196, 255, 0.16);
      border-color: rgba(64, 196, 255, 0.9);
    }
    .btn.fired { background: rgba(64, 255, 148, 0.28); }
    .glyph { font-size: 26px; line-height: 1; }
    .label { font-size: 12px; font-weight: 600; letter-spacing: 0.2px; }
    .ring {
      position: absolute;
      top: 50%; left: 50%;
      transform: translate(-50%, -50%);
      width: 76%; height: auto;
      aspect-ratio: 1 / 1;
      max-height: 80%;
      pointer-events: none;
    }
    .ring-track { fill: none; stroke: rgba(255,255,255,0.10); stroke-width: 5; }
    .ring-fill {
      fill: none; stroke: #40c4ff; stroke-width: 5; stroke-linecap: round;
      transform: rotate(-90deg); transform-origin: 50% 50%;
      stroke-dasharray: ${RING_C.toFixed(3)}px;
      stroke-dashoffset: ${RING_C.toFixed(3)}px;
    }
    .toast {
      position: fixed; bottom: 18px; right: 124px;
      max-width: 320px; padding: 10px 14px;
      background: rgba(12,14,20,0.94); color: #f2f5f8;
      border: 1px solid rgba(64,196,255,0.5); border-radius: 10px;
      font-size: 13px; line-height: 1.35;
      box-shadow: 0 4px 16px rgba(0,0,0,0.5);
      opacity: 0; transform: translateY(6px); transition: opacity 140ms, transform 140ms;
      pointer-events: none;
    }
    .toast.show { opacity: 1; transform: translateY(0); }
    .header-row {
      display: flex; gap: 4px; flex: 0 0 auto; width: 100%;
    }
    .gaze-toggle, .voice-toggle {
      flex: 1 1 0; height: 34px;
      display: flex; align-items: center; justify-content: center; gap: 4px;
      border: 2px solid rgba(255,255,255,0.18); border-radius: 9px;
      background: rgba(255,255,255,0.06); color: #f2f5f8;
      font: 600 12px system-ui, sans-serif; cursor: pointer;
      transition: background 120ms, border-color 120ms;
      padding: 0 2px;
    }
    .gaze-toggle.on { border-color: #2ecc71; background: rgba(46,204,113,0.18); }
    .gaze-toggle .dot { width: 7px; height: 7px; border-radius: 50%; background: #888; }
    .gaze-toggle.on .dot { background: #2ecc71; }
    .gaze-toggle.head-mode.on { border-color: #a855f7; background: rgba(168, 85, 247, 0.20); }
    .gaze-toggle.head-mode.on .dot { background: #a855f7; }
    /* Camera on, still starting / calibrating: amber until the tracker is ready. */
    .gaze-toggle.starting { border-color: #f5a623; background: rgba(245,166,35,0.18); }
    .gaze-toggle.starting .dot { background: #f5a623; animation: pulse 1.2s infinite; }
    .mode-toggle {
      flex: 0 0 auto; height: 38px; width: 100%;
      display: flex; align-items: center; justify-content: center; gap: 4px;
      border: 2px solid rgba(255,255,255,0.18); border-radius: 9px;
      background: rgba(255,255,255,0.06); color: #dfe4ea;
      font: 600 12.5px system-ui, sans-serif; white-space: nowrap; padding: 0 2px;
      letter-spacing: -0.2px; cursor: pointer;
      transition: background 120ms, border-color 120ms, color 120ms;
    }
    .mode-toggle { gap: 3px; }
    .mode-icon { font-size: 11.5px; }
    .mode-toggle:hover {
      background: rgba(255,255,255,0.10); color: #fff; border-color: rgba(255,255,255,0.3);
    }
    .mode-toggle.head {
      border-color: rgba(168, 85, 247, 0.5);
      background: rgba(168, 85, 247, 0.16);
      color: #e9d5ff;
    }
    .voice-toggle.on { border-color: #38bdf8; background: rgba(56,189,248,0.20); }
    .voice-toggle .dot { width: 7px; height: 7px; border-radius: 50%; background: #888; }
    .voice-toggle.on .dot { background: #38bdf8; animation: pulse 1.2s infinite; }
    .voice-toggle.on.speaking {
      border-color: #2ecc71;
      background: rgba(46, 204, 113, 0.25);
      box-shadow: 0 0 10px rgba(46, 204, 113, 0.35);
    }
    .voice-toggle.on.speaking .dot {
      background: #2ecc71;
      animation: speaking-pulse 0.35s infinite alternate;
    }
    @keyframes pulse {
      0% { transform: scale(0.9); opacity: 0.7; }
      50% { transform: scale(1.2); opacity: 1; }
      100% { transform: scale(0.9); opacity: 0.7; }
    }
    @keyframes speaking-pulse {
      0% { transform: scale(1.0); opacity: 0.85; }
      100% { transform: scale(1.45); opacity: 1; }
    }
    /* Links drawer tiles: number + up to two lines of the link's text */
    .btn.link-tile { gap: 3px; padding: 4px 5px; }
    .btn.link-tile .glyph { font-size: 22px; font-weight: 800; }
    .btn.link-tile .label {
      font-size: 11.5px; line-height: 1.2; text-align: center; max-width: 100%;
      display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
      overflow-wrap: anywhere;
    }
    .group-wrap {
      flex: 1 1 0; display: flex; flex-direction: column; gap: 5px; width: 100%; min-height: 0;
    }
    .btn.alert {
      border-color: rgba(239, 68, 68, 0.7);
      background: rgba(239, 68, 68, 0.16);
      color: #fca5a5;
    }
    .btn.alert:hover, .btn.alert.hovering {
      border-color: #ef4444;
      background: rgba(239, 68, 68, 0.35);
    }
    .gaze-cursor {
      position: fixed;
      width: 18px; height: 18px;
      border-radius: 50%;
      background: rgba(64, 196, 255, 0.45);
      border: 2px solid #ffffff;
      box-shadow: 0 0 8px rgba(64, 196, 255, 0.8);
      pointer-events: none;
      z-index: 2147483647;
      display: none;
      transform: translate(-50%, -50%);
    }
    /* Uncertainty bubble (HUD part 2): radius = last MEASURED error of this setup
       (accuracy check / touch-up / recent clicks), never a live accuracy claim. */
    .gaze-bubble {
      position: fixed; border-radius: 50%; pointer-events: none; display: none;
      z-index: 2147483646; transform: translate(-50%, -50%);
      border: 1.5px dashed rgba(64, 196, 255, 0.55); background: rgba(64, 196, 255, 0.06);
      transition: width 300ms ease, height 300ms ease;
    }
    @media (prefers-reduced-motion: reduce) { .gaze-bubble { transition: none; } }
  `;
  class Sidebar {
    /** @param {HTMLElement} host  the #drishti-host node from content.js */
    constructor(host) {
      // Closed shadow root: page scripts get host.shadowRoot === null, so they cannot
      // read the gaze cursor position (i.e. where the user is looking).
      this.root = host.attachShadow ? host.attachShadow({ mode: "closed" }) : null;
      if (!this.root) throw new Error("[Drishti] host cannot host a shadow root");
      this.buttons = new Map(); // id -> { el, ringFill }
      this.isAacOpen = false;
      this.trackingMode = "gaze";
      this._isGazeOn = false;
      this._render();
    }

    _createButtonEl(b) {
      const el = document.createElement("div");
      el.className = "btn";
      el.dataset.id = b.id;
      el.setAttribute("role", "button");
      el.setAttribute("aria-label", `${b.label} — ${b.hint}`);
      el.title = b.hint;

      // Confirm ring (SVG), fills as dwell progresses.
      el.innerHTML = `
        <svg class="ring" viewBox="0 0 100 100" aria-hidden="true">
          <circle class="ring-track" cx="50" cy="50" r="${RING_R}"></circle>
          <circle class="ring-fill" cx="50" cy="50" r="${RING_R}"></circle>
        </svg>
        <span class="glyph" aria-hidden="true">${b.glyph}</span>
        <span class="label">${b.label}</span>
      `;
      return el;
    }

    _render() {
      const style = document.createElement("style");
      style.textContent = STYLE;

      const wrap = document.createElement("div");
      wrap.className = "wrap";

      // 1. Header row with Gaze and Voice side-by-side
      const headerRow = document.createElement("div");
      headerRow.className = "header-row";

      const gazeBtn = document.createElement("button");
      gazeBtn.className = "gaze-toggle";
      gazeBtn.type = "button";
      gazeBtn.setAttribute("aria-label", "Toggle eye-gaze control");
      gazeBtn.innerHTML = `<span class="dot"></span><span class="gaze-label">Gaze off</span>`;
      gazeBtn.addEventListener("click", () => this._onGazeToggle?.());
      this.gazeBtn = gazeBtn;
      headerRow.appendChild(gazeBtn);

      const voiceBtn = document.createElement("button");
      voiceBtn.className = "voice-toggle";
      voiceBtn.type = "button";
      voiceBtn.setAttribute("aria-label", "Toggle voice command control");
      voiceBtn.innerHTML = `<span class="dot"></span><span class="voice-label">Voice off</span>`;
      voiceBtn.addEventListener("click", () => this._onVoiceToggle?.());
      this.voiceBtn = voiceBtn;
      headerRow.appendChild(voiceBtn);
      wrap.appendChild(headerRow);

      // 1.5 Tracking Mode Segmented Pill (Eye Gaze vs Head Motion)
      const modeToggle = document.createElement("button");
      modeToggle.className = "mode-toggle";
      modeToggle.type = "button";
      modeToggle.setAttribute("aria-label", "Switch between Eye Gaze and Head Motion mode");
      modeToggle.innerHTML = `<span class="mode-icon">👁️</span><span class="mode-label">Eye Gaze</span>`;
      modeToggle.addEventListener("click", () => {
        const next = this.trackingMode === "head" ? "gaze" : "head";
        this.setTrackingMode(next);
        this._onModeToggle?.(next);
      });
      this.modeToggle = modeToggle;
      wrap.appendChild(modeToggle);

      // Quick Talk is opened from its big dwell button below (and Alt+A / voice).

      // 3. Navigation Buttons Group (Default)
      const navGroup = document.createElement("div");
      navGroup.className = "group-wrap nav-group";
      for (const b of BUTTONS) {
        const el = this._createButtonEl(b);
        navGroup.appendChild(el);
        this.buttons.set(b.id, { el, ringFill: el.querySelector(".ring-fill") });
      }
      wrap.appendChild(navGroup);
      this.navGroup = navGroup;

      // 4. AAC Phrase Tiles Group (Collapsible Drawer)
      const aacPhrases = window.Drishti?.AAC_PHRASES || [];
      const aacGroup = document.createElement("div");
      aacGroup.className = "group-wrap aac-group";
      aacGroup.style.display = "none";
      for (const p of aacPhrases) {
        const el = this._createButtonEl(p);
        if (p.alert) el.classList.add("alert");
        aacGroup.appendChild(el);
        this.buttons.set(p.id, { el, ringFill: el.querySelector(".ring-fill") });
      }
      wrap.appendChild(aacGroup);
      this.aacGroup = aacGroup;

      // 5. Links drawer (tiles change with the page: link-picker.js fills it)
      const linkGroup = document.createElement("div");
      linkGroup.className = "group-wrap link-group";
      linkGroup.style.display = "none";
      wrap.appendChild(linkGroup);
      this.linkGroup = linkGroup;
      this.linkTiles = null;

      this.root.append(style, wrap);

      // Toast for visible action feedback (copied link, reading aloud, etc.).
      this.toastEl = document.createElement("div");
      this.toastEl.className = "toast";
      this.root.append(this.toastEl);

      // Visual gaze feedback cursor
      this.gazeCursor = document.createElement("div");
      this.gazeCursor.className = "gaze-cursor";
      this.gazeBubble = document.createElement("div");
      this.gazeBubble.className = "gaze-bubble";
      this.bubbleR = null;
      this.root.append(this.gazeBubble, this.gazeCursor);
    }

    /** Zones for the dwell engine: id + a live getRect() (recomputed each hit-test). */
    getZones() {
      const activeList = this.linkTiles
        ? this.linkTiles
        : this.isAacOpen ? (window.Drishti?.AAC_PHRASES || []) : BUTTONS;

      const groupEl = this.linkTiles ? this.linkGroup : this.isAacOpen ? this.aacGroup : this.navGroup;

      return activeList.map((b) => ({
        id: b.id,
        action: b.id,
        // per-tile dwell options (dwell.js), e.g. the slower Resume tile
        exact: b.exact, pad: b.pad, startDelayMs: b.startDelayMs, dwellScale: b.dwellScale, maxDwellMs: b.maxDwellMs,
        getRect: () => {
          const btnObj = this.buttons.get(b.id);
          if (!btnObj?.el) return null;
          const r = btnObj.el.getBoundingClientRect();
          // Measured now, not when the zones were built: after the window grows
          // (maximize, F11, zoom out) a stale bottom edge hid the Down button from gaze.
          const groupRect = groupEl?.getBoundingClientRect();
          // Expand horizontal hitbox to cover the right 35% of the screen (Fitts' Law) for Gaze
          // Safe reading area remains on the left 65% of the viewport
          // Exactly the right 35% (README §6). It used to be min(button − 450 px, 65%), which
          // in a narrow window reached 60% across: over the start page's clock and the
          // study page's text column, so reading there could fill Up / Down.
          const triggerLeft = Math.min(r.left, window.innerWidth * 0.65);
          return {
            left: triggerLeft,
            right: r.right,
            top: r.top,
            bottom: r.bottom,
            // Raw physical button bounds for mouse
            rawRect: {
              left: r.left,
              right: r.right,
              top: r.top,
              bottom: r.bottom
            },
            // Container vertical boundaries
            containerTop: groupRect?.top ?? 75,
            containerBottom: groupRect?.bottom ?? window.innerHeight,
          };
        },
      }));
    }

    /** Reflect dwell state: highlight the hovered button and fill its ring. */
    renderDwell({ zoneId, progress }) {
      for (const [id, { el, ringFill }] of this.buttons) {
        const active = id === zoneId;
        el.classList.toggle("hovering", active);
        const offset = active ? RING_C * (1 - progress) : RING_C;
        ringFill.style.strokeDashoffset = `${offset.toFixed(3)}px`;
      }
    }

    /** Move and show/hide the visual gaze cursor dot. */
    updateGazeCursor(x, y, show) {
      if (!this.gazeCursor) return;
      if (show) {
        this.gazeCursor.style.display = "block";
        this.gazeCursor.style.left = `${x}px`;
        this.gazeCursor.style.top = `${y}px`;
      } else {
        this.gazeCursor.style.display = "none";
      }
      const b = this.gazeBubble;
      if (b) {
        const on = show && this.bubbleR != null;
        b.style.display = on ? "block" : "none";
        if (on) {
          b.style.left = `${x}px`;
          b.style.top = `${y}px`;
        }
      }
    }

    /** Radius (px) of the uncertainty bubble around the gaze cursor; null hides it. */
    setBubble(r) {
      this.bubbleR = Number.isFinite(r) ? r : null;
      if (!this.gazeBubble) return;
      if (this.bubbleR == null) {
        this.gazeBubble.style.display = "none";
        return;
      }
      const d = `${2 * this.bubbleR}px`;
      this.gazeBubble.style.width = d;
      this.gazeBubble.style.height = d;
    }

    /** Brief green flash on fire, so the user sees the action landed. */
    flashFire(zoneId) {
      const b = this.buttons.get(zoneId);
      if (!b) return;
      b.el.classList.add("fired");
      setTimeout(() => b.el.classList.remove("fired"), 260);
    }

    /** Register the gaze toggle handler (called from content.js). */
    onGazeToggle(fn) {
      this._onGazeToggle = fn;
    }

    /** Register tracking mode switch handler (called from content.js). */
    onModeToggle(fn) {
      this._onModeToggle = fn;
    }

    /** Reflect tracking mode in UI ("gaze" vs "head"). */
    setTrackingMode(mode) {
      this.trackingMode = mode === "head" ? "head" : "gaze";
      if (this.modeToggle) {
        this.modeToggle.classList.toggle("head", this.trackingMode === "head");
        const icon = this.modeToggle.querySelector(".mode-icon");
        const label = this.modeToggle.querySelector(".mode-label");
        if (icon) icon.textContent = this.trackingMode === "head" ? "👤" : "👁️";
        if (label) label.textContent = this.trackingMode === "head" ? "Head Motion" : "Eye Gaze";
      }
      this.setGazeState(this._isGazeOn);
    }

    /** Camera is starting / calibrating: show "on" in amber until setGazeState() settles it. */
    setGazeStarting() {
      if (!this.gazeBtn) return;
      this.gazeBtn.classList.remove("on");
      this.gazeBtn.classList.add("starting");
      this.gazeBtn.setAttribute("aria-label", "Eye-gaze control starting (calibrating)");
      const label = this.gazeBtn.querySelector(".gaze-label");
      if (label) label.textContent = `${this.trackingMode === "head" ? "Head" : "Gaze"} on`;
    }

    /** Reflect gaze on/off in the toggle button. */
    setGazeState(on) {
      this._isGazeOn = !!on;
      if (!this.gazeBtn) return;
      this.gazeBtn.classList.remove("starting");
      this.gazeBtn.setAttribute("aria-label", "Toggle eye-gaze control");
      this.gazeBtn.classList.toggle("on", !!on);
      this.gazeBtn.classList.toggle("head-mode", this.trackingMode === "head");
      const label = this.gazeBtn.querySelector(".gaze-label");
      if (label) {
        const modeLabel = this.trackingMode === "head" ? "Head" : "Gaze";
        label.textContent = on ? `${modeLabel} on` : `${modeLabel} off`;
      }
    }

    /** Register the voice toggle handler (called from content.js). */
    onVoiceToggle(fn) {
      this._onVoiceToggle = fn;
    }

    /** Reflect voice on/off in the toggle button. */
    setVoiceState(on) {
      if (!this.voiceBtn) return;
      this.voiceBtn.classList.toggle("on", !!on);
      if (!on) {
        this.voiceBtn.classList.remove("speaking");
        this.voiceBtn.removeAttribute("title");
      }
      const label = this.voiceBtn.querySelector(".voice-label");
      if (label) label.textContent = on ? "Voice on" : "Voice off";
    }

    /** Reflect neural VAD / decibel state in voice button for live speech feedback. */
    setAudioState(state) {
      if (!this.voiceBtn || !this.voiceBtn.classList.contains("on")) return;
      const isSpeaking = !!state?.isSpeech;
      this.voiceBtn.classList.toggle("speaking", isSpeaking);
      if (isSpeaking) {
        this.voiceBtn.setAttribute(
          "title",
          `Voice Active: Speech detected (VAD: ${Math.round((state.vadProb || 0) * 100)}%, ${state.dB || 0} dB)`
        );
      } else {
        this.voiceBtn.setAttribute(
          "title",
          `Voice Active: Noise filtered (Gate: ${state?.gateOpen ? "Open" : "Closed"}, ${state?.dB || 0} dB)`
        );
      }
    }

    /** Register the AAC phrase toggle handler (called from content.js). */
    onAacToggle(fn) {
      this._onAacToggle = fn;
    }

    /** Open or close AAC phrase drawer. */
    setAacOpen(open) {
      // Paused (More → Pause): only Resume works; Quick Talk mustn't take over the drawer.
      if (open && window.Drishti?.paused) {
        this.toast("⏸ Tara is paused — look at Resume first", 3000);
        return;
      }
      this.isAacOpen = !!open;
      if (this.isAacOpen && this.linkTiles) this._onLinksClosedByAac?.(); // one drawer at a time
      this._showGroup();
      this._onAacToggle?.(this.isAacOpen);
    }

    /** Which button group is visible: links drawer, Quick Talk drawer, or the main buttons. */
    _showGroup() {
      const which = this.linkTiles ? "links" : this.isAacOpen ? "aac" : "nav";
      if (this.navGroup) this.navGroup.style.display = which === "nav" ? "flex" : "none";
      if (this.aacGroup) this.aacGroup.style.display = which === "aac" ? "flex" : "none";
      if (this.linkGroup) this.linkGroup.style.display = which === "links" ? "flex" : "none";
    }

    /** Fill the links drawer with these tiles ({id, glyph, label, hint}); null closes it. */
    setLinkTiles(tiles) {
      for (const t of this.linkTiles || []) this.buttons.delete(t.id); // the previous drawer's tiles
      this.linkGroup.replaceChildren();
      this.linkTiles = tiles && tiles.length ? tiles : null;
      for (const t of this.linkTiles || []) {
        // Link text comes from the web page: build the tile empty, then set it as TEXT
        // (never through innerHTML), so a page can't inject markup into Tara's sidebar.
        const el = this._createButtonEl({ id: t.id, label: "", glyph: "", hint: "" });
        el.classList.add("link-tile");
        el.querySelector(".label").textContent = t.label;
        el.querySelector(".glyph").textContent = t.glyph;
        el.setAttribute("aria-label", `${t.glyph}: ${t.label}`);
        el.title = t.hint || t.label;
        this.linkGroup.appendChild(el);
        this.buttons.set(t.id, { el, ringFill: el.querySelector(".ring-fill") });
      }
      this._showGroup();
    }

    /** Same as clicking the Voice toggle (the More drawer's Voice tile). */
    toggleVoice() { this._onVoiceToggle?.(); }

    /** Same as clicking the Eye Gaze / Head Motion pill (the More drawer's mode tile). */
    toggleMode() {
      const next = this.trackingMode === "head" ? "gaze" : "head";
      this.setTrackingMode(next);
      this._onModeToggle?.(next);
    }

    /** Called when opening Quick Talk closes the links drawer (content.js closes the picker). */
    onLinksClosedByAac(fn) {
      this._onLinksClosedByAac = fn;
    }

    /** Toggle AAC phrase drawer. */
    toggleAac() {
      this.setAacOpen(!this.isAacOpen);
      return this.isAacOpen;
    }

    /** Show a short message near the sidebar; auto-hides. */
    toast(msg, ms = 2200) {
      const el = this.toastEl;
      el.textContent = msg;
      el.classList.add("show");
      clearTimeout(this._toastT);
      this._toastT = setTimeout(() => el.classList.remove("show"), ms);
    }
  }

  NS.Sidebar = Sidebar;
  NS.SIDEBAR_BUTTONS = BUTTONS;
})();
