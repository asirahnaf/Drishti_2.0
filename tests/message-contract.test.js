// Contract test: every "drishti:*" message type a content script sends must be one
// the service worker handles. Guards against the bug where content.js sent
// MSG.TAB but its local MSG table had no TAB entry (type arrived as undefined).
// Run with: npm test

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

/** Parse `const MSG = { KEY: "drishti:x", ... }` from a source file. */
function msgTable(src) {
  const block = src.match(/const MSG = \{([\s\S]*?)\};/);
  assert.ok(block, "MSG table not found");
  return Object.fromEntries([...block[1].matchAll(/(\w+):\s*"(drishti:[\w-]+)"/g)].map((m) => [m[1], m[2]]));
}

const sw = read("src/background/service-worker.js");
const swMsg = msgTable(sw);
const handled = new Set(
  [...sw.matchAll(/case MSG\.(\w+):/g)].map((m) => swMsg[m[1]]).filter(Boolean)
);

test("content.js: every MSG.X it uses is defined in its MSG table", () => {
  const src = read("src/content/content.js");
  const table = msgTable(src);
  const used = new Set([...src.matchAll(/MSG\.(\w+)/g)].map((m) => m[1]));
  for (const key of used) assert.ok(key in table, `content.js uses MSG.${key} but its MSG table lacks it`);
});

test("content.js: every message type it can send is handled by the service worker", () => {
  const table = msgTable(read("src/content/content.js"));
  for (const [key, type] of Object.entries(table)) {
    assert.ok(handled.has(type), `content.js MSG.${key} = "${type}" has no case in service-worker.js`);
  }
});

test("frame.js: whoami message is handled by the service worker", () => {
  const src = read("src/gaze/frame.js");
  for (const [, type] of src.matchAll(/type:\s*"(drishti:[\w-]+)"/g)) {
    assert.ok(handled.has(type), `frame.js sends "${type}" but service-worker.js has no case for it`);
  }
});
