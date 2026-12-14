// Tests for the sidebar's big dwell buttons (src/content/sidebar.js) — run with: npm test

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

// sidebar.js only touches the DOM when a Sidebar is constructed, so loading it in
// a bare sandbox is enough to read the exported button list.
function loadButtons() {
  const sandbox = { window: {} };
  sandbox.window.window = sandbox.window;
  vm.createContext(sandbox);
  const src = fs.readFileSync(path.join(__dirname, "../src/content/sidebar.js"), "utf8");
  vm.runInContext(src, sandbox);
  return JSON.parse(JSON.stringify(sandbox.window.Drishti.SIDEBAR_BUTTONS));
}

test("big buttons are Up, Links, Quick Talk, Down — all reachable by gaze dwell", () => {
  assert.deepEqual(loadButtons().map((b) => b.id), ["up", "links", "talk", "down"]);
});

test("no big button id starts with \"aac-\" or \"lnk-\" (those prefixes route a fire to a drawer tile)", () => {
  for (const b of loadButtons()) assert.ok(!b.id.startsWith("aac-") && !b.id.startsWith("lnk-"), b.id);
});

test("content.js handles a fire on every big button", () => {
  const content = fs.readFileSync(path.join(__dirname, "../src/content/content.js"), "utf8");
  const handler = content.slice(content.indexOf("function makeFireHandler"), content.indexOf("default:", content.indexOf("function makeFireHandler")));
  for (const b of loadButtons()) assert.match(handler, new RegExp(`case "${b.id}":`), `no fire case for "${b.id}"`);
});
