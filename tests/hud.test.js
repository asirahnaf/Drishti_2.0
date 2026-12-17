// Tests for when the tracking panel (src/content/hud.js) opens — run with: npm test
// The panel lives in a shadow root, so these drive its open/close logic on a
// stand-in for the page elements.

const { test } = require("node:test");
const assert = require("node:assert/strict");
globalThis.window = globalThis.window || {};
const { TrackingHud } = require("../src/content/hud.js");

function fakeHud() {
  const cls = () => { const s = new Set(); return { toggle: (c, on) => (on ? s.add(c) : s.delete(c)), has: (c) => s.has(c) }; };
  const h = Object.create(TrackingHud.prototype);
  Object.assign(h, { pinned: false, hidden: false, expanded: false, badSince: 0, goodSince: 0, level: null,
    el: { hud: { classList: cls() }, pin: { setAttribute() {}, textContent: "" } } });
  return h;
}
const bad = (h, t) => { h.level = "fair"; h.badSince = h.badSince || t; h.goodSince = 0; h._applyExpanded(t); };

test("a problem that lasts 1.5 s opens the ONE-LINE note, not the full card", () => {
  const h = fakeHud();
  bad(h, 1000);
  assert.equal(h.expanded, false, "not at once");
  bad(h, 2600);
  assert.equal(h.expanded, true);
  assert.ok(h.el.hud.classList.has("compact"), "automatic = compact");
  assert.equal(h.el.pin.textContent, "Details");
});

test("pinned (Alt+H / show tracking / Details) = the full card", () => {
  const h = fakeHud();
  h.setPinned(true);
  assert.ok(h.expanded && !h.el.hud.classList.has("compact"));
  assert.equal(h.el.pin.textContent, "Unpin");
});

test("\"hide tracking\" keeps even the note closed until \"show tracking\"", () => {
  const h = fakeHud();
  h.setPinned(true);
  h.setHidden(true);
  assert.equal(h.pinned, false, "hiding unpins");
  bad(h, 1000); bad(h, 5000);
  assert.equal(h.expanded, false, "a long problem doesn't open it");
  h.setPinned(true);
  assert.equal(h.hidden, false, "showing clears hide");
  assert.equal(h.expanded, true);
});

test("turning tracking off resets the problem timer, so the next session waits 1.5 s again", () => {
  const h = fakeHud();
  h.el.hud.classList.remove = () => {};
  h.visible = true;
  bad(h, 1000); bad(h, 3000);
  assert.equal(h.expanded, true);
  h.setVisible(false);
  assert.deepEqual([h.level, h.badSince, h.goodSince, h.expanded], [null, 0, 0, false]);
});
