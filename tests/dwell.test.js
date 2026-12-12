// Tests for the sticky-button choice in src/content/dwell.js — run with: npm test
//
// Gaze/head pointers jitter. Without stickiness, a pointer sitting on the border
// between two sidebar buttons flips between them and the dwell ring resets to 0
// on every flip, so neither button ever fires.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { chooseZone } = require("../src/content/dwell.js");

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

// --- Facial switch (plan item B): fireAt, setHold, "switch only" ---
function engine(opts = {}) {
  globalThis.requestAnimationFrame = () => 0;
  const { DwellEngine } = require("../src/content/dwell.js");
  const fired = [];
  const rect = (top) => ({ left: 900, right: 1000, top, bottom: top + 80 });
  const eng = new DwellEngine({ dwellMs: 750, cooldownMs: 400, onFire: (z, meta) => fired.push([z.id, meta?.via ?? "dwell"]), ...opts });
  eng.setZones([{ id: "a", getRect: () => rect(100) }, { id: "b", getRect: () => rect(180) }]);
  eng._running = true;
  eng.lastTickTime = 1000;
  return { eng, fired };
}

test("fireAt: fires the button at the aimed point at once, then cools down", () => {
  const { eng, fired } = engine();
  assert.equal(eng.fireAt(950, 225, { via: "blink", now: 2000 })?.id, "b");
  assert.deepEqual(fired, [["b", "blink"]]);
  assert.equal(eng.fireAt(950, 140, { via: "mouth", now: 2100 }), null, "cooldown");
  eng._tick(2500); // cooldown over
  assert.equal(eng.fireAt(950, 140, { via: "mouth", now: 2600 })?.id, "a");
  assert.equal(eng.fireAt(100, 140, { now: 4000 }), null, "far from the sidebar: no button");
  assert.equal(fired.length, 2);
});

test("setHold: no dwell timing during a gesture; external progress is shown instead", () => {
  const states = [];
  const { eng, fired } = engine({ onState: (s) => states.push(s) });
  eng.update(950, 140, "gaze");
  let t = 1000;
  for (let i = 0; i < 20; i++) eng._tick((t += 16)); // ~320 ms of dwell on A
  const before = eng.progress;
  eng.setHold(true); // blink: frozen
  for (let i = 0; i < 60; i++) eng._tick((t += 16)); // ~1 s: would have fired without the hold
  assert.deepEqual(fired, []);
  assert.equal(eng.progress, before);
  assert.equal(states.at(-1).zoneId, "a");
  eng.setHold(true, 0.4); // mouth build-up shown on the ring
  eng._tick((t += 16));
  assert.equal(states.at(-1).progress, 0.4);
  eng.setHold(false);
  for (let i = 0; i < 40; i++) eng._tick((t += 16));
  assert.deepEqual(fired, [["a", "dwell"]], "dwell resumes after the hold");
});

test("switch only: the ring fills to 'ready' but dwell never fires", () => {
  const { eng, fired } = engine();
  eng.dwellFires = false;
  eng.update(950, 140, "gaze");
  let t = 1000;
  for (let i = 0; i < 120; i++) eng._tick((t += 16)); // ~2 s
  assert.deepEqual(fired, []);
  assert.equal(eng.progress, 1);
  assert.equal(eng.fireAt(950, 140, { via: "blink", now: t })?.id, "a");
  assert.deepEqual(fired, [["a", "blink"]]);
});

test("switch only applies to the camera pointer: mouse dwell still fires", () => {
  const { eng, fired } = engine();
  eng.dwellFires = false;
  eng.update(950, 140, "mouse");
  let t = 1000;
  for (let i = 0; i < 60; i++) eng._tick((t += 16));
  assert.deepEqual(fired, [["a", "dwell"]]);
});
