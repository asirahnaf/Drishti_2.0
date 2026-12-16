// Tests for Tara's start page (src/start/start.js, start.html) — run with: npm test

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const S = require("../src/start/start.js");

const root = path.join(__dirname, "..");

test("greeting follows the time of day", () => {
  assert.equal(S.greeting(6), "Good morning");
  assert.equal(S.greeting(11), "Good morning");
  assert.equal(S.greeting(12), "Good afternoon");
  assert.equal(S.greeting(16), "Good afternoon");
  assert.equal(S.greeting(17), "Good evening");
  assert.equal(S.greeting(2), "Good evening");
});

test("web addresses: https added when missing; only http(s) can be opened", () => {
  assert.equal(S.cleanUrl("youtube.com"), "https://youtube.com/");
  assert.equal(S.cleanUrl(" https://www.bbc.com/news "), "https://www.bbc.com/news");
  assert.equal(S.cleanUrl("http://example.org"), "http://example.org/");
  for (const bad of ["javascript:alert(1)", "file:///C:/x", "chrome://settings", "data:text/html,hi", "", "not a site", "hello"]) {
    assert.equal(S.cleanUrl(bad), null, bad);
  }
});

test("tile names: the given name (trimmed, max 24), else the site's host", () => {
  assert.equal(S.siteName("  My   news ", "https://x.com/"), "My news");
  assert.equal(S.siteName("", "https://www.prothomalo.com/"), "prothomalo.com");
  assert.equal(S.siteName("x".repeat(40), "https://x.com/").length, 24);
});

test("saved tiles: invalid ones dropped, at most 6; nothing valid → the usual six", () => {
  assert.deepEqual(S.normalizeSites(undefined).map((s) => s.name), ["YouTube", "Google", "Wikipedia", "WhatsApp", "Facebook", "News"]);
  assert.equal(S.normalizeSites([{ url: "javascript:alert(1)" }]).length, 6, "falls back to defaults");
  const many = Array.from({ length: 9 }, (_, i) => ({ name: `S${i}`, url: `site${i}.com` }));
  assert.equal(S.normalizeSites(many).length, 6);
  const out = S.normalizeSites([{ name: "", url: "bbc.com" }, { name: "Bad", url: "file:///x" }, { name: "Mail", url: "https://mail.google.com" }]);
  assert.deepEqual(out, [{ name: "bbc.com", url: "https://bbc.com/" }, { name: "Mail", url: "https://mail.google.com/" }]);
  assert.notEqual(S.normalizeSites(null)[0], S.DEFAULT_SITES[0], "defaults are copied, never shared");
});

test("tiles: Search first, then the sites, then Quick Talk and Calibrate; ids use the start- prefix", () => {
  const tiles = S.tileList(S.normalizeSites(null));
  assert.equal(tiles.length, 9);
  assert.deepEqual([tiles[0].kind, tiles[7].kind, tiles[8].kind], ["search", "talk", "calibrate"]);
  for (const t of tiles) assert.match(t.id, /^start-/);
  assert.equal(new Set(tiles.map((t) => t.id)).size, tiles.length, "ids are unique");
});

test("start.html loads exactly Tara's content scripts, in manifest order, with start.js before content.js", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
  const html = fs.readFileSync(path.join(root, "src/start/start.html"), "utf8");
  const loaded = [...html.matchAll(/<script src="([^"]+)"/g)].map((m) => path.posix.normalize(`src/start/${m[1]}`));
  const expected = [...manifest.content_scripts[0].js];
  expected.splice(expected.indexOf("src/content/content.js"), 0, "src/start/start.js");
  assert.deepEqual(loaded, expected);
  assert.equal(manifest.chrome_url_overrides?.newtab, "src/start/start.html");
  assert.ok(manifest.permissions.includes("favicon"), "site icons come from the browser's favicon cache");
});

test("page text never goes in as HTML (site names are typed by a carer)", () => {
  const src = fs.readFileSync(path.join(root, "src/start/start.js"), "utf8");
  assert.ok(!/innerHTML|insertAdjacentHTML|outerHTML/.test(src));
});

test("big tiles are slower than the sidebar: grace after opening, 2× dwell, rest before filling", () => {
  assert.deepEqual(S.TILE_DWELL, { graceMs: 1500, dwellScale: 2, maxDwellMs: 3000, startDelayMs: 350 });
  const src = fs.readFileSync(path.join(root, "src/start/start.js"), "utf8");
  for (const k of ["dwellScale", "maxDwellMs", "startDelayMs"]) assert.ok(src.includes(`${k}: TILE_DWELL.${k}`), `zones carry ${k}`);
  assert.ok(/if \(performance\.now\(\) < readyAt\) return \[\]/.test(src), "no zones during the grace period");
});
