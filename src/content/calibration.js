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
  const VALIDATE_SETTLE_MS = 500;
  const VALIDATE_COLLECT_MS = 1000;
  const HEAD_VALIDATE_SETTLE_MS = 1200; // head mode: time to steer the pointer onto the dot

  const STORE_VERSION = 1;
  const MAX_AGE_MS = 6 * 60 * 60 * 1000; // lighting/posture drift: recalibrate after 6 h
  const WINDOW_TOLERANCE_PX = 30;

  const PX_PER_CM = 96 / 2.54; // CSS reference pixel (approximate on scaled displays)
  const DEFAULT_DISTANCE_CM = 60;
  const GRADE_DEG = { good: 3, fair: 5 }; // typical webcam trackers: 3–5°
  const MIN_VALID_DOTS = 4; // fewer measured dots → "incomplete", never a grade
  const VALIDATION_JITTER = 0.03; // per-run random nudge of the outer validation dots

  const round1 = (v) => Math.round(v * 10) / 10;

  /** One validation dot: offset of the mean gaze from the target + jitter (RMS step). */
  function summarizeDot(samples, target) {
    const s = (samples || []).filter((p) => Number.isFinite(p?.x) && Number.isFinite(p?.y));
    if (s.length < 3) return null;
    const mx = s.reduce((a, p) => a + p.x, 0) / s.length;
    const my = s.reduce((a, p) => a + p.y, 0) / s.length;
    let sq = 0;
    for (let i = 1; i < s.length; i++) sq += (s[i].x - s[i - 1].x) ** 2 + (s[i].y - s[i - 1].y) ** 2;
    return {
      n: s.length,
      meanX: round1(mx),
      meanY: round1(my),
      accuracyPx: round1(Math.hypot(mx - target.x, my - target.y)),
      precisionPx: round1(Math.sqrt(sq / (s.length - 1))),
    };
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
    const grade = valid.length < Math.min(MIN_VALID_DOTS, dots.length) || accDeg == null ? "incomplete"
      : accDeg <= GRADE_DEG.good ? "good" : accDeg <= GRADE_DEG.fair ? "fair" : "poor";
    return {
      grade,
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
  // drishti-accuracy-*.csv: one row per validation run, with where it came from.
  // drishti-samples-*.csv: every raw gaze sample behind those numbers, so
  // tools/recompute-accuracy.js can recompute each figure independently.
  const DOT_COLS = (suffix) => [1, 2, 3, 4, 5].map((i) => `dot${i}_${suffix}`);
  const VALIDATION_CSV_COLUMNS = [
    "time", "run_id", "kind", "mode", "calib_source", "calib_id", "calib_age_min",
    "grade", "dots_measured", "accuracy_px", "precision_px", "accuracy_deg", "precision_deg",
    "distance_cm", "distance_source", "px_per_cm", "bad_dots", "redone", "recenter_dx", "recenter_dy",
    ...DOT_COLS("px"), ...DOT_COLS("n"),
  ];
  function validationCsvHeader() {
    return VALIDATION_CSV_COLUMNS.join(",");
  }
  /**
   * @param {object} o
   * @param {string} o.kind "calibration" | "calibration-pre-redo" | "check"
   * @param {{kind:string, id?:number, ageMin?:number}} [o.calibSource] fresh | restored | none
   */
  function validationCsvRow(rep, { mode, at = new Date(), redone = false, kind = "", runId = "", calibSource = null, recenter = null } = {}) {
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

  const api = {
    CALIB_POINTS, VALIDATION_POINTS, DATA_WINDOW, SAMPLES_PER_POINT, MAX_REDO_POINTS,
    SETTLE_MS, STRICT_MS, VALIDATE_SETTLE_MS, VALIDATE_COLLECT_MS, HEAD_VALIDATE_SETTLE_MS,
    STORE_VERSION, MAX_AGE_MS, PX_PER_CM, DEFAULT_DISTANCE_CM, GRADE_DEG, MIN_VALID_DOTS, VALIDATION_JITTER,
    summarizeDot, pxToDeg, validationPlan, validationReport, redoTargets, restoreCheck, headNeutralCheck,
    poseMoved, validationCsvHeader, validationCsvRow, samplesCsvHeader, sampleCsvRows,
  };
  NS.calibration = api;

  if (typeof module !== "undefined" && module.exports) module.exports = api;
})();
