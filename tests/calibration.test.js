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
