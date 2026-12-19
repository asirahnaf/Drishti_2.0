// Tests for src/content/calibration.js — run with: npm test

const { test } = require("node:test");
const assert = require("node:assert/strict");
const C = require("../src/content/calibration.js");

const pts = (list) => list.map(([x, y]) => ({ x, y }));

test("9 calibration dots and 5 validation dots, validation at different spots", () => {
  assert.equal(C.CALIB_POINTS.length, 9);
  assert.equal(C.VALIDATION_POINTS.length, 5);
  for (const v of C.VALIDATION_POINTS.slice(1)) {
    assert.ok(!C.CALIB_POINTS.some((c) => c.x === v.x && c.y === v.y), "validation must test unseen spots");
  }
});

test("samples fit WebGazer's data window with room for one redo round", () => {
  const used = C.CALIB_POINTS.length * C.SAMPLES_PER_POINT;
  assert.ok(used + C.MAX_REDO_POINTS * C.SAMPLES_PER_POINT <= C.DATA_WINDOW);
});

test("summarizeDot: offset of the mean and sample-to-sample precision", () => {
  const s = C.summarizeDot(pts([[110, 100], [90, 100], [110, 100], [90, 100]]), { x: 100, y: 130 });
  assert.equal(s.n, 4);
  assert.equal(s.accuracyPx, 30); // mean (100,100) is 30 px above the target
  assert.equal(s.precisionPx, 20); // every step moves 20 px
});

test("summarizeDot: too few samples → null", () => {
  assert.equal(C.summarizeDot(pts([[1, 1], [2, 2]]), { x: 0, y: 0 }), null);
});

test("pxToDeg uses viewing distance (≈1° per 40 px at 60 cm)", () => {
  assert.ok(Math.abs(C.pxToDeg(39.6, 60) - 1) < 0.02);
  assert.ok(C.pxToDeg(40, 30) > C.pxToDeg(40, 60), "closer → same px is a bigger angle");
});

test("validationReport: grades by degrees, flags bad dots, falls back to 60 cm", () => {
  const dot = (acc) => ({ n: 25, accuracyPx: acc, precisionPx: 20 });
  const good = C.validationReport([dot(40), dot(60), dot(50), dot(70), dot(30)], { distanceCm: 60 });
  assert.equal(good.grade, "good");
  assert.equal(good.accuracyPx, 50);
  assert.deepEqual(good.badDots, []);
  assert.equal(good.assumedDistance, false);

  const oneBad = C.validationReport([dot(40), dot(260), dot(50), dot(70), dot(30)], {});
  assert.deepEqual(oneBad.badDots, [1]);
  assert.equal(oneBad.distanceCm, 60);
  assert.equal(oneBad.assumedDistance, true);

  const missing = C.validationReport([dot(40), null, dot(50), dot(70), dot(30)], { distanceCm: 60 });
  assert.deepEqual(missing.badDots, [1], "a dot with no usable samples counts as bad");
});

test("redoTargets: nearest calibration dots to the bad validation spots, capped", () => {
  const r = C.redoTargets([1]); // validation dot top-left (0.3, 0.3)
  assert.ok(r.includes(5), "top-left calibration dot is redone");
  assert.ok(r.length <= C.MAX_REDO_POINTS);
  assert.ok(C.redoTargets([1, 2, 3, 4]).length <= C.MAX_REDO_POINTS);
  assert.deepEqual(C.redoTargets([]), []);
});

const geo = { innerW: 1280, innerH: 720, outerW: 1296, outerH: 860, screenX: 0, screenY: 0, dpr: 1.25 };
const saved = { version: C.STORE_VERSION, savedAt: 1_000_000, geometry: geo, samples: [{}] };

test("restoreCheck: same window, recent → ok with no scaling", () => {
  const r = C.restoreCheck(saved, { now: 1_000_000 + 60_000, geometry: geo });
  assert.equal(r.ok, true);
  assert.equal(r.scale, 1);
  assert.equal(r.ageMin, 1);
});

