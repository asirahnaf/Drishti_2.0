// Tests for src/content/drift.js — run with: npm test

const { test } = require("node:test");
const assert = require("node:assert/strict");
const CAL = require("../src/content/calibration.js");
const D = require("../src/content/drift.js");

/** A touch-up dot whose mean gaze is offset from the target by (ox, oy). */
function dot(tx, ty, ox, oy, { n = 15, se = 8 } = {}) {
  return { target: { x: tx, y: ty }, stat: { n, meanX: tx + ox, meanY: ty + oy, sePx: se } };
}
const T = [[640, 200], [345, 520], [935, 520]];

test("all dots off the same way → apply the shift; held-out error is small", () => {
  const p = D.touchUpPlan(T.map(([x, y], i) => dot(x, y, 0 + [4, -3, 2][i], 120 + [5, -4, 1][i])), { distanceCm: 60 });
  assert.equal(p.status, "apply");
  assert.ok(Math.abs(p.shift.dy + 120.7) < 1, `shift ${JSON.stringify(p.shift)}`); // moves the gaze UP
  assert.ok(p.beforePx > 115 && p.afterPx < 15, `${p.beforePx} → ${p.afterPx}`);
});

test("held-out (leave-one-out) after-figure: a dot never grades its own correction", () => {
  // Errors 0, 0, 300 down: the mean shift would fit 2 dots perfectly, but each dot
  // judged with the OTHER two's shift is off by a lot → not shift-shaped.
  const p = D.touchUpPlan([dot(640, 200, 0, 0), dot(345, 520, 0, 0), dot(935, 520, 0, 300)], { distanceCm: 60 });
  assert.equal(p.beforePx, 100);
  assert.equal(p.afterPx, 200); // (150 + 150 + 300) / 3
  assert.equal(p.status, "recalibrate");
  assert.equal(p.reason, "not-a-shift");
});

test("errors in different directions (a scale error) can't be fixed by a shift → recalibrate", () => {
  const p = D.touchUpPlan([dot(640, 200, 0, -150), dot(345, 520, -150, 120), dot(935, 520, 150, 120)], { distanceCm: 60 });
  assert.equal(p.status, "recalibrate");
});

test("a huge shift still poor after correction → recalibrate (too far off)", () => {
  const p = D.touchUpPlan(T.map(([x, y], i) => dot(x, y, [250, -250, 0][i], 400)), { distanceCm: 60 });
  assert.equal(p.status, "recalibrate");
  assert.equal(p.reason, "too-far-off");
});

test("small, noisy offset → no change (not distinguishable from noise)", () => {
  const p = D.touchUpPlan(T.map(([x, y], i) => dot(x, y, [10, -6, 3][i], [8, -5, 9][i], { se: 30 })), { distanceCm: 60 });
  assert.equal(p.status, "no-change");
});

test("a dot with too few samples → incomplete, nothing applied", () => {
  const p = D.touchUpPlan([dot(640, 200, 0, 100), dot(345, 520, 0, 100, { n: CAL.MIN_DOT_SAMPLES - 1 }), dot(935, 520, 0, 100)]);
  assert.equal(p.status, "incomplete");
  assert.equal(p.shift, null);
  assert.equal(p.minDotN, CAL.MIN_DOT_SAMPLES - 1);
  assert.equal(D.touchUpPlan([dot(1, 1, 0, 0), { target: { x: 2, y: 2 }, stat: null }, dot(3, 3, 0, 0)]).status, "incomplete");
});

test("gazeBefore averages only the window before the click", () => {
  const buf = [{ x: 0, y: 0, t: 100 }, { x: 100, y: 100, t: 700 }, { x: 200, y: 300, t: 900 }, { x: 999, y: 999, t: 1200 }];
  assert.deepEqual(D.gazeBefore(buf, 1000, 400), { x: 150, y: 200, n: 2 });
  assert.equal(D.gazeBefore(buf, 1000, 150), null); // one sample is not enough
});

test("click drift: needs 5 clicks; a consistent shift past 'good' suggests a touch-up", () => {
  const cd = new D.ClickDrift();
  for (let i = 0; i < 4; i++) cd.add({ x: 500, y: 450 + i }, { x: 500, y: 300 }, "mouse", 1000);
  assert.equal(cd.summary({ now: 2000 }), null);
  cd.add({ x: 510, y: 445 }, { x: 500, y: 300 }, "dwell", 1000);
  const s = cd.summary({ now: 2000, distanceCm: 60 });
  assert.equal(s.n, 5);
  assert.equal(s.mouse, 4);
  assert.equal(s.dwell, 1);
  assert.ok(s.consistent);
  assert.ok(s.suggest, JSON.stringify(s)); // ~150 px ≈ 3.8° at 60 cm: past "good" (3°)
  assert.equal(D.directionArrow(s.shift.dx, s.shift.dy), "↓"); // gaze lands BELOW the target
});

test("click drift: scattered errors are not a drift; old clicks expire; big targets ignored", () => {
  const cd = new D.ClickDrift();
  const offs = [[150, 0], [-150, 0], [0, 150], [0, -150], [100, 100]];
  for (const [ox, oy] of offs) cd.add({ x: 500 + ox, y: 300 + oy }, { x: 500, y: 300 }, "mouse", 0);
  const s = cd.summary({ now: 1000, distanceCm: 60 });
  assert.equal(s.consistent, false);
  assert.equal(s.suggest, false);
  assert.equal(cd.summary({ now: D.CLICK_MAX_AGE_MS + 1 }), null);
  assert.equal(cd.add({ x: 1, y: 1 }, { x: 0, y: 0, w: D.CLICK_MAX_TARGET_PX + 1, h: 20 }, "mouse"), false);
});

test("bubble radius: largest measured figure, clamped; nothing measured → no bubble", () => {
  assert.equal(D.bubbleRadius({}), null);
  assert.equal(D.bubbleRadius({ validatedPx: 90, clickPx: 140.4 }), 140);
  assert.equal(D.bubbleRadius({ validatedPx: 5 }), 16);
  assert.equal(D.bubbleRadius({ validatedPx: 9000 }), 400);
});

test("click CSV row matches its header", () => {
  const row = D.clickCsvRow({ gaze: { x: 10.04, y: 20, n: 5 }, target: { x: 12, y: 30, w: 80, h: 24 }, source: "mouse", epoch: 3, offset: { dx: 0, dy: -40 } }, new Date("2026-12-03T10:00:00Z"));
  assert.equal(row.split(",").length, D.CLICK_CSV_COLUMNS.length);
  assert.equal(row, "2026-12-03T10:00:00.000Z,mouse,3,10,20,5,12,30,80,24,0,-40");
});
