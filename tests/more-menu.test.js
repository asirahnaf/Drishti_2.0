// Tests for the sidebar's More drawer (src/content/more-menu.js) — run with: npm test

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { menuTiles } = require("../src/content/more-menu.js");

const ids = (s) => menuTiles(s).map((t) => t.id);

test("the drawer: Back, Next tab, Close tab, Caregiver, Pause, Voice, mode, Close", () => {
  assert.deepEqual(ids({}), ["mnu-back", "mnu-next-tab", "mnu-close-tab", "mnu-caregiver", "mnu-pause", "mnu-voice", "mnu-mode", "mnu-close"]);
});

test("Exit full screen comes first, and only while something is full screen", () => {
  assert.equal(ids({ fullscreen: true })[0], "mnu-exit-fs");
  assert.ok(!ids({ fullscreen: false }).includes("mnu-exit-fs"));
});

test("paused: one tile only, Resume — nothing else can fire by accident", () => {
  assert.deepEqual(ids({ paused: true, fullscreen: true }), ["mnu-resume"]);
});

test("Voice and mode tiles say what they will switch TO", () => {
  const label = (s, id) => menuTiles(s).find((t) => t.id === id).label;
  assert.equal(label({ voiceOn: true }, "mnu-voice"), "Voice off");
  assert.equal(label({ voiceOn: false }, "mnu-voice"), "Voice on");
  assert.equal(label({ mode: "head" }, "mnu-mode"), "Eye mode");
  assert.equal(label({ mode: "gaze" }, "mnu-mode"), "Head mode");
});

test("every tile id is handled by MoreMenu.fire, and content.js routes the mnu- prefix", () => {
  const src = fs.readFileSync(path.join(__dirname, "../src/content/more-menu.js"), "utf8");
  const all = new Set([...ids({ fullscreen: true }), ...ids({ paused: true })]);
  for (const id of all) assert.ok(src.includes(`case "${id}"`), id);
  const content = fs.readFileSync(path.join(__dirname, "../src/content/content.js"), "utf8");
  assert.ok(content.includes('zone.id.startsWith("mnu-")'));
});

test("Resume is hard to fire by accident: its own button only, rest first, twice the dwell", () => {
  const [r] = menuTiles({ paused: true });
  assert.equal(r.id, "mnu-resume");
  assert.deepEqual([r.exact, r.pad, r.startDelayMs, r.dwellScale], [true, 0, 500, 2]);
});
