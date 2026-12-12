// Tests for src/content/facial-switch.js (plan item B) — run with: npm test
//
// A long blink or a held open mouth is a "select now" switch. Natural blinks,
// resting the eyes, talking and brief mouth movements must never fire.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const FS = require("../src/content/facial-switch.js");

const OPEN = 0.3, SHUT = 0.05; // eye aspect ratios
const REST = 0.02, WIDE = 0.7; // mouth ratios

/** Feed frames at `hz`: each step { ms, ear?, earA?, earB?, mar? } holds for ms. */
function run(det, steps, { hz = 30, t0 = 0, speechAt = [] } = {}) {
  const dt = 1000 / hz;
  const events = [];
  let t = t0;
  for (const s of steps) {
    const end = t + s.ms;
    for (; t < end; t += dt) {
      for (const at of speechAt) if (Math.abs(at - t) < dt / 2) det.noteSpeech(t);
      const earA = s.earA ?? s.ear ?? OPEN, earB = s.earB ?? s.ear ?? OPEN;
      for (const e of det.update({ t, earA, earB, mar: s.mar ?? REST })) events.push({ ...e, t });
    }
  }
  return { events, t };
}
const fires = (r) => r.events.filter((e) => e.type === "fire");
const types = (r) => r.events.map((e) => e.type);
function detector(on = { blink: true, mouth: true }) {
  const det = FS.createDetector();
  det.setEnabled(on);
  return det;
}
const warm = { ms: 1000 }; // eyes open, mouth closed: learns the personal levels

test("ratios: eye and mouth aspect ratios from FaceMesh landmarks", () => {
  const p = Array.from({ length: 478 }, () => [0, 0]);
  Object.assign(p, {
    33: [0, 0], 133: [30, 0], 159: [15, -4.5], 145: [15, 4.5], // eye A: 9 / 30 = 0.3
    263: [100, 0], 362: [70, 0], 386: [85, -1], 374: [85, 1],  // eye B: 2 / 30 ≈ 0.067
    61: [30, 60], 291: [70, 60], 13: [50, 55], 14: [50, 75],   // mouth: 20 / 40 = 0.5
  });
  const r = FS.ratios(p);
  assert.ok(Math.abs(r.earA - 0.3) < 1e-9);
  assert.ok(Math.abs(r.earB - 2 / 30) < 1e-9);
  assert.ok(Math.abs(r.mar - 0.5) < 1e-9);
  assert.equal(FS.ratios(null), null);
  assert.equal(FS.ratios(p.slice(0, 100)), null);
});

test("long blink (0.8 s) fires once, on reopening", () => {
  const r = run(detector(), [warm, { ms: 800, ear: SHUT }, { ms: 300 }]);
  const f = fires(r);
  assert.equal(f.length, 1);
  assert.equal(f[0].kind, "blink");
  assert.ok(f[0].heldMs >= 600 && f[0].heldMs <= 900, `held ${f[0].heldMs}`);
  assert.deepEqual(types(r).filter((x) => x.startsWith("blink") || x === "fire"),
    ["blink-start", "blink-armed", "fire", "blink-end"]);
});

test("natural blinks (0.1–0.4 s) never fire, but are reported start → end", () => {
  const r = run(detector(), [warm, { ms: 150, ear: SHUT }, { ms: 500 }, { ms: 400, ear: SHUT }, { ms: 500 }]);
  assert.equal(fires(r).length, 0);
  assert.deepEqual(types(r), ["blink-start", "blink-end", "blink-start", "blink-end"]);
});

test("resting the eyes (> 2 s) never fires: cancelled while still closed", () => {
  const r = run(detector(), [warm, { ms: 3000, ear: SHUT }, { ms: 300 }]);
  assert.equal(fires(r).length, 0);
  assert.ok(types(r).includes("blink-cancel"));
  assert.equal(types(r).at(-1), "blink-end");
});

test("one eye closed (wink, droopy lid) is not a blink", () => {
  const r = run(detector(), [warm, { ms: 900, earA: SHUT, earB: OPEN }, { ms: 300 }]);
  assert.equal(r.events.length, 0);
});

test("works at 5 Hz: needs the minimum time AND at least 2 closed frames", () => {
  const ok = run(detector(), [warm, { ms: 800, ear: SHUT }, { ms: 400 }], { hz: 5 });
  assert.equal(fires(ok).length, 1, "4 closed frames, 0.8 s");
  // A 0.25 s closure seen in a single 5 Hz frame is never a long blink.
  const one = run(detector(), [warm, { ms: 200, ear: SHUT }, { ms: 400 }], { hz: 5 });
  assert.equal(fires(one).length, 0);
});

test("per-person threshold: narrow eyes (open ≈ 0.16) still count as open", () => {
  // Fixed 0.15 would call 0.14 "closed"; half of this user's open level (0.08) does not.
  const det = detector();
  const r = run(det, [{ ms: 2000, ear: 0.16 }, { ms: 900, ear: 0.14 }, { ms: 300, ear: 0.16 }]);
  assert.equal(r.events.length, 0);
  const r2 = run(det, [{ ms: 900, ear: 0.04 }, { ms: 300, ear: 0.16 }], { t0: r.t });
  assert.equal(fires(r2).length, 1);
});

