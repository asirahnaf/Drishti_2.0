// Tara — steady gaze pointer (fixation filter), eye-gaze mode.
//
// Webcam gaze points jump 40–130 px from frame to frame even while the eyes are
// still. The old filter (content.js, "Accela") treated any jump over 65 px as a real
// eye movement and followed it, so most of that noise reached the pointer.
//
// This filter works the way eyes do: they rest on a spot (a fixation), then jump.
//   • While the points stay within a radius of the current fixation, the pointer is
//     the AVERAGE of the fixation's recent points: noise cancels out, it holds still.
//   • When several points in a row agree on a place outside the radius, that is a
//     real eye movement: a new fixation starts there at once (no lag).
//   • A shorter hop inside the radius (to the next sidebar button) is followed as
//     soon as the latest points clearly agree on the new place.
// The radius follows the camera's own noise (measured continuously), so it holds
// steady in poor light and stays quick in good light.
//
// The filter decides WHERE the pointer is; Glide (below) animates it there, so it
// slides to a new spot instead of teleporting.
//
// Pure and unit-tested (tests/gaze-filter.test.js). Simulation results: README §8.

(() => {
  "use strict";

  const DEFAULTS = {
    minRadius: 90, //     px: never tighter than this (good light)
    maxRadius: 240, //    px: never looser than this (a jump this big is always real)
    radiusPerNoise: 2.8, // radius = 2.8 × estimated noise σ
    confirm: 3, //        points in a row that must agree on a new place
    maxPoints: 20, //     points averaged at most (~0.7 s at 30 fps)
    maxAgeMs: 900, //     …and none older than this
    recent: 6, //         points used to spot a short hop
    hopNoise: 2.5, //     a hop is followed once the recent points move > 2.5 σ
    noiseWindow: 45, //   raw steps kept to estimate the noise (~1.5 s)
    resetGapMs: 400, //   no points for this long → start afresh
  };

  // Median frame-to-frame step of 2D Gaussian noise ≈ 1.665 σ (Rayleigh, scale σ√2).
  const STEP_TO_SIGMA = 1 / 1.665;

  const median = (a) => {
    const s = [...a].sort((m, n) => m - n);
    const k = s.length >> 1;
    return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2;
  };
  const centre = (pts) => {
    let x = 0, y = 0;
    for (const p of pts) { x += p.x; y += p.y; }
    return { x: x / pts.length, y: y / pts.length };
  };
  const medianPoint = (pts) => ({ x: median(pts.map((p) => p.x)), y: median(pts.map((p) => p.y)) });
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

  class FixationFilter {
    constructor(opts = {}) {
      this.o = { ...DEFAULTS, ...opts };
      this.reset();
    }

    reset() {
      this.win = []; //      points of the current fixation
      this.cand = []; //     points outside it (a possible jump)
      this.steps = []; //    recent raw frame-to-frame steps (noise estimate)
      this.lastRaw = null;
      this.out = null;
    }

    /** Estimated noise σ of the raw points (px), or null until enough points. */
    get noise() {
      return this.steps.length >= 8 ? median(this.steps) * STEP_TO_SIGMA : null;
    }

    /** Current fixation radius (px). */
    get radius() {
      const o = this.o;
      const n = this.noise;
      const r = n == null ? (o.minRadius + o.maxRadius) / 2 : o.radiusPerNoise * n;
      return Math.max(o.minRadius, Math.min(o.maxRadius, r));
    }

    /** Raw step size (median, px) — the HUD's "pointer noise" before filtering. */
    get rawStep() { return this.steps.length ? median(this.steps) : null; }

    /**
     * Add a raw gaze point; returns the steady pointer { x, y }.
     * t: a timestamp in ms (performance.now()).
     */
    push(x, y, t) {
      const o = this.o;
      const p = { x, y, t };
      if (this.lastRaw && t - this.lastRaw.t > o.resetGapMs) this.reset();
      if (this.lastRaw) {
        this.steps.push(dist(p, this.lastRaw));
        if (this.steps.length > o.noiseWindow) this.steps.shift();
      }
      this.lastRaw = p;

      if (!this.win.length) {
        this.win = [p];
        return (this.out = { x, y });
      }

      const r = this.radius;
      const c = centre(this.win);
      if (dist(p, c) <= r) {
        this.cand = [];
        this.win.push(p);
        while (this.win.length > o.maxPoints || (this.win.length > 1 && t - this.win[0].t > o.maxAgeMs)) this.win.shift();
        // A short hop inside the radius: the latest points agree on a new place.
        if (this.win.length >= o.recent + 4) {
          const last = this.win.slice(-o.recent);
          const before = centre(this.win.slice(0, -o.recent));
          const n = this.noise ?? r / o.radiusPerNoise;
          if (dist(medianPoint(last), before) > Math.max(r * 0.5, o.hopNoise * n)) this.win = last;
        }
      } else {
        // Outside: a jump, or an outlier. Jump once `confirm` points agree.
        this.cand.push(p);
        if (this.cand.length >= o.confirm) {
          const m = medianPoint(this.cand);
          const close = this.cand.filter((q) => dist(q, m) <= r);
          if (close.length >= o.confirm) {
            this.win = close;
            this.cand = [];
          } else {
            this.cand.shift();
          }
        }
      }
      return (this.out = centre(this.win));
    }
  }

  /**
   * Glide: the drawn pointer (and dwell point) moves smoothly to each new spot instead
   * of jumping there. Exponential approach, time constant tauMs: with 45 ms it covers
   * 89% of the way in 0.1 s and lands (within 2 px) in about a quarter second. Driven by the screen refresh
   * (requestAnimationFrame), not the ~30 fps camera, so the motion is smooth.
   */
  class Glide {
    constructor({ tauMs = 45, snapAfterMs = 400, doneAt = 2, maxStepMs = 34 } = {}) {
      this.o = { tauMs, snapAfterMs, doneAt, maxStepMs };
      this.reset();
    }

    reset() {
      this.pos = null;
      this.target = null;
      this.lastT = null;
      this.lastTargetT = -Infinity;
      this.resting = true; // arrived; the animation loop has stopped
    }

    /** A new place to glide to. After a pause (or at the start) it appears there at once. */
    setTarget(x, y, t) {
      if (!this.pos || t - this.lastTargetT > this.o.snapAfterMs) {
        this.pos = { x, y };
        this.lastT = t;
      } else if (this.resting) {
        // It was at rest, so no frames ran: its clock starts now, or the first frame
        // after a long rest would cover a big part of the way in one jump.
        this.lastT = t;
      }
      this.resting = false;
      this.target = { x, y };
      this.lastTargetT = t;
    }

    /** Advance to time t (ms); returns { x, y, moving } or null before any target. */
    step(t) {
      if (!this.target) return null;
      // Frames can be late (a busy page): never take a bigger step than ~2 frames' worth.
      const dt = Math.max(0, Math.min(this.o.maxStepMs, t - (this.lastT ?? t)));
      this.lastT = t;
      const k = 1 - Math.exp(-dt / this.o.tauMs);
      this.pos.x += (this.target.x - this.pos.x) * k;
      this.pos.y += (this.target.y - this.pos.y) * k;
      const left = Math.hypot(this.target.x - this.pos.x, this.target.y - this.pos.y);
      if (left < this.o.doneAt) this.pos = { ...this.target };
      this.resting = left < this.o.doneAt;
      return { x: this.pos.x, y: this.pos.y, moving: !this.resting };
    }
  }

  const api = { FixationFilter, Glide, DEFAULTS };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof window !== "undefined") {
    window.Drishti = window.Drishti || {};
    window.Drishti.gazeFilter = api;
  }
})();
