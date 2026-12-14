// Tests for the steady gaze pointer (src/content/gaze-filter.js) — run with: npm test

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { FixationFilter, DEFAULTS } = require("../src/content/gaze-filter.js");

// Seeded noise, so the tests always see the same points.
function noise(seed = 3) {
  let s = seed;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  return () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
}
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };

/** Feed `n` noisy points around (x, y) at 30 fps; returns the outputs. */
function look(f, x, y, n, sigma, g, t0) {
  const out = [];
  for (let i = 0; i < n; i++) out.push({ ...f.push(x + g() * sigma, y + g() * sigma, t0.t), t: t0.t }), (t0.t += 33);
  return out;
}

test("eyes resting on one spot: the pointer holds still despite 50 px webcam noise", () => {
  const f = new FixationFilter(), g = noise(), t = { t: 0 };
  const out = look(f, 600, 400, 90, 50, g, t).slice(30);
  const steps = out.slice(1).map((p, i) => Math.hypot(p.x - out[i].x, p.y - out[i].y));
  assert.ok(median(steps) < 8, `median shake ${median(steps).toFixed(1)} px (raw would be ~80)`);
  for (const p of out) assert.ok(Math.hypot(p.x - 600, p.y - 400) < 60, "stays near where the eyes are");
});

test("a real eye movement is followed at once (after 3 agreeing points, ~0.1 s)", () => {
  const f = new FixationFilter(), g = noise(5), t = { t: 0 };
  look(f, 300, 300, 40, 30, g, t);
  const after = look(f, 1000, 500, 6, 30, g, t);
  const settled = after.findIndex((p) => Math.hypot(p.x - 1000, p.y - 500) < 60);
  assert.ok(settled >= 0 && settled <= 3, `settled after ${settled + 1} points`);
});

test("one wild point (a blink, a glint) does not move the pointer", () => {
  const f = new FixationFilter(), g = noise(9), t = { t: 0 };
  const before = look(f, 500, 500, 30, 20, g, t).at(-1);
  const spike = f.push(1300, 100, (t.t += 33));
  assert.ok(Math.hypot(spike.x - before.x, spike.y - before.y) < 15);
  const back = look(f, 500, 500, 3, 20, g, t).at(-1);
  assert.ok(Math.hypot(back.x - 500, back.y - 500) < 40);
});

test("a short hop to the next sidebar button (~140 px) is followed, not averaged away", () => {
  const f = new FixationFilter(), g = noise(11), t = { t: 0 };
  look(f, 1330, 300, 40, 25, g, t);
  const after = look(f, 1330, 440, 20, 25, g, t);
  const settled = after.findIndex((p) => Math.abs(p.y - 440) < 40);
  assert.ok(settled >= 0 && settled < 12, `reached the next button after ${settled + 1} points`);
});

test("the radius follows the camera's noise, within its limits", () => {
  const quiet = new FixationFilter(), loud = new FixationFilter();
  look(quiet, 500, 500, 60, 10, noise(1), { t: 0 });
  look(loud, 500, 500, 60, 120, noise(2), { t: 0 });
  assert.equal(quiet.radius, DEFAULTS.minRadius, "good light: tightest radius");
  assert.equal(loud.radius, DEFAULTS.maxRadius, "very noisy: loosest radius");
  assert.ok(loud.noise > 80 && loud.noise < 160, `noise estimate ${loud.noise?.toFixed(0)} for σ=120`);
});

test("after a pause in tracking, it starts afresh where the eyes are now", () => {
  const f = new FixationFilter(), g = noise(4), t = { t: 0 };
  look(f, 200, 200, 30, 20, g, t);
  t.t += 2000;
  const p = f.push(900, 600, t.t);
  assert.deepEqual([p.x, p.y], [900, 600]);
});

// --- Glide: the pointer slides to a new spot instead of teleporting -----------------
const { Glide } = require("../src/content/gaze-filter.js");

test("glide: a new spot is reached smoothly in about a quarter second, never in one jump", () => {
  const g = new Glide();
  g.setTarget(100, 100, 0);
  g.step(0);
  g.setTarget(700, 100, 10); // the eyes jumped 600 px
  const path = [];
  for (let t = 16; t <= 400; t += 16) path.push(g.step(t));
  const steps = path.map((p, i) => p.x - (i ? path[i - 1].x : 100));
  assert.ok(Math.max(...steps) < 600 * 0.5, `largest single-frame move ${Math.max(...steps).toFixed(0)} px of 600`);
  assert.ok(steps.every((d) => d >= 0), "moves one way only, no overshoot");
  const at100 = path.find((p, i) => (i + 1) * 16 >= 100);
  assert.ok(at100.x > 100 + 600 * 0.75, `most of the way after 0.1 s (${at100.x.toFixed(0)})`);
  const arrived = path.findIndex((p) => !p.moving);
  assert.ok(arrived > 0 && (arrived + 1) * 16 <= 300, `arrived after ${(arrived + 1) * 16} ms`);
  assert.equal(path.at(-1).x, 700);
});

test("glide: the first point, and the first after a pause, appear at once", () => {
  const g = new Glide();
  g.setTarget(300, 200, 1000);
  assert.deepEqual(g.step(1016), { x: 300, y: 200, moving: false });
  g.setTarget(900, 600, 3000); // 2 s later
  assert.deepEqual(g.step(3016), { x: 900, y: 600, moving: false });
});

test("glide: a late frame doesn't make it jump (step capped at ~2 frames)", () => {
  const g = new Glide();
  g.setTarget(0, 0, 0); g.step(0);
  g.setTarget(1000, 0, 5);
  const p = g.step(500); // half a second late
  assert.ok(p.x < 1000 * 0.6, `moved ${p.x.toFixed(0)} px, not all the way`);
});

test("glide: after resting on a spot, the next move still starts gently (no first-frame jump)", () => {
  const g = new Glide();
  g.setTarget(200, 300, 0);
  for (let t = 16; t < 200; t += 16) g.step(t); // at rest; the loop stops here
  g.setTarget(880, 300, 200); // 0.2 s at rest… then the eyes jump 680 px
  const first = g.step(210); // the next screen refresh, 10 ms later
  assert.ok(first.x - 200 < 680 * 0.3, `first frame moved ${Math.round(first.x - 200)} px of 680`);
});