test("restoreCheck: rejects missing, old version, expired, moved window", () => {
  assert.equal(C.restoreCheck(null, { now: 0, geometry: geo }).reason, "none");
  assert.equal(C.restoreCheck({ ...saved, version: 0 }, { now: saved.savedAt, geometry: geo }).reason, "version");
  assert.equal(C.restoreCheck(saved, { now: saved.savedAt + C.MAX_AGE_MS + 1, geometry: geo }).reason, "expired");
  assert.equal(C.restoreCheck(saved, { now: saved.savedAt, geometry: { ...geo, screenX: 300 } }).reason, "window");
  assert.equal(C.restoreCheck(saved, { now: saved.savedAt, geometry: { ...geo, outerW: 900 } }).reason, "window");
});

test("restoreCheck: page zoom change → scale CSS coordinates instead of rejecting", () => {
  const r = C.restoreCheck(saved, { now: saved.savedAt, geometry: { ...geo, dpr: 1.5, innerW: 1067, innerH: 600 } });
  assert.equal(r.ok, true);
  assert.ok(Math.abs(r.scale - 1.25 / 1.5) < 1e-9);
});

test("headNeutralCheck: only age matters (head pose is camera-relative)", () => {
  const h = { version: C.STORE_VERSION, savedAt: 5000, yaw: 0.01, pitch: 0.4 };
  assert.equal(C.headNeutralCheck(h, 5000 + 1000).ok, true);
  assert.equal(C.headNeutralCheck(h, 5000 + C.MAX_AGE_MS + 1).reason, "expired");
  assert.equal(C.headNeutralCheck(null, 0).reason, "none");
});

test("poseMoved: pose/distance issues count, light and jitter do not", () => {
  assert.equal(C.poseMoved({ issues: [{ code: "dark" }, { code: "jitter" }] }), false);
  assert.equal(C.poseMoved({ issues: [{ code: "far" }] }), true);
  assert.equal(C.poseMoved({ issues: [{ code: "yaw" }] }), true);
});

// --- Provenance / liveness (audit fixes A3, B2, C1, C2) --------------------------------

const dot = (acc, n = 25) => ({ n, accuracyPx: acc, precisionPx: 20 });

test("report says how many dots were measured; < 4 of 5 → 'incomplete', never 'good'", () => {
  const full = C.validationReport([dot(40), dot(60), dot(50), dot(70), dot(30)], { distanceCm: 60 });
  assert.equal(full.measured, 5);
  assert.equal(full.total, 5);
  const one = C.validationReport([dot(40), null, null, null, null], { distanceCm: 60 });
  assert.equal(one.measured, 1);
  assert.equal(one.grade, "incomplete", "one good dot must not read as 'Accuracy good'");
  const four = C.validationReport([dot(40), null, dot(50), dot(70), dot(30)], { distanceCm: 60 });
  assert.equal(four.grade, "good");
});

test("report names where the distance came from and the px/cm it assumed", () => {
  assert.equal(C.validationReport([dot(40)], { distanceCm: 55 }).distanceSource, "iris");
  const r = C.validationReport([dot(40)], {});
  assert.equal(r.distanceSource, "assumed");
  assert.ok(Math.abs(r.pxPerCm - 96 / 2.54) < 1e-9);
});

test("validationPlan: centre first, the 4 outer dots shuffled and nudged per run", () => {
  const seq = (vals) => { let i = 0; return () => vals[i++ % vals.length]; };
  const a = C.validationPlan(seq([0.9, 0.1, 0.5, 0.3, 0.7, 0.2, 0.8, 0.4, 0.6, 0.05, 0.95, 0.35, 0.65]));
  const b = C.validationPlan(seq([0.1, 0.9, 0.3, 0.5, 0.2, 0.7, 0.4, 0.8, 0.05, 0.6, 0.35, 0.95, 0.65]));
  assert.equal(a.length, 5);
  assert.deepEqual(a[0], { x: 0.5, y: 0.5 });
  const base = C.VALIDATION_POINTS.slice(1);
  for (const p of a.slice(1)) {
    const near = base.find((q) => Math.abs(q.x - p.x) <= C.VALIDATION_JITTER + 1e-9 && Math.abs(q.y - p.y) <= C.VALIDATION_JITTER + 1e-9);
    assert.ok(near, `point ${JSON.stringify(p)} stays within ±${C.VALIDATION_JITTER} of a base spot`);
  }
  assert.notDeepEqual(a.slice(1), b.slice(1), "different runs → different order/positions");
});

