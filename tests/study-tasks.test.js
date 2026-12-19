"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const T = require("../study/tasks.js");

test("task plan per condition", () => {
  const names = (c) => T.blocksFor(c).map((b) => `${b.task}:${b.block}:${b.trials.length}`);
  assert.deepEqual(names("gaze"), ["scroll:scroll:3", "reading:reading:1", "links:dwell:5", "links:voice:5"]);
  assert.deepEqual(names("head"), names("gaze"), "gaze and head run the same tasks");
  assert.deepEqual(names("mouse"), ["scroll:scroll:3", "reading:reading:1", "links:mouse:5"]);
  assert.deepEqual(names("dictation"), ["dictation:voice:2"]);
  assert.deepEqual(T.blocksFor("unknown"), []);
});

test("every link target exists on the page, and no block repeats a target", () => {
  for (const [block, targets] of Object.entries(T.LINK_TARGETS)) {
    for (const t of targets) assert.ok(T.LINKS.includes(t), `${block}: ${t}`);
    assert.equal(new Set(targets).size, targets.length, block);
  }
});

test("scroll steps: one smooth scroll = one step; a pause starts a new one; reversals counted", () => {
  const c = T.makeStepCounter(250);
  c.reset(0);
  // one dwell on Down: a smooth scroll of many small moves 16 ms apart
  for (let i = 1; i <= 20; i++) c.feed(i * 30, i * 16);
  assert.equal(c.steps, 1);
  // a second Down after a pause
  for (let i = 1; i <= 20; i++) c.feed(600 + i * 30, 1000 + i * 16);
  assert.equal(c.steps, 2);
  assert.equal(c.reversals, 0);
  // then Up: a third step, and a reversal
  for (let i = 1; i <= 10; i++) c.feed(1200 - i * 30, 2000 + i * 16);
  assert.equal(c.steps, 3);
  assert.equal(c.reversals, 1);
  // no movement = no step
  c.feed(900, 3000);
  assert.equal(c.steps, 3);
  c.reset(900);
  assert.equal(c.steps, 0);
});

test("CSV row follows the column order and leaves missing values empty", () => {
  const cells = T.rowCells({ participant: "P01", condition: "gaze", task: "links", wrong_clicks: 0 });
  assert.equal(cells.length, T.COLUMNS.length);
  assert.equal(cells[T.COLUMNS.indexOf("participant")], "P01");
  assert.equal(cells[T.COLUMNS.indexOf("wrong_clicks")], 0, "zero is kept");
  assert.equal(cells[T.COLUMNS.indexOf("text")], "");
});

test("each trial row records its session, so a re-run condition can be told apart", () => {
  assert.equal(T.COLUMNS.at(-1), "session");
});
