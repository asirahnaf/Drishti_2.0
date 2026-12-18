// Drishti 2.0 — Calibration maths (src/content/calibration.js)
//
// Pure helpers shared by the content script (dots + validation) and the gaze
// frame (saving / restoring calibration). No DOM, so it is unit-tested in Node
// (tests/calibration.test.js) and every threshold lives in one place.
//
// Honesty rules (review problem 6):
//   • Calibration never grades itself. Samples are recorded because the user was
//     ASKED to look at a dot and their eyes were steady — not because the tracker
//     already agreed they were on it.
//   • Accuracy is only reported from VALIDATION dots the model was never trained
//     on, with the cursor hidden.
//   • Degrees are approximate: they assume ~96 CSS px per inch and use the
//     iris-based distance (or 60 cm when that is unavailable, flagged as assumed).

(() => {
  "use strict";
  const root = typeof window !== "undefined" ? window : globalThis;
  const NS = (root.Drishti = root.Drishti || {});

  // Center first, then the cardinal edges, then the corners (viewport fractions).
  const CALIB_POINTS = [
    { x: 0.50, y: 0.50 }, { x: 0.50, y: 0.18 }, { x: 0.50, y: 0.82 },
    { x: 0.18, y: 0.50 }, { x: 0.82, y: 0.50 },
    { x: 0.18, y: 0.18 }, { x: 0.82, y: 0.18 }, { x: 0.18, y: 0.82 }, { x: 0.82, y: 0.82 },
  ];
  // Center plus four spots BETWEEN the calibration dots: the model never saw them.
  const VALIDATION_POINTS = [
    { x: 0.50, y: 0.50 }, { x: 0.30, y: 0.30 }, { x: 0.70, y: 0.30 },
    { x: 0.30, y: 0.70 }, { x: 0.70, y: 0.70 },
  ];

  // WebGazer keeps only the newest DATA_WINDOW click samples (set in frame.js).
  // 9 dots × 12 = 108, so one redo round (≤ 3 dots × 12) still fits without
  // pushing the first dots out.
  const DATA_WINDOW = 150;
  const SAMPLES_PER_POINT = 12;
  const MAX_REDO_POINTS = 3;

  const SETTLE_MS = 450; // dot appears → eye travels + settles before recording
  const STRICT_MS = 3000; // after this, a dot accepts any open-eyed frame (tremor, nystagmus)

  // "Are the eyes open?" while recording a calibration dot. The test is the eye aspect
  // ratio (lid gap ÷ eye width). A fixed 0.125 rejected every frame on the BOTTOM dots
  // for some people: with the webcam above the screen, looking down lowers the upper
  // lids and from the camera the eyes look half closed (worse with glasses). Those dots
  // then got no samples, and the model could never point below the middle of the
  // screen. So the line is set from the person's own open eyes (measured on the centre
  // dot): a blink is a drop to well under that, and after STRICT_MS only nearly closed
  // eyes are refused. With nothing measured yet, the old fixed values are used.
  const BLINK_LIMITS = {
    strict: { ratio: 0.4, min: 0.05, max: 0.125 },
    relaxed: { ratio: 0.25, min: 0.04, max: 0.06 },
  };
  function blinkThreshold(openRef, relaxed = false) {
    const L = relaxed ? BLINK_LIMITS.relaxed : BLINK_LIMITS.strict;
    if (!Number.isFinite(openRef) || openRef <= 0) return L.max;
    return Math.max(L.min, Math.min(L.max, openRef * L.ratio));
  }
  function median(values) {
    const s = (values || []).filter(Number.isFinite).sort((a, b) => a - b);
    if (!s.length) return null;
    const mid = s.length >> 1;
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  }

  // A calibration dot that ends with fewer samples than this taught the model little or
  // nothing about that part of the screen: it is retried once, and if it is still short
  // the calibration says which area it missed and is not saved for other pages.
  const MIN_CALIB_DOT_SAMPLES = 6;
  function lowSampleDots(counts, min = MIN_CALIB_DOT_SAMPLES) {
    const out = [];
    (counts || []).forEach((n, i) => { if (!(n >= min)) out.push(i); });
    return out;
  }
  /** Plain name of the screen area of calibration dot i ("bottom-left", "centre", …). */
  function calibDotArea(i, points = CALIB_POINTS) {
    const p = points[i];
    if (!p) return "";
    const v = p.y < 0.34 ? "top" : p.y > 0.66 ? "bottom" : "";
    const h = p.x < 0.34 ? "left" : p.x > 0.66 ? "right" : "";
    return v && h ? `${v}-${h}` : v || h || "centre";
  }
  /** "the bottom of the screen" when every missed dot shares an edge, else a list. */
  function missedAreaText(idxs, points = CALIB_POINTS) {
    const names = [...new Set((idxs || []).map((i) => calibDotArea(i, points)).filter(Boolean))];
    if (!names.length) return "";
    for (const edge of ["bottom", "top", "left", "right"]) {
      if (names.every((n) => n.split("-").includes(edge))) return `the ${edge} of the screen`;
    }
    return names.length === 1 ? `the ${names[0]}` : `the ${names.slice(0, -1).join(", ")} and ${names.at(-1)} areas`;
  }
  const VALIDATE_SETTLE_MS = 500;
  // Each validation dot records for at least VALIDATE_COLLECT_MS, then keeps going
  // until it has VALIDATE_TARGET_SAMPLES or reaches VALIDATE_MAX_COLLECT_MS. A slow
  // camera therefore gets more time instead of producing a 4-sample "measurement".
  const VALIDATE_COLLECT_MS = 1000;
  const VALIDATE_TARGET_SAMPLES = 15;
  const VALIDATE_MAX_COLLECT_MS = 3000;
  const HEAD_VALIDATE_SETTLE_MS = 1200; // head mode: time to steer the pointer onto the dot

  const STORE_VERSION = 1;
  const MAX_AGE_MS = 6 * 60 * 60 * 1000; // lighting/posture drift: recalibrate after 6 h
  const WINDOW_TOLERANCE_PX = 30;

  const PX_PER_CM = 96 / 2.54; // CSS reference pixel (approximate on scaled displays)
  const DEFAULT_DISTANCE_CM = 60;
  const GRADE_DEG = { good: 3, fair: 5 }; // typical webcam trackers: 3–5°
  const MIN_VALID_DOTS = 4; // fewer measured dots → "incomplete", never a grade
  const VALIDATION_JITTER = 0.03; // per-run random nudge of the outer validation dots
  // Reliability (a grade needs enough evidence behind it):
  const MIN_DOT_SAMPLES = 8; // a dot with fewer samples is not counted as reliable
  // ± on the average wider than this, spanning two grade bands → "unreliable"
  // (the bands are 2° apart, so a wider ± can make good and poor indistinguishable)
  const MAX_UNCERTAINTY_DEG = 2;

  const round1 = (v) => Math.round(v * 10) / 10;

  /**
   * One validation dot: offset of the mean gaze from the target, jitter (RMS step),
   * spread (sample SD of distances from the mean, 2-D), the standard error of the
   * mean (spread / √n), and the rate samples arrived at (from their timestamps).
   */
  function summarizeDot(samples, target) {
    const s = (samples || []).filter((p) => Number.isFinite(p?.x) && Number.isFinite(p?.y));
    if (s.length < 3) return null;
    const n = s.length;
    const mx = s.reduce((a, p) => a + p.x, 0) / n;
    const my = s.reduce((a, p) => a + p.y, 0) / n;
    let sq = 0, dev = 0;
    for (let i = 1; i < n; i++) sq += (s[i].x - s[i - 1].x) ** 2 + (s[i].y - s[i - 1].y) ** 2;
    for (const p of s) dev += (p.x - mx) ** 2 + (p.y - my) ** 2;
    const spread = Math.sqrt(dev / (n - 1));
    const t0 = s[0].t, t1 = s[n - 1].t;
    return {
      n,
      meanX: round1(mx),
      meanY: round1(my),
      accuracyPx: round1(Math.hypot(mx - target.x, my - target.y)),
      precisionPx: round1(Math.sqrt(sq / (n - 1))),
      spreadPx: round1(spread),
      sePx: round1(round1(spread) / Math.sqrt(n)),
      rateHz: Number.isFinite(t0) && Number.isFinite(t1) && t1 > t0 ? round1(((n - 1) * 1000) / (t1 - t0)) : null,
    };
  }

  /** Validation dot recording: is it done after `elapsedMs` with `n` samples? */
  function collectDone(n, elapsedMs) {
    if (elapsedMs < VALIDATE_COLLECT_MS) return false;
    return n >= VALIDATE_TARGET_SAMPLES || elapsedMs >= VALIDATE_MAX_COLLECT_MS;
  }

  function pxToDeg(px, distanceCm = DEFAULT_DISTANCE_CM, pxPerCm = PX_PER_CM) {
    return (Math.atan(px / pxPerCm / distanceCm) * 180) / Math.PI;
  }

  /**
   * This run's validation dots: centre first, then the 4 outer spots in a random
   * order, each nudged by up to ±VALIDATION_JITTER. Runs never look identical, and
   * the logged targets show exactly where each dot was. rand is injectable for tests.
   */
  function validationPlan(rand = Math.random) {
    const outer = VALIDATION_POINTS.slice(1).map((p) => ({ ...p }));
    for (let i = outer.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [outer[i], outer[j]] = [outer[j], outer[i]];
    }
    const nudge = (v) => Math.round((v + (rand() * 2 - 1) * VALIDATION_JITTER) * 1000) / 1000;
    return [{ ...VALIDATION_POINTS[0] }, ...outer.map((p) => ({ x: nudge(p.x), y: nudge(p.y) }))];
  }

  /** Combine the validation dots into the numbers shown to the user and logged. */
  function validationReport(dots, { distanceCm } = {}) {
    const assumedDistance = !(Number.isFinite(distanceCm) && distanceCm > 0);
    // Whole cm: the exact value that is logged is the one every degree uses.
    const dist = assumedDistance ? DEFAULT_DISTANCE_CM : Math.round(distanceCm);
    const valid = dots.filter(Boolean);
    const mean = (k) => (valid.length ? valid.reduce((a, d) => a + d[k], 0) / valid.length : null);
    const acc = mean("accuracyPx");
    const prec = mean("precisionPx");
    const accDeg = acc == null ? null : pxToDeg(acc, dist);
    const badDots = [];
    dots.forEach((d, i) => {
      if (!d || pxToDeg(d.accuracyPx, dist) > GRADE_DEG.fair) badDots.push(i);
    });
    // Too few dots measured (face lost, looked away): no grade from what is left.
    const incomplete = valid.length < Math.min(MIN_VALID_DOTS, dots.length) || accDeg == null;
    const byDegrees = incomplete ? null
      : accDeg <= GRADE_DEG.good ? "good" : accDeg <= GRADE_DEG.fair ? "fair" : "poor";
    // How sure is the average? ≈95 % half-width: 2 × SE of the mean over the dots
    // (SE per dot = spread / √n). Only when every measured dot has its spread.
    const haveSe = valid.length > 0 && valid.every((d) => Number.isFinite(d.sePx));
    const unc = haveSe ? round1((2 * Math.sqrt(valid.reduce((a, d) => a + d.sePx * d.sePx, 0))) / valid.length) : null;
    const uncDeg = unc == null ? null : round1(pxToDeg(unc, dist));
    const reliableDots = valid.filter((d) => d.n >= MIN_DOT_SAMPLES).length;
    const rates = valid.map((d) => d.rateHz).filter(Number.isFinite).sort((a, b) => a - b);
    const sampleHz = rates.length
      ? Math.round(rates.length % 2 ? rates[rates.length >> 1] : (rates[rates.length / 2 - 1] + rates[rates.length / 2]) / 2)
      : null;
    // Measured, but not enough evidence to grade: too few samples per dot, or a ±
    // so wide that the true value could sit in a different grade band (e.g. 4.9 ± 4.9°
    // could be good or poor). A clearly bad run (12 ± 4° is poor either way) keeps its grade.
    const band = (deg) => (deg <= GRADE_DEG.good ? "good" : deg <= GRADE_DEG.fair ? "fair" : "poor");
    const tooWide = uncDeg != null && uncDeg > MAX_UNCERTAINTY_DEG
      && band(Math.max(0, accDeg - uncDeg)) !== band(accDeg + uncDeg);
    const unreliable = !incomplete && (reliableDots < Math.min(MIN_VALID_DOTS, dots.length) || tooWide);
    const grade = incomplete ? "incomplete" : unreliable ? "unreliable" : byDegrees;
    return {
      grade,
      indicativeGrade: byDegrees, // what the average alone would say (the card explains why it is not the grade)
      uncertaintyPx: unc,
      uncertaintyDeg: uncDeg,
      reliableDots,
      minDotN: valid.length ? Math.min(...valid.map((d) => d.n)) : 0,
      sampleHz,
      measured: valid.length,
      total: dots.length,
      accuracyPx: acc == null ? null : round1(acc),
      precisionPx: prec == null ? null : round1(prec),
      accuracyDeg: accDeg == null ? null : round1(accDeg),
      precisionDeg: prec == null ? null : round1(pxToDeg(prec, dist)),
      distanceCm: Math.round(dist),
      assumedDistance,
      distanceSource: assumedDistance ? "assumed" : "iris",
      pxPerCm: PX_PER_CM,
      badDots,
      perDot: dots,
    };
  }

  /** Calibration dots to redo for the bad validation dots: nearest 2 each, capped.
   *  points = the run's actual validation spots (validationPlan shuffles them). */
  function redoTargets(badValidationIdx, points = VALIDATION_POINTS) {
    const out = [];
    for (const vi of badValidationIdx) {
      const v = points[vi];
      if (!v) continue;
      const nearest = CALIB_POINTS.map((c, i) => ({ i, d: Math.hypot(c.x - v.x, c.y - v.y) }))
        .sort((a, b) => a.d - b.d || a.i - b.i)
        .slice(0, 2);
      for (const { i } of nearest) if (!out.includes(i)) out.push(i);
    }
    return out.slice(0, MAX_REDO_POINTS);
  }

  /**
   * Can a saved gaze calibration be reused on this page? Calibration maps eye
   * features to VIEWPORT pixels, so the window must be where it was. A page-zoom
   * change only rescales CSS pixels (same top-left origin), so it is corrected.
   */
  function restoreCheck(saved, { now, geometry }) {
    if (!saved || !Array.isArray(saved.samples) || !saved.samples.length) return { ok: false, reason: "none" };
    if (saved.version !== STORE_VERSION) return { ok: false, reason: "version" };
    const age = now - saved.savedAt;
    if (!(age >= 0 && age <= MAX_AGE_MS)) return { ok: false, reason: "expired" };
    const a = saved.geometry || {}, b = geometry || {};
    for (const k of ["screenX", "screenY", "outerW", "outerH"]) {
      if (!(Math.abs((a[k] ?? NaN) - (b[k] ?? NaN)) <= WINDOW_TOLERANCE_PX)) return { ok: false, reason: "window" };
    }
    const scale = a.dpr && b.dpr ? a.dpr / b.dpr : 1;
    return { ok: true, reason: "ok", scale, ageMin: Math.round(age / 60000) };
  }

  /** Saved head-mode neutral pose: camera-relative, so only its age matters. */
  function headNeutralCheck(saved, now) {
    if (!saved || !Number.isFinite(saved.yaw) || !Number.isFinite(saved.pitch)) return { ok: false, reason: "none" };
    if (saved.version !== STORE_VERSION) return { ok: false, reason: "version" };
    const age = now - saved.savedAt;
    if (!(age >= 0 && age <= MAX_AGE_MS)) return { ok: false, reason: "expired" };
    return { ok: true, reason: "ok" };
  }

  /** After restoring, has the user moved away from the calibrated pose? */
  const POSE_CODES = new Set(["yaw", "pitch", "roll", "near", "far"]);
  function poseMoved(q) {
    return !!q?.issues?.some((i) => POSE_CODES.has(i.code));
  }

  // --- Logs a third party can check (audit fixes C1, C2) ---------------------------
  // tara-accuracy-*.csv: one row per validation run, with where it came from.
  // tara-samples-*.csv: every raw gaze sample behind those numbers, so
  // tools/recompute-accuracy.js can recompute each figure independently.
  const DOT_COLS = (suffix) => [1, 2, 3, 4, 5].map((i) => `dot${i}_${suffix}`);
  const VALIDATION_CSV_COLUMNS = [
    "time", "run_id", "kind", "mode", "calib_source", "calib_id", "calib_age_min",
    "grade", "dots_measured", "accuracy_px", "precision_px", "accuracy_deg", "precision_deg",
    "distance_cm", "distance_source", "px_per_cm", "bad_dots", "redone", "recenter_dx", "recenter_dy",
    ...DOT_COLS("px"), ...DOT_COLS("n"),
    "uncertainty_px", "uncertainty_deg", "reliable_dots", "sample_hz",
    "smoothing", // plan item G: which smoothing level the run used (added at the end: old logs still parse)
    // Calibration only (added at the end): samples recorded on each of the 9 calibration
    // dots (space-separated, in CALIB_POINTS order), the dots still short of samples, and
    // the person's open-eye ratio that the blink test was set from.
    "calib_dot_n", "calib_low_dots", "open_eye_ratio",
  ];
  function validationCsvHeader() {
    return VALIDATION_CSV_COLUMNS.join(",");
  }
  /**
   * @param {object} o
   * @param {string} o.kind "calibration" | "calibration-pre-redo" | "check"
   * @param {{kind:string, id?:number, ageMin?:number}} [o.calibSource] fresh | restored | none
   */
  function validationCsvRow(rep, { mode, at = new Date(), redone = false, kind = "", runId = "", calibSource = null, recenter = null, smoothing = "", calibDots = null, lowDots = null, openEyeRatio = null } = {}) {
    const v = (x) => (x == null ? "" : x);
    const per = [0, 1, 2, 3, 4].map((i) => rep.perDot?.[i]);
    return [
      at.toISOString(), runId, kind, mode || "", calibSource?.kind || "", v(calibSource?.id), v(calibSource?.ageMin),
      rep.grade, v(rep.measured), v(rep.accuracyPx), v(rep.precisionPx), v(rep.accuracyDeg), v(rep.precisionDeg),
      rep.distanceCm, rep.distanceSource || (rep.assumedDistance ? "assumed" : "iris"), Number((rep.pxPerCm || PX_PER_CM).toFixed(3)),
      rep.badDots.map((i) => i + 1).join(" "), redone ? 1 : 0,
      Number.isFinite(recenter?.dx) ? Math.round(recenter.dx * 10) / 10 : 0,
      Number.isFinite(recenter?.dy) ? Math.round(recenter.dy * 10) / 10 : 0,
      ...per.map((d) => v(d?.accuracyPx)), ...per.map((d) => (d ? d.n : 0)),
      v(rep.uncertaintyPx), v(rep.uncertaintyDeg), v(rep.reliableDots), v(rep.sampleHz),
      smoothing || "",
      Array.isArray(calibDots) ? calibDots.join(" ") : "",
      Array.isArray(lowDots) ? lowDots.map((i) => i + 1).join(" ") : "",
      Number.isFinite(openEyeRatio) ? Math.round(openEyeRatio * 1000) / 1000 : "",
    ].join(",");
  }

  const SAMPLE_CSV_COLUMNS = ["run_id", "dot", "target_x", "target_y", "t_ms", "frame_seq", "x", "y", "viewport_w", "viewport_h"];
  function samplesCsvHeader() {
    return SAMPLE_CSV_COLUMNS.join(",");
  }
  /** raw = [{ target:{x,y}, samples:[{x,y,t,seq}] }] in dot order (dot = 1-based). */
  function sampleCsvRows(runId, raw, { viewportW = "", viewportH = "" } = {}) {
    const r2 = (n) => (Number.isFinite(n) ? Math.round(n * 100) / 100 : "");
    const rows = [];
    raw.forEach((d, i) => {
      for (const p of d.samples || []) {
        rows.push([runId, i + 1, r2(d.target.x), r2(d.target.y), Math.round(p.t ?? 0), p.seq ?? "", r2(p.x), r2(p.y), viewportW, viewportH].join(","));
      }
    });
    return rows;
  }

  /**
   * Typical size of the raw pointer's frame-to-frame step, px, for the live noise
   * reading. 1.2 × the median step: for pure 2-D tracker noise the step length is
   * Rayleigh-distributed, whose RMS is ≈1.2 × its median, so the old RMS thresholds
   * still apply. Unlike the RMS, a few small eye movements (reading hops under the
   * saccade cut-off) barely move the median. null below 10 steps.
   * @param {number[]} steps step lengths, px
   */
  function typicalStepPx(steps) {
    if (!Array.isArray(steps) || steps.length < 10) return null;
    const s = steps.slice().sort((a, b) => a - b);
    const mid = s.length >> 1;
    const median = s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
    return 1.2 * median;
  }

  // --- Smoothing (plan item G): WebGazer's ridge regularisation ---------------------
  // WebGazer fits screen x/y from 120 eye-image pixel values (0–255) by ridge
  // regression: (XᵀX + λI)⁻¹ Xᵀy, recomputed on every prediction. Its λ is 1e-5,
  // i.e. none, so pixel noise passes straight into the pointer (jitter). XᵀX's
  // diagonal is ~150 samples × ~2·10⁴ ≈ 3·10⁶, so a FIXED λ such as 1e-3 would do
  // nothing: each level is a fraction α of the data's own mean diagonal instead.
  // Larger α = steadier pointer, but too much shrinks predictions (an offset).
  const SMOOTHING_LEVELS = { off: 0, low: 0.001, medium: 0.01, high: 0.1 };
  const DEFAULT_SMOOTHING = "off";
  const WEBGAZER_RIDGE = 1e-5;
  function smoothingLevel(level) {
    return Object.prototype.hasOwnProperty.call(SMOOTHING_LEVELS, level) ? level : DEFAULT_SMOOTHING;
  }
  // Head Motion sensitivity: a multiplier on the head-pose gains in frame.js. "normal"
  // (1×) is the original tuning, where about ±12° of head turn crosses the screen;
  // higher = smaller movements needed (less tiring, but shakes move the pointer more).
  const HEAD_SENSITIVITY = [
    { level: "very-low", label: "Very low", gain: 0.55, deg: 22 },
    { level: "low", label: "Low", gain: 0.75, deg: 16 },
    { level: "normal", label: "Normal", gain: 1, deg: 12 },
    { level: "high", label: "High", gain: 1.33, deg: 9 },
    { level: "very-high", label: "Very high", gain: 2, deg: 6 },
  ];
  const DEFAULT_HEAD_SENSITIVITY = "normal";
  const headIdx = (level) => HEAD_SENSITIVITY.findIndex((h) => h.level === level);
  /** A known level name; anything else → "normal". */
  function headSensitivityLevel(level) {
    return headIdx(level) >= 0 ? level : DEFAULT_HEAD_SENSITIVITY;
  }
  /** Gain multiplier for a level. */
  function headSensitivityGain(level) {
    return HEAD_SENSITIVITY[headIdx(headSensitivityLevel(level))].gain;
  }
  /** One step more (+1) or less (-1) sensitive, stopping at the ends. */
  function stepHeadSensitivity(level, dir) {
    const i = headIdx(headSensitivityLevel(level)) + (dir > 0 ? 1 : -1);
    return HEAD_SENSITIVITY[Math.max(0, Math.min(HEAD_SENSITIVITY.length - 1, i))].level;
  }
  /** Display name, e.g. "Very high". */
  function headSensitivityLabel(level) {
    return HEAD_SENSITIVITY[headIdx(headSensitivityLevel(level))].label;
  }

  /** λ for a feature matrix (array of rows): α × mean diagonal of XᵀX; "off" → WebGazer's 1e-5. */
  function ridgeLambda(rows, level) {
    const alpha = SMOOTHING_LEVELS[smoothingLevel(level)];
    if (!alpha || !rows || !rows.length || !rows[0]?.length) return WEBGAZER_RIDGE;
    let sum = 0;
    for (const r of rows) for (let j = 0; j < r.length; j++) sum += r[j] * r[j];
    const meanDiag = sum / rows[0].length;
    return Math.max(WEBGAZER_RIDGE, alpha * meanDiag);
  }

  /**
   * Ridge weights for each target column: w = (XᵀX + λI)⁻¹ Xᵀy, solved ONCE per data
   * change instead of on every camera frame (WebGazer's RidgeReg.predict re-solves both
   * x and y each time). The arithmetic is WebGazer's own (vendor webgazer.js: IW.ridge,
   * mat.mult, mat.LUDecomposition), step for step in the same order, so the weights,
   * and therefore the predictions, come out bit-identical. Both columns share one LU
   * factorisation; each column's substitution is independent, so that changes nothing.
   * @param {number[][]} rows    feature rows (X), all the same length
   * @param {Array<Array<number|number[]>>} targets  one array per output, each value
   *        a number or a 1-element row ([x], as WebGazer stores screen positions)
   * @returns {number[][]} one weight vector per target
   */
  function ridgeWeights(rows, targets, lambda) {
    const n = rows.length, f = rows[0].length, t = targets.length;
    // XᵀX + λI and Xᵀy, each sum accumulated over the rows in order (as mat.mult does).
    const A = new Array(f);
    for (let i = 0; i < f; i++) {
      A[i] = new Array(f);
      for (let j = 0; j < f; j++) {
        let s = 0;
        for (let k = 0; k < n; k++) s += rows[k][i] * rows[k][j];
        A[i][j] = s;
      }
    }
    for (let i = 0; i < f; i++) A[i][i] = A[i][i] + lambda;
    const B = new Array(f);
    for (let i = 0; i < f; i++) {
      B[i] = new Array(t);
      for (let c = 0; c < t; c++) {
        let s = 0;
        for (let k = 0; k < n; k++) { const y = targets[c][k]; s += rows[k][i] * (Array.isArray(y) ? y[0] : y); }
        B[i][c] = s;
      }
    }
    // LU decomposition with partial pivoting (mat.LUDecomposition, square case).
    const LU = A; // A is ours; factorise in place
    const piv = new Array(f);
    for (let i = 0; i < f; i++) piv[i] = i;
    const col = new Array(f);
    for (let j = 0; j < f; j++) {
      for (let i = 0; i < f; i++) col[i] = LU[i][j];
      for (let i = 0; i < f; i++) {
        const row = LU[i];
        const kmax = Math.min(i, j);
        let s = 0;
        for (let k = 0; k < kmax; k++) s += row[k] * col[k];
        row[j] = col[i] -= s;
      }
      let p = j;
      for (let i = j + 1; i < f; i++) if (Math.abs(col[i]) > Math.abs(col[p])) p = i;
      if (p !== j) {
        const tmp = LU[p]; LU[p] = LU[j]; LU[j] = tmp; // whole-row swap = WebGazer's element swap
        const q = piv[p]; piv[p] = piv[j]; piv[j] = q;
      }
      if (LU[j][j] !== 0) for (let i = j + 1; i < f; i++) LU[i][j] /= LU[j][j];
    }
    const X = piv.map((r) => B[r].slice());
    for (let k = 0; k < f; k++) {
      for (let i = k + 1; i < f; i++) for (let c = 0; c < t; c++) X[i][c] -= X[k][c] * LU[i][k];
    }
    for (let k = f - 1; k >= 0; k--) {
      for (let c = 0; c < t; c++) X[k][c] /= LU[k][k];
      for (let i = 0; i < k; i++) for (let c = 0; c < t; c++) X[i][c] -= X[k][c] * LU[i][k];
    }
    return Array.from({ length: t }, (_, c) => X.map((r) => r[c]));
  }

  const api = {
    CALIB_POINTS, VALIDATION_POINTS, DATA_WINDOW, SAMPLES_PER_POINT, MAX_REDO_POINTS,
    BLINK_LIMITS, blinkThreshold, median, MIN_CALIB_DOT_SAMPLES, lowSampleDots, calibDotArea, missedAreaText,
    SETTLE_MS, STRICT_MS, VALIDATE_SETTLE_MS, VALIDATE_COLLECT_MS, HEAD_VALIDATE_SETTLE_MS,
    VALIDATE_TARGET_SAMPLES, VALIDATE_MAX_COLLECT_MS, MIN_DOT_SAMPLES, MAX_UNCERTAINTY_DEG,
    STORE_VERSION, MAX_AGE_MS, PX_PER_CM, DEFAULT_DISTANCE_CM, GRADE_DEG, MIN_VALID_DOTS, VALIDATION_JITTER,
    summarizeDot, collectDone, pxToDeg, validationPlan, validationReport, redoTargets, restoreCheck, headNeutralCheck,
    poseMoved, typicalStepPx, validationCsvHeader, validationCsvRow, samplesCsvHeader, sampleCsvRows,
    SMOOTHING_LEVELS, DEFAULT_SMOOTHING, WEBGAZER_RIDGE, smoothingLevel, ridgeLambda, ridgeWeights,
    HEAD_SENSITIVITY, DEFAULT_HEAD_SENSITIVITY, headSensitivityLevel, headSensitivityGain,
    stepHeadSensitivity, headSensitivityLabel,
  };
  NS.calibration = api;

  if (typeof module !== "undefined" && module.exports) module.exports = api;
})();