test("redoTargets works on the run's actual (shuffled) points", () => {
  const pts = [{ x: 0.5, y: 0.5 }, { x: 0.72, y: 0.69 }, { x: 0.29, y: 0.31 }, { x: 0.7, y: 0.3 }, { x: 0.3, y: 0.7 }];
  assert.ok(C.redoTargets([2], pts).includes(5), "bad dot near top-left → redo top-left");
  assert.ok(C.redoTargets([1], pts).includes(8), "bad dot near bottom-right → redo bottom-right");
});

test("accuracy CSV row carries provenance and matches its header", () => {
  const rep = C.validationReport([dot(50, 31), null, dot(60, 29), dot(55, 30), dot(45, 28)], { distanceCm: 55 });
  const row = C.validationCsvRow(rep, {
    mode: "gaze", at: new Date("2026-12-01T10:00:00Z"), redone: false, kind: "check", runId: "r1",
    calibSource: { kind: "restored", id: 1764583200000, ageMin: 23 },
  });
  const cols = C.validationCsvHeader().split(",");
  const cells = row.split(",");
  assert.equal(cells.length, cols.length);
  const get = (k) => cells[cols.indexOf(k)];
  assert.equal(get("run_id"), "r1");
  assert.equal(get("kind"), "check");
  assert.equal(get("calib_source"), "restored");
  assert.equal(get("calib_id"), "1764583200000");
  assert.equal(get("calib_age_min"), "23");
  assert.equal(get("dots_measured"), "4");
  assert.equal(get("dot1_n"), "31");
  assert.equal(get("dot2_n"), "0");
  assert.equal(get("distance_source"), "iris");
});

test("raw samples CSV: one row per sample, tied to run and dot", () => {
  const raw = [{ target: { x: 640, y: 360 }, samples: [{ x: 650.123, y: 350, t: 12, seq: 101 }, { x: 651, y: 349, t: 45, seq: 102 }] }];
  const rows = C.sampleCsvRows("r1", raw, { viewportW: 1280, viewportH: 720 });
  assert.equal(rows.length, 2);
  const cols = C.samplesCsvHeader().split(",");
  assert.equal(rows[0].split(",").length, cols.length);
  assert.ok(rows[0].startsWith("r1,1,640,360,12,101,650.12,350,1280,720"));
});

test("degrees, grade and bad dots use the same (rounded) distance that is logged", () => {
  const r = C.validationReport([dot(118.9), dot(118.9), dot(118.9), dot(118.9), dot(118.9)], { distanceCm: 57.6 });
  assert.equal(r.distanceCm, 58);
  assert.equal(r.accuracyDeg, Math.round(C.pxToDeg(118.9, 58) * 10) / 10);
});

test("accuracy CSV logs any recenter offset applied to the pointer", () => {
  const rep = C.validationReport([dot(50)], { distanceCm: 60 });
  const cols = C.validationCsvHeader().split(",");
  const cells = C.validationCsvRow(rep, { kind: "check", runId: "r1", recenter: { dx: 12.345, dy: -3 } }).split(",");
  assert.equal(cells.length, cols.length);
  assert.equal(cells[cols.indexOf("recenter_dx")], "12.3");
  assert.equal(cells[cols.indexOf("recenter_dy")], "-3");
});

// --- Reliability: enough samples, and an honest ± on the average ---------------------

const cloud = (cx, cy, n, r, dtMs) =>
  Array.from({ length: n }, (_, i) => {
    const a = (i * 2 * Math.PI) / n; // samples spread evenly around their centre
    return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a), t: i * dtMs, seq: i };
  });

test("summarizeDot: spread around the mean, its standard error, and the sample rate", () => {
  const s = C.summarizeDot(cloud(500, 300, 20, 100, 50), { x: 500, y: 300 });
  // every sample is 100 px from the mean: sample SD = sqrt(20·100²/19)
  assert.equal(s.spreadPx, Math.round(Math.sqrt((20 * 100 * 100) / 19) * 10) / 10);
  assert.equal(s.sePx, Math.round((s.spreadPx / Math.sqrt(20)) * 10) / 10);
  assert.equal(s.rateHz, 20, "one sample every 50 ms");
  const noTime = C.summarizeDot(pts([[1, 1], [2, 2], [3, 3]]), { x: 0, y: 0 });
  assert.equal(noTime.rateHz, null, "no timestamps → rate unknown, not invented");
});

