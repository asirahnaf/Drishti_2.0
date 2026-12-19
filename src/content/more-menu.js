// Tara — the sidebar's "More" drawer: things a gaze-only user had no way to do.
//
// Back, Next tab, Close tab, Send to caregiver, Pause, Voice on/off, Eye/Head mode, and Exit full screen
// (only while a video or page is full screen). Tiles use the "mnu-" id prefix and the
// same sidebar drawer slot as Links, so only one drawer is open at a time.
//
// Pause: every big tile stops reacting except one big "Resume" tile, so you can rest
// your eyes on the screen (a video, a long read) without opening things by accident.
//
// menuTiles() is pure (unit-tested in tests/more-menu.test.js).

(() => {
  "use strict";

  /** The drawer's tiles for a state { paused, voiceOn, mode, fullscreen }. */
  function menuTiles({ paused = false, voiceOn = false, mode = "gaze", fullscreen = false } = {}) {
    // Resume sits right where the eyes were when Pause fired, so it is deliberately hard
    // to trigger by accident: only its own button counts (not the sidebar's wide band),
    // the ring starts after 0.5 s of rest, and it takes twice the dwell time.
    if (paused) return [{ id: "mnu-resume", glyph: "▶", label: "Resume", hint: "Look here to use Tara again",
      exact: true, pad: 0, startDelayMs: 500, dwellScale: 2, maxDwellMs: 3000 }];
    const tiles = [];
    if (fullscreen) tiles.push({ id: "mnu-exit-fs", glyph: "⤢", label: "Exit full screen" });
    tiles.push(
      { id: "mnu-back", glyph: "←", label: "Back", hint: "Go back to the previous page" },
      { id: "mnu-next-tab", glyph: "⇥", label: "Next tab" },
      { id: "mnu-close-tab", glyph: "✕", label: "Close tab", hint: "Close this tab" },
      { id: "mnu-caregiver", glyph: "📤", label: "Caregiver", hint: "Send this page to your caregiver on WhatsApp" },
      { id: "mnu-pause", glyph: "⏸", label: "Pause", hint: "Rest your eyes: only Resume works until you look at it" },
      { id: "mnu-voice", glyph: "🎙", label: voiceOn ? "Voice off" : "Voice on" },
      { id: "mnu-mode", glyph: mode === "head" ? "👁" : "👤", label: mode === "head" ? "Eye mode" : "Head mode" },
      { id: "mnu-close", glyph: "◂", label: "Close", hint: "Back to the big buttons" },
    );
    return tiles;
  }

  const api = { menuTiles };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof window === "undefined") return;
  const NS = (window.Drishti = window.Drishti || {});

  class MoreMenu {
    /**
     * @param {object} o
     * @param {object} o.sidebar   the Sidebar (drawer slot, toast, voice / mode state)
     * @param {Function} o.onTiles called after the tiles change (refresh dwell zones)
     * @param {object} o.act       { back, tab(op), caregiver, toggleVoice, toggleMode, exitFullscreen }
     */
    constructor({ sidebar, onTiles, act }) {
      this.sidebar = sidebar;
      this.onTiles = onTiles || (() => {});
      this.act = act;
      this.isOpen = false;
      this.paused = false;
    }

    _state() {
      return {
        paused: this.paused,
        voiceOn: !!window.__drishti?.voice?.active,
        mode: this.sidebar.trackingMode === "head" ? "head" : "gaze",
        fullscreen: !!document.fullscreenElement,
      };
    }

    _show() {
      this.sidebar.setLinkTiles(menuTiles(this._state()));
      this.onTiles();
    }

    open() {
      if (this.sidebar.isAacOpen) this.sidebar.setAacOpen(false);
      this.isOpen = true;
      this._show();
    }

    close() {
      if (!this.isOpen || this.paused) return;
      this.isOpen = false;
      this.sidebar.setLinkTiles(null);
      this.onTiles();
    }

    /** Re-draw the tiles if open (voice / mode / full screen changed). */
    refresh() { if (this.isOpen) this._show(); }

    pause() {
      this.paused = true;
      this.isOpen = true;
      NS.paused = true; // content.js: the start page tiles stop reacting too
      this._show();
      this.sidebar.toast("⏸ Paused. Look at Resume to use Tara again", 4000);
    }

    resume() {
      this.paused = false;
      NS.paused = false;
      this.isOpen = false;
      this.sidebar.setLinkTiles(null);
      this.onTiles();
      this.sidebar.toast("▶ Tara is back", 2000);
    }

    /** A "mnu-" tile fired. */
    fire(id) {
      const a = this.act;
      switch (id) {
        case "mnu-resume": return this.resume();
        case "mnu-pause": return this.pause();
        case "mnu-close": return this.close();
        case "mnu-back": this.close(); return a.back();
        case "mnu-next-tab": this.close(); return a.tab("next");
        case "mnu-close-tab": this.close(); return a.tab("close");
        case "mnu-caregiver": this.close(); return a.caregiver();
        case "mnu-exit-fs": this.close(); return a.exitFullscreen();
        case "mnu-voice": a.toggleVoice(); return setTimeout(() => this.refresh(), 600);
        case "mnu-mode": a.toggleMode(); return this.refresh();
      }
    }
  }

  NS.MoreMenu = MoreMenu;
})();