test("held open mouth (0.6 s) fires once with progress first; stays latched until closed", () => {
  const r = run(detector(), [warm, { ms: 1500, mar: WIDE }, { ms: 300 }]);
  const f = fires(r);
  assert.equal(f.length, 1);
  assert.equal(f[0].kind, "mouth");
  const prog = r.events.filter((e) => e.type === "mouth-progress");
  assert.ok(prog.length >= 3 && prog.every((e, i) => i === 0 || e.progress >= prog[i - 1].progress));
  assert.ok(prog.at(-1).progress < 1, "the fire itself is the 100 % moment");
  // after the fire, the still-open mouth shows no more progress
  assert.ok(!r.events.some((e) => e.type === "mouth-progress" && e.t > f[0].t));
  assert.ok(types(r).indexOf("mouth-end") > types(r).indexOf("fire"));
});

test("brief mouth openings (talking, 0.3 s) never fire", () => {
  const r = run(detector(), [warm, { ms: 300, mar: WIDE }, { ms: 200 }, { ms: 300, mar: WIDE }, { ms: 300 }]);
  assert.equal(fires(r).length, 0);
});

test("speech detected during the opening blocks the mouth switch", () => {
  const r = run(detector(), [warm, { ms: 1500, mar: WIDE }, { ms: 300 }], { speechAt: [1300] });
  assert.equal(fires(r).length, 0);
  assert.equal(types(r).at(-1), "mouth-end");
});

test("a slightly open resting mouth (0.2) raises the bar: only a wide opening counts", () => {
  const det = detector();
  const r = run(det, [{ ms: 2000, mar: 0.2 }, { ms: 1000, mar: 0.45 }, { ms: 300, mar: 0.2 }]);
  assert.equal(fires(r).length, 0, "0.45 is below rest + 0.3");
  const r2 = run(det, [{ ms: 1000, mar: 0.6 }, { ms: 300, mar: 0.2 }], { t0: r.t });
  assert.equal(fires(r2).length, 1);
});

test("cooldown: no second fire within 1 s of the first", () => {
  const r = run(detector(), [warm, { ms: 800, ear: SHUT }, { ms: 100 }, { ms: 700, mar: WIDE }, { ms: 300 }]);
  assert.equal(fires(r).length, 1, "the mouth opening starts right after the blink fire");
});

test("only the enabled switches act; disabled → no events at all", () => {
  const steps = [warm, { ms: 800, ear: SHUT }, { ms: 1200 }, { ms: 900, mar: WIDE }, { ms: 300 }];
  assert.equal(run(detector({ blink: false, mouth: false }), steps).events.length, 0);
  assert.deepEqual(fires(run(detector({ blink: true, mouth: false }), steps)).map((f) => f.kind), ["blink"]);
  assert.deepEqual(fires(run(detector({ blink: false, mouth: true }), steps)).map((f) => f.kind), ["mouth"]);
});

test("face lost mid-blink or mid-mouth: closed out without a fire", () => {
  const det = detector();
  let r = run(det, [warm, { ms: 500, ear: SHUT }]);
  let ev = det.update({ t: r.t, earA: null, earB: null, mar: null });
  assert.deepEqual(ev.map((e) => e.type), ["blink-end"]);
  assert.equal(ev[0].fired, false);
  r = run(det, [{ ms: 1000 }, { ms: 400, mar: WIDE }], { t0: r.t + 100 });
  ev = det.update({ t: r.t, earA: null, earB: null, mar: null });
  assert.deepEqual(ev.map((e) => e.type), ["mouth-end"]);
});

test("switching a trigger off mid-gesture closes it out", () => {
  const det = detector();
  const r = run(det, [warm, { ms: 500, ear: SHUT }, { ms: 0 }]);
  const ev = det.setEnabled({ blink: false, mouth: true });
  assert.deepEqual(ev.map((e) => e.type), ["blink-end"]);
  assert.equal(run(det, [{ ms: 500, ear: SHUT }, { ms: 300 }], { t0: r.t }).events.length, 0);
});

test("settings: enabled() and dwell firing rule (never leave the user with no way to select)", () => {
  assert.deepEqual(FS.switchConfig({}), { blink: false, mouth: false, dwellFires: true });
  assert.deepEqual(FS.switchConfig({ switchBlink: true }), { blink: true, mouth: false, dwellFires: true });
  assert.deepEqual(FS.switchConfig({ switchBlink: true, switchOnly: true }), { blink: true, mouth: false, dwellFires: false });
  // "switch only" with every switch off would leave nothing that selects: dwell stays on
  assert.deepEqual(FS.switchConfig({ switchOnly: true }), { blink: false, mouth: false, dwellFires: true });
});