test("validationReport: ± uncertainty, fewest samples, tracker rate", () => {
  const dots = [0, 1, 2, 3, 4].map(() => C.summarizeDot(cloud(560, 300, 20, 40, 50), { x: 500, y: 300 }));
  const r = C.validationReport(dots, { distanceCm: 60 });
  const se = dots[0].sePx;
  assert.equal(r.uncertaintyPx, Math.round(((2 * Math.sqrt(5 * se * se)) / 5) * 10) / 10);
  assert.equal(r.uncertaintyDeg, Math.round(C.pxToDeg(r.uncertaintyPx, 60) * 10) / 10);
  assert.equal(r.reliableDots, 5);
  assert.equal(r.minDotN, 20);
  assert.equal(r.sampleHz, 20);
  assert.equal(r.grade, "good"); // 60 px at 60 cm ≈ 1.5°, ± well under 1°
});

test("few samples per dot → 'unreliable', never a grade (the 5 Hz case)", () => {
  // 5 samples per dot, tight and on target: the average looks great, but 5 samples
  // are not enough evidence for any grade.
  const dots = [0, 1, 2, 3, 4].map(() => C.summarizeDot(cloud(510, 300, 5, 10, 200), { x: 500, y: 300 }));
  const r = C.validationReport(dots, { distanceCm: 60 });
  assert.equal(r.reliableDots, 0);
  assert.equal(r.grade, "unreliable");
  assert.equal(r.indicativeGrade, "good", "what the average alone would have said is kept for the card");
});

test("enough samples but a huge scatter → 'unreliable' (± too wide to grade)", () => {
  // the user's real run: ~400 px scatter → ± several degrees
  const dots = [0, 1, 2, 3, 4].map(() => C.summarizeDot(cloud(650, 300, 10, 400, 100), { x: 500, y: 300 }));
  const r = C.validationReport(dots, { distanceCm: 56 });
  assert.equal(r.reliableDots, 5);
  assert.ok(r.uncertaintyDeg > C.MAX_UNCERTAINTY_DEG, `±${r.uncertaintyDeg}°`);
  assert.equal(r.grade, "unreliable");
});

test("'incomplete' still wins over 'unreliable' (too few dots measured at all)", () => {
  const few = C.summarizeDot(cloud(510, 300, 4, 10, 200), { x: 500, y: 300 });
  const r = C.validationReport([few, null, null, null, null], { distanceCm: 60 });
  assert.equal(r.grade, "incomplete");
  assert.equal(r.indicativeGrade, null);
});

test("collectDone: at least the minimum time, then until enough samples or the cap", () => {
  assert.equal(C.collectDone(30, C.VALIDATE_COLLECT_MS - 1), false, "never before the minimum time");
  assert.equal(C.collectDone(C.VALIDATE_TARGET_SAMPLES, C.VALIDATE_COLLECT_MS), true);
  assert.equal(C.collectDone(5, C.VALIDATE_COLLECT_MS + 500), false, "slow camera → keep collecting");
  assert.equal(C.collectDone(5, C.VALIDATE_MAX_COLLECT_MS), true, "…but never past the cap");
});

test("accuracy CSV logs the ±, reliable dots and sample rate", () => {
  const dots = [0, 1, 2, 3, 4].map(() => C.summarizeDot(cloud(560, 300, 20, 40, 50), { x: 500, y: 300 }));
  const rep = C.validationReport(dots, { distanceCm: 60 });
  const cols = C.validationCsvHeader().split(",");
  const cells = C.validationCsvRow(rep, { kind: "check", runId: "r1" }).split(",");
  assert.equal(cells.length, cols.length);
  assert.equal(cells[cols.indexOf("uncertainty_px")], String(rep.uncertaintyPx));
  assert.equal(cells[cols.indexOf("uncertainty_deg")], String(rep.uncertaintyDeg));
  assert.equal(cells[cols.indexOf("reliable_dots")], "5");
  assert.equal(cells[cols.indexOf("sample_hz")], "20");
});

test("a wide ± does not hide a clearly bad result (poor across the whole ± range)", () => {
  // ≈ 600 px off with ~100 px ± at 56 cm: about 15 ± 3°, poor either way
  const dots = [0, 1, 2, 3, 4].map(() => C.summarizeDot(cloud(1100, 300, 15, 400, 66), { x: 500, y: 300 }));
  const r = C.validationReport(dots, { distanceCm: 56 });
  assert.ok(r.uncertaintyDeg > C.MAX_UNCERTAINTY_DEG, `±${r.uncertaintyDeg}°`);
  assert.equal(r.grade, "poor");
});

