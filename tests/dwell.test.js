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

test("clampDwellMs: junk falls back to the 1 s default", () => {
  assert.equal(DWELL_RANGE.def, 1000, "default is 1 s (testers found 0.75 s too fast)");
  for (const v of [undefined, null, "", "abc", NaN, Infinity]) assert.equal(clampDwellMs(v), 1000, String(v));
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

// --- Slower zones (Tara start page tiles) and the 1 s default --------------------
const { zoneDwellMs, dwellDefaultPatch } = require("../src/content/dwell.js");

test("a zone can ask to be slower: dwellScale × the user's time, capped", () => {
  assert.equal(zoneDwellMs({}, 1000), 1000, "sidebar buttons: the user's time");
  assert.equal(zoneDwellMs({ dwellScale: 2 }, 1000), 2000);
  assert.equal(zoneDwellMs({ dwellScale: 2, maxDwellMs: 3000 }, 2000), 3000, "never more than the cap");
  assert.equal(zoneDwellMs({ dwellScale: 2 }, 600), 1200, "follows the user's own setting");
});

/** Run the engine with the pointer resting on zone `z` for `ms`; returns fire times. */
function rest(z, ms, dwellMs = 1000) {
  globalThis.requestAnimationFrame = () => 0;
  const fired = [];
  const eng = new DwellEngine({ dwellMs, onFire: () => fired.push(t) });
  eng.setZones([{ id: "tile", getRect: () => ({ left: 100, right: 500, top: 100, bottom: 300 }), ...z }]);
  eng._running = true;
  let t = 1000;
  eng.lastTickTime = t;
  eng.update(300, 200, "gaze");
  for (; t < 1000 + ms; ) eng._tick((t += 16));
  return fired.map((f) => f - 1000);
}

test("start page tile: twice the dwell time, and the ring waits until the pointer rests", () => {
  const tile = { dwellScale: 2, maxDwellMs: 3000, startDelayMs: 350 };
  assert.deepEqual(rest(tile, 2200), [], "not yet after 2.2 s (needs 0.35 s rest + 2 s)");
  const f = rest(tile, 2600);
  assert.equal(f.length, 1);
  assert.ok(f[0] >= 2350 && f[0] <= 2420, `fired at ${f[0]} ms`);
  const side = rest({}, 1200);
  assert.ok(side.length === 1 && side[0] <= 1020, `sidebar button still fires after 1 s (${side[0]} ms)`);
});

test("1 s default: people who never chose a dwell time move from 0.75 s once; choices are kept", () => {
  assert.deepEqual(dwellDefaultPatch({ dwellMs: 750 }), { dwellDefault: 1000, dwellMs: 1000 });
  assert.deepEqual(dwellDefaultPatch({}), { dwellDefault: 1000, dwellMs: 1000 });
  assert.deepEqual(dwellDefaultPatch({ dwellMs: 750, dwellChosen: true }), { dwellDefault: 1000 }, "chose 0.75 s: kept");
  assert.deepEqual(dwellDefaultPatch({ dwellMs: 1500 }), { dwellDefault: 1000 }, "a different time: kept");
  assert.equal(dwellDefaultPatch({ dwellMs: 750, dwellDefault: 1000 }), null, "only once");
});

// --- Exact zones (start page tiles, Resume): their own box only, and they beat the band
function gazeEngine(zones) {
  globalThis.requestAnimationFrame = () => 0;
  const eng = new DwellEngine({ dwellMs: 1000 });
  eng.setZones(zones);
  eng.source = "gaze";
  return eng;
}
const band = (id, top) => ({ id, getRect: () => ({ left: 800, right: 1000, top, bottom: top + 150, rawRect: { left: 920, right: 1000, top, bottom: top + 150 } }) });

test("start tile: looking above or below it (the clock, the tip line) is not on the tile", () => {
  const tile = { id: "start-search", exact: true, getRect: () => ({ left: 100, right: 700, top: 300, bottom: 400 }) };
  const eng = gazeEngine([tile]);
  assert.equal(eng._zoneAt(400, 350)?.id, "start-search");
  assert.equal(eng._zoneAt(400, 310 - 40), null, "40 px above: the clock");
  assert.equal(eng._zoneAt(400, 500), null, "below: the tip line");
  assert.equal(eng._zoneAt(400, 290)?.id, "start-search", "within the 16 px margin");
});

test("a start tile under the sidebar's wide band wins over the band; outside tiles the band still works", () => {
  const tile = { id: "start-site-2", exact: true, getRect: () => ({ left: 600, right: 850, top: 300, bottom: 420 }) };
  const eng = gazeEngine([tile, band("up", 100), band("down", 400)]);
  assert.equal(eng._zoneAt(820, 360)?.id, "start-site-2", "on the tile: the tile");
  assert.equal(eng._zoneAt(900, 470)?.id, "down", "in the band, off any tile: the sidebar");
});

test("Resume (exact) counts only on its real button, not the sidebar's wide band", () => {
  const resume = { ...band("mnu-resume", 200), exact: true, pad: 0 };
  const eng = gazeEngine([resume]);
  assert.equal(eng._zoneAt(850, 250), null, "watching something in the right third: no Resume");
  assert.equal(eng._zoneAt(950, 250)?.id, "mnu-resume");
});

test("cancel() drops a ring in progress", () => {
  const eng = gazeEngine([band("down", 400)]);
  eng._running = true; eng.lastTickTime = 1000;
  eng.update(950, 450, "gaze");
  let t = 1000; for (let i = 0; i < 20; i++) eng._tick((t += 16));
  assert.ok(eng.progress > 0.2);
  eng.cancel();
  assert.equal(eng.progress, 0);
  assert.equal(eng.zoneId, null);
});
