// Tests for links by gaze (src/content/link-picker.js) — run with: npm test
//
// A busy screen has 40–60 links. The picker first asks WHERE (4 screen areas), then
// shows up to 5 numbered links of that area, main-content links first.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const L = require("../src/content/link-picker.js");

const H = 800; // viewport height
const link = (label, top, left = 20, extra = {}) => ({ label, rect: { top, bottom: top + 18, left, right: left + 80 }, href: `https://x.test/${label}`, inChrome: false, ...extra });

test("labels: link text first, then label / title / image text / field hint, else the address", () => {
  assert.equal(L.linkLabel({ text: "  Main\n page ", ariaLabel: "ignored" }), "Main page");
  assert.equal(L.linkLabel({ text: "", ariaLabel: "Search" }), "Search");
  assert.equal(L.linkLabel({ alt: "Logo" }), "Logo");
  assert.equal(L.linkLabel({ placeholder: "Your email" }), "Your email");
  assert.equal(L.linkLabel({ href: "https://en.wikipedia.org/wiki/Eye_tracking" }), "Eye tracking");
  assert.equal(L.linkLabel({ href: "https://example.com/" }), "example.com");
  assert.equal(L.linkLabel({}), "(no name)");
  assert.equal(L.cleanLabel("x".repeat(60)).length, 48);
});

test("order: main content first in reading order, menus / headers / footers last", () => {
  const out = L.orderLinks([
    link("menu", 10, 20, { inChrome: true }), link("b", 300, 200), link("a", 300, 20), link("c", 100),
  ]);
  assert.deepEqual(out.map((l) => l.label), ["c", "a", "b", "menu"]);
});

test("duplicates: the same address is offered once; different #sections are different links", () => {
  const out = L.dedupe([
    link("a", 10), { ...link("a again", 30), href: "https://x.test/a" },
    { ...link("History", 50), href: "https://x.test/page#History" }, { ...link("Practice", 70), href: "https://x.test/page#Practice" },
    { ...link("btn", 90), href: "" }, { ...link("btn2", 99), href: "" },
  ]);
  assert.deepEqual(out.map((l) => l.label), ["a", "History", "Practice", "btn", "btn2"]);
});

test("5 or fewer links: no area step, straight to numbered tiles + Next screen + Close", () => {
  const s = L.initialState([link("a", 10), link("b", 400), link("c", 700)], H);
  assert.equal(s.stage, "links");
  const tiles = L.tilesFor(s);
  assert.deepEqual(tiles.map((t) => t.glyph), ["1", "2", "3", "▼", "✕"]);
  assert.deepEqual(L.shownLinks(s).map((x) => x.number), [1, 2, 3]);
});

test("busy screen: areas A–D (only those with links), then that area's links", () => {
  const links = [];
  for (let i = 0; i < 12; i++) links.push(link(`top${i}`, 5 + i * 15));      // band A (0–200)
  for (let i = 0; i < 7; i++) links.push(link(`low${i}`, 420 + i * 20));     // band C (400–600)
  let s = L.initialState(links, H);
  assert.equal(s.stage, "areas");
  assert.deepEqual(L.tilesFor(s).map((t) => t.id), ["lnk-band-0", "lnk-band-2", "lnk-next", "lnk-close"]);
  assert.match(L.tilesFor(s)[0].label, /Top · 12/);

  ({ state: s } = L.fire(s, "lnk-band-2"));
  assert.equal(s.stage, "links");
  const tiles = L.tilesFor(s);
  assert.deepEqual(tiles.map((t) => t.glyph), ["1", "2", "3", "4", "5", "▸", "◂"]);
  assert.equal(tiles[0].label, "low0");
});

test("More pages through the area 5 at a time and wraps; Areas goes back", () => {
  const links = Array.from({ length: 12 }, (_, i) => link(`l${i}`, 5 + i * 15));
  let s = L.initialState([...links, link("far", 700)], H);
  ({ state: s } = L.fire(s, "lnk-band-0"));
  assert.equal(L.tilesFor(s)[0].label, "l0");
  ({ state: s } = L.fire(s, "lnk-more"));
  assert.equal(L.tilesFor(s)[0].label, "l5");
  assert.equal(L.tilesFor(s)[0].glyph, "1", "numbers restart at 1 on each page (they match the page badges)");
  ({ state: s } = L.fire(s, "lnk-more"));
  assert.deepEqual(L.tilesFor(s).filter((t) => /^\d$/.test(t.glyph)).map((t) => t.label), ["l10", "l11"]);
  ({ state: s } = L.fire(s, "lnk-more"));
  assert.equal(L.tilesFor(s)[0].label, "l0", "wraps to the first page");
  ({ state: s } = L.fire(s, "lnk-back"));
  assert.equal(s.stage, "areas");
});

test("firing a numbered tile clicks THAT link; Next screen scrolls; Close closes", () => {
  const links = Array.from({ length: 8 }, (_, i) => link(`l${i}`, 5 + i * 15));
  let s = L.initialState([...links, link("far", 700)], H);
  ({ state: s } = L.fire(s, "lnk-band-0"));
  ({ state: s } = L.fire(s, "lnk-more"));
  const tile = L.tilesFor(s)[1]; // "2" on the second page = l6
  const { action } = L.fire(s, tile.id);
  assert.equal(action.type, "click");
  assert.equal(action.link.label, "l6");
  assert.equal(L.fire(s, "lnk-next").action.type, "scroll");
  assert.equal(L.fire(s, "lnk-close").action.type, "close");
  assert.equal(L.fire(s, "lnk-999").action, null, "unknown tile does nothing");
});

test("worst case on a 48-link screen is a handful of dwells, not ten", () => {
  const links = Array.from({ length: 48 }, (_, i) => link(`l${i}`, 4 + i * 16.5));
  const s = L.initialState(links, H);
  const biggest = Math.max(...s.bands.map((b) => b.links.length));
  const dwells = 1 /* Links */ + 1 /* area */ + (Math.ceil(biggest / L.PER_PAGE) - 1) /* More */ + 1 /* link */;
  assert.ok(dwells <= 5, `worst case ${dwells} dwells`);
});