// --- typicalStepPx: live pointer-noise estimate -----------------------------------

// Deterministic Gaussian noise (mulberry32 + Box-Muller) so the test never flakes.
function gaussSteps(n, sigma, seed = 7) {
  let a = seed;
  const rnd = () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const g = () => Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd());
  return Array.from({ length: n }, () => Math.hypot(sigma * g(), sigma * g()));
}
const rms = (s) => Math.sqrt(s.reduce((a, v) => a + v * v, 0) / s.length);

test("typicalStepPx: null below 10 steps, 1.2 × median otherwise", () => {
  assert.equal(C.typicalStepPx([1, 2, 3]), null);
  assert.equal(C.typicalStepPx(null), null);
  assert.equal(C.typicalStepPx([10, 10, 10, 10, 10, 20, 20, 20, 20, 20]), 18); // median 15
});

test("typicalStepPx: pure tracker noise reads the same as the old RMS (thresholds still valid)", () => {
  const steps = gaussSteps(4000, 40);
  const ratio = C.typicalStepPx(steps) / rms(steps);
  assert.ok(ratio > 0.95 && ratio < 1.05, `ratio ${ratio.toFixed(3)}`);
});

test("typicalStepPx: a few small eye hops barely move it, unlike the RMS", () => {
  const noise = gaussSteps(26, 40, 11);
  const withHops = noise.concat([115, 110, 118, 112]); // reading hops under the 120 px cut-off
  const rmsRise = rms(withHops) - rms(noise);
  const typRise = C.typicalStepPx(withHops) - C.typicalStepPx(noise);
  assert.ok(typRise < rmsRise / 2, `typical +${typRise.toFixed(1)} px vs RMS +${rmsRise.toFixed(1)} px`);
});

// --- Smoothing (plan item G) -------------------------------------------------------
test("smoothingLevel: known levels pass, anything else falls back to off", () => {
  for (const l of ["off", "low", "medium", "high"]) assert.equal(C.smoothingLevel(l), l);
  assert.equal(C.smoothingLevel("extreme"), "off");
  assert.equal(C.smoothingLevel(undefined), "off");
  assert.equal(C.smoothingLevel("toString"), "off"); // not an inherited property
});

test("ridgeLambda: off keeps WebGazer's 1e-5; levels scale with the data", () => {
  // 3 rows × 2 features: sum of squares = 100+400+900+1600+2500+3600 = 9100 → mean diagonal 4550
  const rows = [[10, 20], [30, 40], [50, 60]];
  assert.equal(C.ridgeLambda(rows, "off"), 1e-5);
  assert.ok(Math.abs(C.ridgeLambda(rows, "low") - 4.55) < 1e-9);
  assert.ok(Math.abs(C.ridgeLambda(rows, "medium") - 45.5) < 1e-9);
  assert.ok(Math.abs(C.ridgeLambda(rows, "high") - 455) < 1e-9);
  // Doubling every pixel value ×4s the diagonal, and λ with it: same relative smoothing.
  const twice = rows.map((r) => r.map((v) => 2 * v));
  assert.ok(Math.abs(C.ridgeLambda(twice, "medium") / C.ridgeLambda(rows, "medium") - 4) < 1e-9);
  // No calibration data yet → WebGazer's value, never NaN or 0.
  assert.equal(C.ridgeLambda([], "high"), 1e-5);
  assert.equal(C.ridgeLambda(null, "high"), 1e-5);
  assert.equal(C.ridgeLambda([[0, 0]], "high"), 1e-5);
});

test("ridgeLambda: realistic WebGazer scale (150 samples × 120 pixels) gives a non-trivial λ", () => {
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const rows = Array.from({ length: 150 }, () => Array.from({ length: 120 }, () => Math.floor(rand() * 256)));
  const medium = C.ridgeLambda(rows, "medium");
  // mean diagonal ≈ 150 × 255²/3 ≈ 3.2e6 → medium ≈ 3.2e4, i.e. ~10⁹ × WebGazer's 1e-5
  assert.ok(medium > 2e4 && medium < 5e4, `medium λ = ${medium}`);
});

