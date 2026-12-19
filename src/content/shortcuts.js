// Tara — keyboard shortcuts (src/content/shortcuts.js)
//
// ONE list of every Alt shortcut, used by content.js (a single keydown listener)
// and by tests/shortcuts.test.js, which also checks that the README's shortcut
// table lists exactly these keys — so code and docs cannot drift apart again.
//
// Matching rules:
//   • the PHYSICAL key (e.code "KeyV"), so Alt+V works on any keyboard layout —
//     a Bengali layout or macOS Option turns e.key into another character;
//   • Alt alone: no Ctrl (AltGr = Ctrl+Alt types letters on many European
//     layouts), no Shift, no Meta;
//   • key-repeat is ignored, so holding Alt+V doesn't toggle voice on/off/on.

(() => {
  "use strict";

  const root = typeof window !== "undefined" ? window : globalThis;
  const NS = (root.Drishti = root.Drishti || {});

  const SHORTCUTS = [
    { key: "C", desc: "Instant 1-second pointer / head posture re-center (Opentrack zero)" },
    { key: "M", desc: "Toggle Tracking Mode between Eye Gaze and Head Motion" },
    { key: "V", desc: "Toggle Voice Engine (speech commands & navigation)" },
    { key: "L", desc: "Toggle Vimium-style Numbered Link Hints overlay" },
    { key: "A", desc: "Toggle AAC Quick Talk Speech Drawer" },
    { key: "D", desc: "Toggle Voice Dictation on currently focused text field" },
    { key: "H", desc: "Open / close the full tracking-quality card" },
    { key: "S", desc: "Share the page link (share window, else copy)" },
  ];
  const KEYS = new Set(SHORTCUTS.map((s) => s.key));

  /**
   * @param {{altKey?:boolean, ctrlKey?:boolean, shiftKey?:boolean, metaKey?:boolean, repeat?:boolean, code?:string, key?:string}} e
   * @returns {string|null} the shortcut letter ("V"), or null if this key press isn't one
   */
  function matchShortcut(e) {
    if (!e || !e.altKey || e.ctrlKey || e.shiftKey || e.metaKey || e.repeat) return null;
    const fromCode = /^Key([A-Z])$/.exec(e.code || "");
    const letter = fromCode ? fromCode[1] : (/^[a-z]$/i.test(e.key || "") ? e.key.toUpperCase() : null);
    return letter && KEYS.has(letter) ? letter : null;
  }

  NS.SHORTCUTS = SHORTCUTS;
  NS.matchShortcut = matchShortcut;
  if (typeof module !== "undefined" && module.exports) module.exports = { SHORTCUTS, matchShortcut };
})();
