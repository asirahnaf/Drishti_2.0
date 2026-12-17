// Tests for src/content/quality.js — run with: npm test

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { assessQuality } = require("../src/content/quality.js");

const base = { yaw: 0.02, pitch: 0.45, roll: 1, scale: 0.09 };
const good = { faceFound: true, yaw: 0.02, pitch: 0.45, roll: 1, scale: 0.09, luma: 140, precisionPx: 25, baseline: base };
const codes = (r) => r.issues.map((i) => i.code);

test("calibrated pose, good light, steady → good", () => {
  const r = assessQuality(good);
  assert.equal(r.level, "good");
  assert.equal(r.top, "Tracking good");
  assert.equal(r.deltas.zoom, 1);
  assert.ok(r.meters.pose > 0.9 && r.meters.light > 0.9);
});

test("no face → poor with a clear message", () => {
  const r = assessQuality({ faceFound: false });
  assert.equal(r.level, "poor");
  assert.deepEqual(codes(r), ["no-face"]);
});

test("head turned (image-right) → fair, hint to turn right", () => {
  const r = assessQuality({ ...good, yaw: base.yaw + 0.1 });
  assert.equal(r.level, "fair");
  assert.equal(r.issues[0].text, "Turn your head slightly right");
});

test("head turned far the other way → poor, hint to turn left", () => {
  const r = assessQuality({ ...good, yaw: base.yaw - 0.2 });
  assert.equal(r.level, "poor");
  assert.equal(r.issues[0].text, "Turn your head slightly left");
});

test("head tipped down → lift chin", () => {
  const r = assessQuality({ ...good, pitch: base.pitch + 0.08 });
  assert.deepEqual(codes(r), ["pitch"]);
  assert.match(r.top, /Lift your chin/);
});

test("head rolled 10° → straighten", () => {
  const r = assessQuality({ ...good, roll: base.roll + 10 });
  assert.deepEqual(codes(r), ["roll"]);
});

test("leaned in (face 30% bigger) → move back; leaned away → move closer", () => {
  assert.match(assessQuality({ ...good, scale: base.scale * 1.3 }).top, /Move back/);
  const far = assessQuality({ ...good, scale: base.scale * 0.6 });
  assert.equal(far.level, "poor");
  assert.match(far.top, /Move closer/);
});

test("no baseline yet: only absolute checks (far away, light, jitter)", () => {
  const r = assessQuality({ ...good, baseline: null, yaw: 0.5, scale: 0.04 });
  assert.equal(r.deltas, null);
  assert.deepEqual(codes(r), ["far"]); // a big yaw is ignored without a baseline
  assert.equal(r.level, "poor");
});

test("lighting: dark → poor, dim → fair, glare → fair", () => {
  assert.equal(assessQuality({ ...good, luma: 40 }).level, "poor");
  assert.equal(assessQuality({ ...good, luma: 70 }).level, "fair");
  assert.match(assessQuality({ ...good, luma: 230 }).top, /Too bright/);
});

test("jittery pointer → steadiness issue", () => {
  const r = assessQuality({ ...good, precisionPx: 160 });
  assert.equal(r.level, "poor");
  assert.deepEqual(codes(r), ["jitter"]);
  assert.equal(r.meters.steady, 0);
});

test("noisy pointer advice is about light and distance, never \"keep your head still\"", () => {
  const noisy = { ...good, precisionPx: 90 };
  assert.equal(assessQuality({ ...noisy, luma: 95 }).issues.find((i) => i.code === "jitter").text, "Pointer is noisy — add light on your face");
  assert.equal(assessQuality({ ...noisy, distanceCm: 75 }).top, "Pointer is noisy — sit a little closer");
  assert.equal(assessQuality({ ...noisy, distanceCm: 54 }).top, "Pointer is noisy — more light or sitting closer usually helps");
  assert.equal(assessQuality(noisy).top, "Pointer is noisy — more light or sitting closer usually helps");
  assert.doesNotMatch(assessQuality(noisy).top, /head/i);
});

test("worst issue comes first", () => {
  const r = assessQuality({ ...good, luma: 40, roll: base.roll + 9 });
  assert.equal(r.issues[0].code, "dark"); // poor beats fair
  assert.equal(r.level, "poor");
});

test("slow tracker → fair below 15 Hz, poor below 8 Hz", () => {
  assert.equal(assessQuality({ ...good, hz: 29 }).level, "good");
  assert.equal(assessQuality({ ...good, hz: 12 }).issues[0].code, "slow");
  assert.equal(assessQuality({ ...good, hz: 6 }).level, "poor");
});

test("blinks are ignored; one eye hidden >1 s → fair; both closed >1.5 s → poor", () => {
  assert.equal(assessQuality({ ...good, eyeClosedMs: [300, 280] }).level, "good"); // a blink
  const one = assessQuality({ ...good, eyeClosedMs: [0, 1200] });
  assert.deepEqual(codes(one), ["one-eye"]);
  assert.deepEqual(one.info.eyes, [true, false]);
  assert.equal(assessQuality({ ...good, eyeClosedMs: [1600, 1700] }).level, "poor");
});

test("info passes through hz and ≈cm", () => {
  const r = assessQuality({ ...good, hz: 28, distanceCm: 57, eyeClosedMs: [0, 0] });
  assert.deepEqual(r.info, { hz: 28, distanceCm: 57, eyes: [true, true] });
});

test("CSV row matches the header and quotes safely", () => {
  const { csvRow, csvHeader, CSV_COLUMNS } = require("../src/content/quality.js");
  const raw = { ...good, hz: 28, distanceCm: 57, eyeClosedMs: [0, 1200], mode: "gaze", calibrating: false };
  const row = csvRow(raw, assessQuality(raw), new Date("2026-12-01T10:00:00Z"));
  assert.equal(csvHeader().split(",").length, CSV_COLUMNS.length);
  assert.equal(row.split(",").length, CSV_COLUMNS.length);
  assert.ok(row.startsWith("2026-12-01T10:00:00.000Z,gaze,fair,one-eye,1,"));
});