// WebGazer's own solver, cut out of the vendored bundle: ridgeWeights must match it
// bit for bit, or caching the weights would change the predictions.
function webgazerRidge() {
  const src = require("node:fs").readFileSync(require.resolve("../src/vendor/webgazer.js"), "utf8");
  const matStart = src.indexOf("xW={transpose(");
  const matEnd = src.indexOf(",vW=xW", matStart);
  const ridgeStart = src.indexOf("IW.ridge=function(");
  const ridgeEnd = src.indexOf(",IW.setData=", ridgeStart);
  assert.ok(matStart > 0 && matEnd > matStart && ridgeStart > 0 && ridgeEnd > ridgeStart,
    "WebGazer's matrix code moved: re-check ridgeWeights against the new vendor file");
  // eslint-disable-next-line no-new-func
  return new Function(`const bW = null; const ${src.slice(matStart, matEnd)}; const vW = xW, IW = {};
    ${src.slice(ridgeStart, ridgeEnd)}; return IW.ridge;`)();
}

test("ridgeWeights: identical to WebGazer's ridge solve at every smoothing level", () => {
  const ridge = webgazerRidge();
  const _log = console.log; console.log = () => {}; // WebGazer logs on near-singular input
  try {
    let seed = 11;
    const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    // Realistic shape: 150 samples × 120 equalised eye pixels, targets in screen px.
    const rows = Array.from({ length: 150 }, () => Array.from({ length: 120 }, () => Math.floor(rand() * 256)));
    const xs = rows.map(() => [Math.floor(rand() * 1920)]);
    const ys = rows.map(() => [Math.floor(rand() * 1080)]);
    for (const level of ["off", "low", "medium", "high"]) {
      const lambda = C.ridgeLambda(rows, level);
      const [wx, wy] = C.ridgeWeights(rows, [xs, ys], lambda);
      assert.deepEqual(wx, ridge(xs, rows, lambda), `x weights, ${level}`);
      assert.deepEqual(wy, ridge(ys, rows, lambda), `y weights, ${level}`);
    }
    // Fewer samples than features (early in calibration), plain-number targets.
    const few = rows.slice(0, 20);
    const [w] = C.ridgeWeights(few, [xs.slice(0, 20).map((v) => v[0])], 1e-5);
    assert.deepEqual(w, ridge(xs.slice(0, 20), few, 1e-5));
  } finally {
    console.log = _log;
  }
});

test("ridgeWeights: solves a small exact system", () => {
  // X = I₂, λ = 1 → w = y / 2
  const [w] = C.ridgeWeights([[1, 0], [0, 1]], [[[4], [6]]], 1);
  assert.deepEqual(w, [2, 3]);
});

test("accuracy CSV: smoothing column after the original ones (old logs still parse)", () => {
  const rep = C.validationReport([dot(50, 31), dot(40, 30), dot(60, 29), dot(55, 30), dot(45, 28)], { distanceCm: 55 });
  const cols = C.validationCsvHeader().split(",");
  assert.equal(cols.indexOf("smoothing"), cols.indexOf("sample_hz") + 1);
  const cells = C.validationCsvRow(rep, { mode: "gaze", kind: "check", runId: "r2", smoothing: "medium" }).split(",");
  assert.equal(cells.length, cols.length);
  assert.equal(cells[cols.indexOf("smoothing")], "medium");
  assert.equal(C.validationCsvRow(rep, { mode: "gaze" }).split(",")[cols.indexOf("smoothing")], "");
});

// --- Head Motion sensitivity ------------------------------------------------------
{
  const C = require("../src/content/calibration.js");
  test("head sensitivity: five levels, normal = the original 1× tuning", () => {
    assert.deepEqual(C.HEAD_SENSITIVITY.map((h) => h.level), ["very-low", "low", "normal", "high", "very-high"]);
    assert.equal(C.headSensitivityGain("normal"), 1);
    const gains = C.HEAD_SENSITIVITY.map((h) => h.gain);
    assert.deepEqual([...gains].sort((a, b) => a - b), gains, "gain rises with sensitivity");
    for (const h of C.HEAD_SENSITIVITY) {
      // turn needed ≈ 12° / gain; the label's degrees must match the gain within 1°
      assert.ok(Math.abs(12 / h.gain - h.deg) <= 1, h.level);
    }
  });
  test("head sensitivity: unknown values fall back to normal", () => {
    for (const v of [undefined, null, "", "max", "HIGH", 3]) {
      assert.equal(C.headSensitivityLevel(v), "normal", String(v));
      assert.equal(C.headSensitivityGain(v), 1);
    }
  });
  test("head sensitivity: steps one level and stops at the ends", () => {
    assert.equal(C.stepHeadSensitivity("normal", 1), "high");
    assert.equal(C.stepHeadSensitivity("normal", -1), "low");
    assert.equal(C.stepHeadSensitivity("very-high", 1), "very-high");
    assert.equal(C.stepHeadSensitivity("very-low", -1), "very-low");
    assert.equal(C.stepHeadSensitivity(undefined, 1), "high", "unknown counts as normal");
    assert.equal(C.headSensitivityLabel("very-high"), "Very high");
  });
}

