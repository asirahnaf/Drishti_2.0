// Drishti 2.0 — Drift maths for HUD part 2 (src/content/drift.js)
//
// Pure helpers (no DOM), unit-tested in tests/drift.test.js:
//
//   • Quick touch-up: 3 dots measure how far the gaze is off. If the error has the
//     shape of a SHIFT (all dots off the same way, e.g. the user sat lower), it is
//     corrected by an offset. If not, a shift can't fix it → full 9-dot calibration.
//     The "after" figure is honest: leave-one-out — each dot is corrected with the
//     offset measured on the OTHER two, so no dot grades its own correction.
//
//   • Click-based drift: when the user clicks with the mouse, or a gaze dwell fires a
//     button, they were almost certainly looking at it. Gaze just before that moment
//     vs the target = an error sample, with no extra task. Dwell fires only happen
//     when the gaze already landed on the button, so they under-state the error
//     (a lower bound); mouse clicks don't have that bias. Both are labelled.
//
//   • Uncertainty bubble: radius around the gaze pointer = the larger of the last
//     measured accuracy of this calibration and the recent click-based error.
//     Never a live "accuracy" claim — only figures measured against known targets.

(() => {
  "use strict";
  const root = typeof window !== "undefined" ? window : globalThis;
  const NS = (root.Drishti = root.Drishti || {});
  const CAL = NS.calibration || (typeof require === "function" ? require("./calibration.js") : null);

  // Triangle between the calibration rows/columns, away from the screen edges.
  const TOUCHUP_POINTS = [{ x: 0.5, y: 0.28 }, { x: 0.27, y: 0.72 }, { x: 0.73, y: 0.72 }];
  const TOUCHUP_MIN_GAIN = 0.15;  // correction must cut the (held-out) error by ≥ 15 %
  const TOUCHUP_MIN_SHIFT_DEG = 0.5; // smaller shifts are not worth correcting

  const CLICK_WINDOW_MS = 400;    // gaze over this long before the click = where they looked
  const CLICK_MIN_SAMPLES = 2;
  const CLICK_KEEP = 12;          // newest click errors kept
  const CLICK_MAX_AGE_MS = 10 * 60 * 1000;
  const CLICK_MIN_FOR_SUMMARY = 5;
  const CLICK_MAX_TARGET_PX = 240; // bigger targets don't say where on them the user looked
  const GAZE_BUFFER_MS = 1500;

  const round1 = (v) => Math.round(v * 10) / 10;
  const deg = (px, cm) => round1(CAL.pxToDeg(px, cm || CAL.DEFAULT_DISTANCE_CM));
  const median = (a) => {
    const s = [...a].sort((p, q) => p - q);
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  };

  /**
   * Decide what a 3-dot touch-up should do.
   * @param {{target:{x,y}, stat:object|null}[]} dots  stat = calibration.summarizeDot()
   * @returns {{status:"apply"|"no-change"|"recalibrate"|"incomplete", shift:{dx,dy}|null,
   *   beforePx, afterPx, beforeDeg, afterDeg, shiftPx, shiftSePx, minDotN, reason}}
   *   shift = what to ADD to the gaze output (target − mean gaze, averaged).
   */
  function touchUpPlan(dots, { distanceCm = null } = {}) {
    const ok = dots.filter((d) => d.stat && d.stat.n >= CAL.MIN_DOT_SAMPLES);
    const minDotN = dots.reduce((a, d) => Math.min(a, d.stat?.n ?? 0), Infinity);
    const base = { shift: null, beforePx: null, afterPx: null, beforeDeg: null, afterDeg: null, shiftPx: null, shiftSePx: null, minDotN: Number.isFinite(minDotN) ? minDotN : 0 };
    if (ok.length < dots.length || dots.length < 3) return { ...base, status: "incomplete", reason: "too-few-samples" };

    const e = ok.map((d) => ({ x: d.target.x - d.stat.meanX, y: d.target.y - d.stat.meanY }));
    const k = e.length;
    const c = { x: e.reduce((a, v) => a + v.x, 0) / k, y: e.reduce((a, v) => a + v.y, 0) / k };
    const before = e.reduce((a, v) => a + Math.hypot(v.x, v.y), 0) / k;
    // Leave-one-out: correct each dot with the shift from the other dots only.
    const after = e.reduce((a, v) => {
      const ox = (c.x * k - v.x) / (k - 1), oy = (c.y * k - v.y) / (k - 1);
      return a + Math.hypot(v.x - ox, v.y - oy);
    }, 0) / k;
    const shiftPx = Math.hypot(c.x, c.y);
    // Standard error of the shift (2-D) from each dot's own SE.
    const shiftSePx = Math.sqrt(ok.reduce((a, d) => a + (d.stat.sePx || 0) ** 2, 0)) / k;
    const out = {
      ...base,
      shift: { dx: round1(c.x), dy: round1(c.y) },
      beforePx: round1(before), afterPx: round1(after),
      beforeDeg: deg(before, distanceCm), afterDeg: deg(after, distanceCm),
      shiftPx: round1(shiftPx), shiftSePx: round1(shiftSePx),
    };
    const shiftReal = shiftPx > 2 * shiftSePx && deg(shiftPx, distanceCm) >= TOUCHUP_MIN_SHIFT_DEG;
    if (!shiftReal) {
      // No clear shift. Fine if small; otherwise the error isn't shift-shaped.
      return out.beforeDeg <= CAL.GRADE_DEG.fair
        ? { ...out, status: "no-change", reason: "no-clear-shift" }
        : { ...out, status: "recalibrate", reason: "not-a-shift" };
    }
    if (after > before * (1 - TOUCHUP_MIN_GAIN)) return { ...out, status: "recalibrate", reason: "not-a-shift" };
    if (out.afterDeg > CAL.GRADE_DEG.fair) return { ...out, status: "recalibrate", reason: "too-far-off" };
    return { ...out, status: "apply", reason: "shift" };
  }

  /** Mean gaze over [t − windowMs, t] from a buffer of {x, y, t}; null if too few. */
  function gazeBefore(buffer, t, windowMs = CLICK_WINDOW_MS) {
    const s = buffer.filter((p) => p.t <= t && p.t >= t - windowMs);
    if (s.length < CLICK_MIN_SAMPLES) return null;
    return { x: s.reduce((a, p) => a + p.x, 0) / s.length, y: s.reduce((a, p) => a + p.y, 0) / s.length, n: s.length };
  }

  /** Recent click/dwell errors → a robust drift estimate. */
  class ClickDrift {
    constructor() { this.items = []; }

    clear() { this.items = []; }

    /**
     * @param {{x,y}} gaze  mean gaze before the click (gazeBefore)
     * @param {{x,y,w,h}} target  click point (mouse) or button centre + size (dwell)
     * @param {"mouse"|"dwell"} source
     */
    add(gaze, target, source, t = Date.now()) {
      if (!gaze || !target || !Number.isFinite(gaze.x) || !Number.isFinite(target.x)) return false;
      if ((target.w || 0) > CLICK_MAX_TARGET_PX || (target.h || 0) > CLICK_MAX_TARGET_PX) return false;
      this.items.push({ dx: target.x - gaze.x, dy: target.y - gaze.y, source, t });
      if (this.items.length > CLICK_KEEP) this.items.shift();
      return true;
    }

    /** @returns {null | {n, mouse, dwell, errPx, errDeg, shift:{dx,dy}, shiftPx, consistent, suggest}} */
    summary({ now = Date.now(), distanceCm = null } = {}) {
      this.items = this.items.filter((i) => now - i.t <= CLICK_MAX_AGE_MS);
      const it = this.items;
      if (it.length < CLICK_MIN_FOR_SUMMARY) return null;
      const errPx = median(it.map((i) => Math.hypot(i.dx, i.dy)));
      const shift = { dx: round1(median(it.map((i) => i.dx))), dy: round1(median(it.map((i) => i.dy))) };
      const shiftPx = Math.hypot(shift.dx, shift.dy);
      // Mostly one direction: the typical error is largely explained by a shared shift.
      const consistent = shiftPx >= 0.6 * errPx;
      const errDeg = deg(errPx, distanceCm);
      return {
        n: it.length,
        mouse: it.filter((i) => i.source === "mouse").length,
        dwell: it.filter((i) => i.source === "dwell").length,
        errPx: round1(errPx), errDeg,
        shift, shiftPx: round1(shiftPx), consistent,
        // Worth a touch-up: a consistent shift beyond the "good" band.
        suggest: consistent && deg(shiftPx, distanceCm) > CAL.GRADE_DEG.good,
      };
    }
  }

  /** Arrow for a screen-space shift the gaze is off by (gaze lands → that way of target). */
  function directionArrow(dx, dy) {
    // shift = target − gaze, so the gaze sits the OTHER way.
    const gx = -dx, gy = -dy;
    if (!Math.hypot(gx, gy)) return "";
    const a = (Math.atan2(gy, gx) * 180) / Math.PI; // screen: +y is down
    const arrows = ["→", "↘", "↓", "↙", "←", "↖", "↑", "↗"];
    return arrows[((Math.round(a / 45) % 8) + 8) % 8];
  }

  /**
   * Radius (px) of the uncertainty bubble, or null when nothing has been measured.
   * @param {{validatedPx?:number|null, clickPx?:number|null}} o
   */
  function bubbleRadius({ validatedPx = null, clickPx = null } = {}) {
    const v = [validatedPx, clickPx].filter((x) => Number.isFinite(x) && x > 0);
    if (!v.length) return null;
    return Math.round(Math.max(16, Math.min(400, Math.max(...v))));
  }

  /** Drop gaze samples older than GAZE_BUFFER_MS (in place). */
  function trimGazeBuffer(buffer, now) {
    while (buffer.length && now - buffer[0].t > GAZE_BUFFER_MS) buffer.shift();
    return buffer;
  }

  // One row per click/dwell error (drishti-clicks-*.csv), so the HUD's click
  // figures can be recomputed: error = target − gaze, per row; summary = medians.
  const CLICK_CSV_COLUMNS = ["time", "source", "model_epoch", "gaze_x", "gaze_y", "gaze_n", "target_x", "target_y", "target_w", "target_h", "offset_dx", "offset_dy"];
  function clickCsvRow({ gaze, target, source, epoch, offset = {} }, at = new Date()) {
    const r = (v) => (Number.isFinite(v) ? round1(v) : "");
    return [at.toISOString(), source, epoch ?? "", r(gaze.x), r(gaze.y), gaze.n ?? "", r(target.x), r(target.y), r(target.w), r(target.h), r(offset.dx), r(offset.dy)].join(",");
  }

  const api = {
    CLICK_CSV_COLUMNS, clickCsvRow,
    TOUCHUP_POINTS, TOUCHUP_MIN_GAIN, TOUCHUP_MIN_SHIFT_DEG, CLICK_WINDOW_MS, CLICK_KEEP,
    CLICK_MIN_FOR_SUMMARY, CLICK_MAX_TARGET_PX, CLICK_MAX_AGE_MS,
    touchUpPlan, gazeBefore, ClickDrift, directionArrow, bubbleRadius, trimGazeBuffer,
  };
  NS.drift = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})();
