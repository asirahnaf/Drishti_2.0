// Tests for the sticky-button choice in src/content/dwell.js — run with: npm test
//
// Gaze/head pointers jitter. Without stickiness, a pointer sitting on the border
// between two sidebar buttons flips between them and the dwell ring resets to 0
// on every flip, so neither button ever fires.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { chooseZone, DwellEngine, DWELL_RANGE, clampDwellMs } = require("../src/content/dwell.js");

const A = { id: "a" }, B = { id: "b" };
const H = 80; // button height
const cands = (dA, dB) => [{ zone: A, distY: dA, height: H }, { zone: B, distY: dB, height: H }];

test("no current zone → nearest wins immediately", () => {
  const r = chooseZone(cands(30, 10), null, null, 0);
  assert.equal(r.zone, B);
  assert.equal(r.challenger, null);
});

test("current zone keeps the lock while the other is only slightly nearer", () => {
  // B is 10 px nearer, less than 25% of a button height (20 px)
  const r = chooseZone(cands(45, 35), "a", null, 0);
  assert.equal(r.zone, A);
  assert.equal(r.challenger, null);
});

test("a clearly nearer zone must win for 150 ms before taking over", () => {
  let r = chooseZone(cands(60, 10), "a", null, 1000);
  assert.equal(r.zone, A, "first frame: still A");
  assert.deepEqual(r.challenger, { id: "b", since: 1000 });
  r = chooseZone(cands(60, 10), "a", r.challenger, 1100);
  assert.equal(r.zone, A, "100 ms: still A");
  r = chooseZone(cands(60, 10), "a", r.challenger, 1160);
  assert.equal(r.zone, B, "after 150 ms: B");
  assert.equal(r.challenger, null);
});

test("a one-frame flicker does not reset the hold", () => {
  let r = chooseZone(cands(60, 10), "a", null, 1000);
  r = chooseZone(cands(20, 30), "a", r.challenger, 1050); // back on A
  assert.equal(r.zone, A);
  assert.equal(r.challenger, null, "challenge cancelled");
});

test("leaving every zone → null", () => {
  assert.equal(chooseZone([], "a", null, 0).zone, null);
});

test("current zone no longer a candidate → nearest", () => {
  const r = chooseZone([{ zone: B, distY: 50, height: H }], "a", null, 0);
  assert.equal(r.zone, B);
});

test("while a nearer button is challenging, the held button's ring does not keep filling", () => {
  globalThis.requestAnimationFrame = () => 0;
  const { DwellEngine } = require("../src/content/dwell.js");
  const fired = [];
  const rect = (top) => ({ left: 900, right: 1000, top, bottom: top + 80 });
  const eng = new DwellEngine({ dwellMs: 750, onFire: (z) => fired.push(z.id) });
  eng.setZones([{ id: "a", getRect: () => rect(100) }, { id: "b", getRect: () => rect(180) }]);
  eng._running = true;
  let t = 1000;
  eng.lastTickTime = t;
  eng.update(950, 140, "gaze"); // on A
  for (let i = 0; i < 20; i++) eng._tick((t += 16)); // ~320 ms on A
  const pA = eng.progress;
  eng.update(950, 225, "gaze"); // clearly on B now (challenge pending)
  eng._tick((t += 16));
  eng._tick((t += 16));
  assert.ok(eng.progress <= pA + 1e-9, `A must not keep filling while B challenges (was ${pA}, now ${eng.progress})`);
  assert.deepEqual(fired, []);
});

test("a long stall between frames cannot fire a button in one step", () => {
  globalThis.requestAnimationFrame = () => 0;
  const { DwellEngine } = require("../src/content/dwell.js");
  const fired = [];
  const eng = new DwellEngine({ dwellMs: 750, onFire: (z) => fired.push(z.id) });
  eng.setZones([{ id: "a", getRect: () => ({ left: 900, right: 1000, top: 100, bottom: 180 }) }]);
  eng._running = true;
  eng.lastTickTime = 1000;
  eng.update(950, 140, "gaze");
  eng._tick(1016);
  eng._tick(5000); // tab was hidden for 4 s
  assert.deepEqual(fired, [], "a paused tab resuming must not count the pause as dwell time");
});

// --- Adjustable dwell time (settings slider / voice "dwell slower|faster") -------

test("clampDwellMs keeps values inside 0.5–2.0 s and rounds to 10 ms", () => {
  assert.equal(clampDwellMs(750), 750);
  assert.equal(clampDwellMs("1200"), 1200); // slider values arrive as strings
  assert.equal(clampDwellMs(100), DWELL_RANGE.min);
  assert.equal(clampDwellMs(99999), DWELL_RANGE.max);
  assert.equal(clampDwellMs(1234), 1230);
});

test("clampDwellMs: junk falls back to the 750 ms default", () => {
  for (const v of [undefined, null, "", "abc", NaN, Infinity]) assert.equal(clampDwellMs(v), 750, String(v));
});

test("DwellEngine clamps its starting time and setDwellMs changes it live", () => {
  const d = new DwellEngine({ dwellMs: 50 });
  assert.equal(d.dwellMs, DWELL_RANGE.min);
  d.progress = 0.4; // a dwell already under way
  assert.equal(d.setDwellMs(1500), 1500);
  assert.equal(d.dwellMs, 1500);
  assert.equal(d.progress, 0.4, "progress so far is kept; it just continues at the new speed");
  assert.equal(d.setDwellMs(5000), DWELL_RANGE.max);
});