// --- Bottom of the screen unreachable (18 Dec): the blink test refused every frame on
// the bottom calibration dots for some people (looking down lowers the lids, from a
// camera above the screen the eyes look half closed), so the model never learned there.
test("blink test: from the person's own open eyes, not one fixed line", () => {
  // Nothing measured yet → the old fixed values.
  assert.equal(C.blinkThreshold(null, false), 0.125);
  assert.equal(C.blinkThreshold(null, true), 0.06);
  // Narrow eyes (open 0.20): looking down at 0.11 used to count as a blink; now it doesn't.
  assert.ok(0.11 >= C.blinkThreshold(0.2, false));
  // A real blink (lids nearly touching) is still refused, strict and relaxed.
  assert.ok(0.03 < C.blinkThreshold(0.2, false));
  assert.ok(0.03 < C.blinkThreshold(0.2, true));
  // Wide eyes never get a stricter line than before.
  assert.equal(C.blinkThreshold(0.5, false), 0.125);
  assert.equal(C.blinkThreshold(0.5, true), 0.06);
  // Relaxed (after a few seconds on a dot) only refuses nearly closed eyes.
  assert.ok(C.blinkThreshold(0.3, true) < C.blinkThreshold(0.3, false));
});

test("median ignores non-numbers", () => {
  assert.equal(C.median([0.3, NaN, 0.1, 0.2]), 0.2);
  assert.equal(C.median([0.1, 0.2, 0.3, 0.4]), 0.25);
  assert.equal(C.median([]), null);
});

test("calibration dots short of samples are found and named by screen area", () => {
  const counts = [12, 12, 0, 12, 12, 12, 12, 3, 5]; // the bottom row (dots 3, 8, 9) starved
  const low = C.lowSampleDots(counts);
  assert.deepEqual(low, [2, 7, 8]);
  assert.equal(C.missedAreaText(low), "the bottom of the screen");
  assert.equal(C.calibDotArea(7), "bottom-left");
  assert.equal(C.calibDotArea(0), "centre");
  assert.equal(C.missedAreaText([5]), "the top of the screen");
  assert.equal(C.missedAreaText([0, 6]), "the centre and top-right areas");
  assert.deepEqual(C.lowSampleDots([12, 12, 12, 12, 12, 12, 12, 12, 12]), []);
});

test("accuracy CSV: calibration dot counts, short dots and open-eye ratio at the end", () => {
  const rep = C.validationReport([dot(50, 31), dot(40, 30), dot(60, 29), dot(55, 30), dot(45, 28)], { distanceCm: 55 });
  const cols = C.validationCsvHeader().split(",");
  assert.deepEqual(cols.slice(-3), ["calib_dot_n", "calib_low_dots", "open_eye_ratio"]);
  const cells = C.validationCsvRow(rep, { mode: "gaze", kind: "calibration", calibDots: [12, 12, 0, 12, 12, 12, 12, 3, 5], lowDots: [2, 7, 8], openEyeRatio: 0.21234 }).split(",");
  assert.equal(cells.length, cols.length);
  assert.equal(cells[cols.indexOf("calib_dot_n")], "12 12 0 12 12 12 12 3 5");
  assert.equal(cells[cols.indexOf("calib_low_dots")], "3 8 9");
  assert.equal(cells[cols.indexOf("open_eye_ratio")], "0.212");
  const plain = C.validationCsvRow(rep, { mode: "gaze", kind: "check" }).split(",");
  assert.equal(plain.length, cols.length);
  assert.equal(plain[cols.indexOf("calib_dot_n")], "");
});
