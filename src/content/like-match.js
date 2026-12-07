// Drishti 2.0 — which button is a "like" button? (src/content/like-match.js)
//
// Pure helper for the voice "like" command on sites without a known adapter.
// A plain substring match on "like" also hits "Dislike" and "Unlike" (and
// "Likely"), so the voice command could press the opposite of what was asked.
// Unit-tested in tests/like-match.test.js.

(() => {
  "use strict";

  const root = typeof window !== "undefined" ? window : globalThis;
  const NS = (root.Drishti = root.Drishti || {});

  /**
   * @param {string} label an element's aria-label
   * @returns {boolean} true if pressing it means "like" / "favourite" this item
   */
  function isLikeLabel(label) {
    const l = String(label || "").toLowerCase();
    if (/\b(?:un|dis)(?:like|favou?rite)/.test(l) || /\bremove\b/.test(l)) return false;
    return /\blike[ds]?\b/.test(l) || /\bfavou?rite[ds]?\b/.test(l);
  }

  NS.isLikeLabel = isLikeLabel;
  if (typeof module !== "undefined" && module.exports) module.exports = { isLikeLabel };
})();