test("CSV row has the raw values needed to recompute HUD readings, plus their reference", () => {
  const { csvRow, CSV_COLUMNS } = require("../src/content/quality.js");
  const raw = { ...good, mode: "gaze", seq: 4321, frameMs: 98765.4, irisPx: 21.4, videoW: 1280, baselineSource: "restored", baselineAt: 1764583200000 };
  const cells = csvRow(raw, assessQuality(raw), new Date("2026-12-01T10:00:00Z")).split(",");
  const get = (k) => cells[CSV_COLUMNS.indexOf(k)];
  assert.equal(get("seq"), "4321");
  assert.equal(get("raw_yaw"), String(good.yaw));
  assert.equal(get("baseline_scale"), String(base.scale));
  assert.equal(get("baseline_source"), "restored");
  assert.equal(get("baseline_at"), "1764583200000");
  assert.equal(get("iris_px"), "21.4");
  assert.equal(get("video_w"), "1280");
});

test("missing optional readings don't produce issues", () => {
  const r = assessQuality({ ...good, luma: null, precisionPx: null });
  assert.equal(r.level, "good");
  assert.equal(r.meters.light, null);
});

test("CSV row logs where each frame's time goes (camera fps, loop rate, model costs)", () => {
  const { csvRow, CSV_COLUMNS } = require("../src/content/quality.js");
  const raw = {
    ...good, mode: "gaze", camFps: 30, loopHz: 61, meshMs: 18.25, predictMs: 4.71,
    gestureMsPerS: 120, audioMsPerS: 35, longTaskMsPerS: 0, maxGapMs: 212,
  };
  const cells = csvRow(raw, assessQuality(raw), new Date("2026-12-01T10:00:00Z")).split(",");
  const get = (k) => cells[CSV_COLUMNS.indexOf(k)];
  assert.equal(cells.length, CSV_COLUMNS.length);
  assert.equal(get("cam_fps"), "30");
  assert.equal(get("loop_hz"), "61");
  assert.equal(get("mesh_ms"), "18.3");
  assert.equal(get("predict_ms"), "4.7");
  assert.equal(get("gesture_ms_per_s"), "120");
  assert.equal(get("audio_ms_per_s"), "35");
  assert.equal(get("longtask_ms_per_s"), "0");
  assert.equal(get("max_gap_ms"), "212");
  const blank = csvRow({ ...good }, assessQuality(good)).split(",");
  assert.equal(blank[CSV_COLUMNS.indexOf("mesh_ms")], "", "not measured → empty, never 0");
});

test("tracking log: smoothing level and ridge λ come after the older columns (old logs still parse)", () => {
  const { csvRow, CSV_COLUMNS } = require("../src/content/quality.js");
  assert.deepEqual(CSV_COLUMNS.slice(-5, -3), ["smoothing", "ridge_lambda"]);
  const cells = csvRow({ mode: "gaze", faceFound: true, smoothing: "medium", ridgeLambda: 32145.678 }, null).split(",");
  assert.equal(cells.length, CSV_COLUMNS.length);
  assert.equal(cells[CSV_COLUMNS.indexOf("smoothing")], "medium");
  assert.equal(cells[CSV_COLUMNS.indexOf("ridge_lambda")], "32100");
  const blank = csvRow({ mode: "head" }, null).split(",");
  assert.equal(blank[CSV_COLUMNS.indexOf("ridge_lambda")], "");
});

test("tracking log: steady pointer columns at the end (shake after the fixation filter)", () => {
  const { csvRow, CSV_COLUMNS } = require("../src/content/quality.js");
  assert.deepEqual(CSV_COLUMNS.slice(-3), ["steady_px", "fix_radius_px", "noise_sigma_px"]);
  const cells = csvRow({ mode: "gaze", precisionPx: 78.4, steadyPx: 3.46, fixRadiusPx: 141.2, noiseSigmaPx: 50.43 }, null).split(",");
  assert.equal(cells.length, CSV_COLUMNS.length);
  assert.deepEqual(cells.slice(-3), ["3.5", "141", "50.4"]);
  assert.deepEqual(csvRow({ mode: "head" }, null).split(",").slice(-3), ["", "", ""], "head mode: blank");
});

test("eye mode: \"noisy\" is graded on the FILTERED pointer, so raw webcam shake alone doesn't open the card", () => {
  const eye = { ...good, precisionPx: 160 }; // raw eye signal: always this shaky on a webcam
  assert.equal(assessQuality({ ...eye, steadyPx: 4 }).level, "good", "filter holds it steady → no warning");
  assert.equal(assessQuality({ ...eye, steadyPx: 4 }).meters.steady > 0.8, true);
  assert.deepEqual(codes(assessQuality({ ...eye, steadyPx: 20 })), ["jitter"]);
  assert.equal(assessQuality({ ...eye, steadyPx: 20 }).level, "fair");
  assert.equal(assessQuality({ ...eye, steadyPx: 40 }).level, "poor");
  assert.equal(assessQuality({ ...good, precisionPx: 160 }).level, "poor", "head mode (no steadyPx): raw figure as before");
});

test("eye mode before the filtered figure exists (mouse in use): raw shake is not graded", () => {
  const r = assessQuality({ ...good, mode: "gaze", precisionPx: 160 });
  assert.equal(r.level, "good");
  assert.equal(r.meters.steady, null);
  assert.equal(assessQuality({ ...good, mode: "head", precisionPx: 160 }).level, "poor", "head mode: graded as before");
});
