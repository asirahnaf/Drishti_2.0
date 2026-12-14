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
