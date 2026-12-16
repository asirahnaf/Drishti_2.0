// Tara — scroll the part of the page you were looking at.
//
// Up / Down used to scroll only the whole window. In WhatsApp Web, Gmail, Facebook
// chats and most web apps the window doesn't scroll at all: a PANEL inside the page
// does. So Up / Down (and voice "scroll down") now scroll, in this order:
//   1. the scrollable panel under the last point you looked at on the page
//      (before your eyes went to the sidebar),
//   2. else the window, if it can still move that way,
//   3. else the biggest visible panel that can move that way.
//
// Step size: one press moves 80% of the box. Reversing (Down, then Up) HALVES the
// step, and it stays that small until a 5 s pause, so a target that one full step
// jumps over can always be brought into view: with fixed steps a box could swap
// between "just above the screen" and "just below" forever (study dry run, 16 Dec).
//
// The choosing logic is pure (unit-tested in tests/scroll.test.js).

(() => {
  "use strict";

  const SCROLLY = /^(auto|scroll|overlay)$/;

  /**
   * Can this box scroll further in direction dir (+1 down, -1 up)?
   * m: { scrollTop, scrollHeight, clientHeight }, overflowY: its computed overflow-y.
   */
  function canScroll(m, overflowY, dir) {
    if (!m || !SCROLLY.test(overflowY || "")) return false;
    if (m.scrollHeight - m.clientHeight < 8 || m.clientHeight < 40) return false;
    return dir > 0 ? m.scrollTop + m.clientHeight < m.scrollHeight - 2 : m.scrollTop > 1;
  }

  /** Walk up from el; the first ancestor that can scroll that way, or null. */
  function findScroller(el, dir, styleOf) {
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
      if (n === n.ownerDocument?.documentElement || n === n.ownerDocument?.body) return null; // the window's job
      if (canScroll(n, styleOf(n).overflowY, dir)) return n;
    }
    return null;
  }

  /** Of several candidate panels {el, area, able}, the biggest that can move; else null. */
  function biggest(cands) {
    let best = null;
    for (const c of cands) if (c.able && c.area > 0 && (!best || c.area > best.area)) best = c;
    return best ? best.el : null;
  }

  const STEP = { full: 0.8, min: 0.1, resetMs: 5000 };

  /**
   * The fraction of the box the next press moves. prev: the last press
   * { dir, frac, at, target } or null. Reversing halves it (not below STEP.min);
   * the same direction keeps it; a pause or another scroller starts at STEP.full.
   */
  function nextStep(prev, dir, now, target) {
    let frac = STEP.full;
    if (prev && prev.target === target && now - prev.at <= STEP.resetMs) {
      frac = dir !== prev.dir ? Math.max(STEP.min, prev.frac / 2) : prev.frac;
    }
    return { dir, frac, at: now, target };
  }

  const api = { canScroll, findScroller, biggest, nextStep, STEP };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof window === "undefined") return;

  const NS = (window.Drishti = window.Drishti || {});
  const styleOf = (el) => getComputedStyle(el);
  const OURS = "#drishti-host, drishti-links, #drishti-hints-container";

  function windowCanScroll(dir) {
    const se = document.scrollingElement || document.documentElement;
    const max = se.scrollHeight - window.innerHeight;
    return dir > 0 ? window.scrollY < max - 2 : window.scrollY > 1;
  }

  function visibleArea(el) {
    const r = el.getBoundingClientRect();
    const w = Math.min(r.right, window.innerWidth) - Math.max(r.left, 0);
    const h = Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0);
    return w > 0 && h > 0 ? w * h : 0;
  }

  /** The element (or window) that Up / Down should move. point: {x, y} or null. */
  function scrollTarget(dir, point) {
    if (point) {
      let el = document.elementFromPoint(point.x, point.y);
      if (el?.closest?.(OURS)) el = null;
      const s = el && findScroller(el, dir, styleOf);
      if (s) return s;
    }
    if (windowCanScroll(dir)) return window;
    const cands = [];
    for (const el of document.querySelectorAll("body *")) {
      if (el.closest(OURS)) continue;
      const oy = styleOf(el).overflowY;
      if (!SCROLLY.test(oy)) continue;
      cands.push({ el, area: visibleArea(el), able: canScroll(el, oy, dir) });
    }
    return biggest(cands) || window;
  }

  /** Scroll one step up (-1) or down (+1): 80% of the box, halved on each reversal. */
  let lastStep = null;
  function scrollPage(dir, point) {
    const t = scrollTarget(dir, point);
    const h = t === window ? window.innerHeight : t.clientHeight;
    lastStep = nextStep(lastStep, dir, performance.now(), t);
    t.scrollBy({ top: dir * Math.round(lastStep.frac * h), behavior: "smooth" });
    return t;
  }

  NS.scroll = { ...api, scrollTarget, scrollPage };
})();
