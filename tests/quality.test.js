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

test("worst issue comes first", () => {
  const r = assessQuality({ ...good, luma: 40, roll: base.roll + 9 });
  assert.equal(r.issues[0].code, "dark"); // poor beats fair
  assert.equal(r.level, "poor");
});

test("missing optional readings don't produce issues", () => {
  const r = assessQuality({ ...good, luma: null, precisionPx: null });
  assert.equal(r.level, "good");
  assert.equal(r.meters.light, null);
});
