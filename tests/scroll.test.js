// Tests for "scroll the part you were looking at" (src/content/scroll.js) — run with: npm test

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { canScroll, findScroller, biggest } = require("../src/content/scroll.js");

const box = (scrollTop, scrollHeight, clientHeight) => ({ scrollTop, scrollHeight, clientHeight });

test("a panel scrolls only if it is a scroll box with room left in that direction", () => {
  assert.equal(canScroll(box(0, 2000, 600), "auto", 1), true);
  assert.equal(canScroll(box(0, 2000, 600), "auto", -1), false, "already at the top");
  assert.equal(canScroll(box(1400, 2000, 600), "scroll", 1), false, "already at the bottom");
  assert.equal(canScroll(box(700, 2000, 600), "overlay", -1), true);
  assert.equal(canScroll(box(0, 2000, 600), "hidden", 1), false, "overflow hidden is not for scrolling");
  assert.equal(canScroll(box(0, 2000, 600), "visible", 1), false);
  assert.equal(canScroll(box(0, 603, 600), "auto", 1), false, "a few px of overflow don't count");
  assert.equal(canScroll(box(0, 900, 20), "auto", 1), false, "tiny boxes (a one-line field) don't count");
});

// A fake DOM: chat list (scrolls) > message > text span, inside body.
function fakeTree() {
  const doc = {};
  const mk = (name, parent, metrics = box(0, 100, 100), overflowY = "visible") => ({ name, nodeType: 1, parentElement: parent, ownerDocument: doc, overflowY, ...metrics });
  doc.documentElement = mk("html", null);
  doc.body = mk("body", doc.documentElement);
  const app = mk("app", doc.body, box(0, 800, 800), "hidden");
  const chats = mk("chats", app, box(300, 5000, 700), "auto");
  const msg = mk("msg", chats);
  const span = mk("span", msg);
  return { doc, app, chats, msg, span };
}
const styleOf = (n) => ({ overflowY: n.overflowY });

test("Up / Down move the panel under the last point you looked at", () => {
  const t = fakeTree();
  assert.equal(findScroller(t.span, 1, styleOf), t.chats);
  assert.equal(findScroller(t.span, -1, styleOf), t.chats);
});

test("no scrolling panel above that point → null (the window's job)", () => {
  const t = fakeTree();
  t.chats.overflowY = "visible";
  assert.equal(findScroller(t.span, 1, styleOf), null);
});

test("fallback: the biggest visible panel that can still move", () => {
  assert.equal(biggest([{ el: "a", area: 500, able: true }, { el: "b", area: 9000, able: false }, { el: "c", area: 4000, able: true }]), "c");
  assert.equal(biggest([{ el: "a", area: 0, able: true }]), null, "off-screen panels don't count");
  assert.equal(biggest([]), null);
});

// --- Step size: reversing halves it, so no target can be jumped over forever ------
const { nextStep, STEP } = require("../src/content/scroll.js");

test("a press moves 80%; reversing halves the step; same direction keeps it", () => {
  const W = {};
  let s = nextStep(null, 1, 0, W);
  assert.equal(s.frac, 0.8);
  s = nextStep(s, 1, 1000, W);
  assert.equal(s.frac, 0.8, "down, down: full steps");
  s = nextStep(s, -1, 2000, W);
  assert.equal(s.frac, 0.4, "overshot, up: half");
  s = nextStep(s, -1, 3000, W);
  assert.equal(s.frac, 0.4, "up again: stays half");
  s = nextStep(s, 1, 4000, W);
  assert.equal(s.frac, 0.2);
  for (let i = 0; i < 6; i++) s = nextStep(s, i % 2 ? 1 : -1, 5000 + i * 500, W);
  assert.equal(s.frac, STEP.min, "never below 10%");
});

test("after a 5 s pause, or on another panel, the step is full again", () => {
  const W = {}, P = {};
  const half = nextStep(nextStep(null, 1, 0, W), -1, 1000, W);
  assert.equal(nextStep(half, -1, 1000 + STEP.resetMs + 1, W).frac, 0.8);
  assert.equal(nextStep(half, 1, 1500, P).frac, 0.8);
});

test("the study's trap is escaped: a target one full step jumps over comes into view", () => {
  // Window 928 px, 132 px bar on top, 120 px box: fully visible only for box top in
  // [132, 808]. Fixed 742 px steps swapped the box top between 130 and 872 forever.
  const h = 928, visible = (top) => top >= 132 && top + 120 <= h;
  let top = 872, s = null, t = 0, presses = 0;
  while (!visible(top) && presses < 10) {
    const dir = top > 808 ? 1 : -1; // box below the screen → Down, above → Up
    s = nextStep(s, dir, (t += 1500), "win");
    top -= dir * Math.round(s.frac * h);
    presses++;
  }
  assert.ok(visible(top), `box top ${top} after ${presses} presses`);
  assert.ok(presses <= 3, `took ${presses} presses`);
});
