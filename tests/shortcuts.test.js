// Tests for src/content/shortcuts.js — run with: npm test
//
// Also guards the docs: the README shortcut table must list exactly the shortcuts
// in the code, and content.js must give every shortcut an action.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { SHORTCUTS, matchShortcut } = require("../src/content/shortcuts.js");

const keys = SHORTCUTS.map((s) => s.key).sort();
const press = (code, extra = {}) => ({ altKey: true, code, key: code.replace(/^Key/, "").toLowerCase(), ...extra });

test("Alt + letter fires its shortcut", () => {
  for (const k of keys) assert.equal(matchShortcut(press(`Key${k}`)), k);
});

test("works on any keyboard layout: the physical key counts, not the character", () => {
  assert.equal(matchShortcut({ altKey: true, code: "KeyV", key: "ব" }), "V"); // Bengali layout
  assert.equal(matchShortcut({ altKey: true, code: "KeyV", key: "√" }), "V"); // macOS Option+V
});

test("AltGr (Ctrl+Alt), Shift, Meta and key-repeat never fire", () => {
  assert.equal(matchShortcut(press("KeyA", { ctrlKey: true })), null); // AltGr+A types "ą" in Polish
  assert.equal(matchShortcut(press("KeyV", { shiftKey: true })), null);
  assert.equal(matchShortcut(press("KeyV", { metaKey: true })), null);
  assert.equal(matchShortcut(press("KeyV", { repeat: true })), null);
});

test("plain letters, other Alt keys and junk are not shortcuts", () => {
  assert.equal(matchShortcut({ altKey: false, code: "KeyV", key: "v" }), null);
  assert.equal(matchShortcut(press("KeyZ")), null);
  assert.equal(matchShortcut(press("Digit1")), null);
  assert.equal(matchShortcut(null), null);
});

test("falls back to e.key when e.code is missing (synthetic events)", () => {
  assert.equal(matchShortcut({ altKey: true, key: "L" }), "L");
});

test("README shortcut table lists exactly the shortcuts in shortcuts.js", () => {
  const readme = fs.readFileSync(path.join(__dirname, "../README.md"), "utf8");
  const documented = [...readme.matchAll(/^\|\s*`Alt \+ ([A-Z])`\s*\|/gm)].map((m) => m[1]).sort();
  assert.deepEqual(documented, keys, "update the README's Keyboard Shortcuts table to match src/content/shortcuts.js");
});

test("content.js gives every shortcut an action, and registers no unknown key", () => {
  const src = fs.readFileSync(path.join(__dirname, "../src/content/content.js"), "utf8");
  const registered = [...src.matchAll(/onShortcut\("([A-Z])"/g)].map((m) => m[1]).sort();
  assert.deepEqual(registered, keys);
  assert.equal((src.match(/addEventListener\("keydown"/g) || []).length, 1, "keyboard shortcuts go through the one listener");
});
