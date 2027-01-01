"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const S = require("../tools/study-stats.js");

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≉ ${b}`);

test("parseCsv: quoted commas, quotes, line breaks and CRLF", () => {
  const rows = S.parseCsv('a,b,c\r\n1,"x, y","say ""hi"""\r\n2,"two\nlines",\r\n');
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], { a: "1", b: "x, y", c: 'say "hi"' });
  assert.deepEqual(rows[1], { a: "2", b: "two\nlines", c: "" });
  assert.deepEqual(S.parseCsv(""), []);
});

test("csvLine round-trips through parseCsv", () => {
  const cells = ["P01", "a, b", 'q"uote', "", 3];
  const back = S.parseCsv(`h1,h2,h3,h4,h5\n${S.csvLine(cells)}\n`)[0];
  assert.deepEqual(Object.values(back), ["P01", "a, b", 'q"uote', "", "3"]);
});

test("mean, sd (n − 1) and median skip missing values", () => {
  assert.equal(S.mean([1, 2, 3, null, "x"]), 2);
  near(S.sd([2, 4, 4, 4, 5, 5, 7, 9]), 2.138089935);
  assert.equal(S.median([5, 1, 3]), 3);
  assert.equal(S.median([4, 1, 3, 2]), 2.5);
  assert.equal(S.mean([]), null);
  assert.equal(S.sd([1]), null);
});

test("SUS: standard scoring (all neutral = 50, best = 100, worst = 0)", () => {
  assert.equal(S.susScore([3, 3, 3, 3, 3, 3, 3, 3, 3, 3]), 50);
  assert.equal(S.susScore([5, 1, 5, 1, 5, 1, 5, 1, 5, 1]), 100);
  assert.equal(S.susScore([1, 5, 1, 5, 1, 5, 1, 5, 1, 5]), 0);
  assert.equal(S.susScore([4, 2, 4, 2, 4, 2, 4, 2, 4, 2]), 75);
  assert.equal(S.susScore([3, 3, 3]), null, "incomplete");
  assert.equal(S.susScore([6, 3, 3, 3, 3, 3, 3, 3, 3, 3]), null, "out of range");
});

test("raw NASA-TLX = mean of six 0–100 ratings", () => {
  assert.equal(S.tlxRaw([10, 20, 30, 40, 50, 60]), 35);
  assert.equal(S.tlxRaw([10, 20]), null);
  assert.equal(S.tlxRaw([10, 20, 30, 40, 50, 101]), null);
});

test("word error rate: substitutions + deletions + insertions over reference words", () => {
  near(S.wer("the cat sat on the mat", "the cat sit on mat"), 2 / 6);
  assert.equal(S.wer("Hello, world!", "hello world"), 0, "case and punctuation ignored");
  assert.equal(S.wer("one two", "one two three four"), 1, "two insertions over two words");
  assert.equal(S.wer("", ""), 0);
});

test("normal CDF", () => {
  near(S.normCdf(0), 0.5);
  near(S.normCdf(1.959964), 0.975, 1e-6);
  near(S.normCdf(-1.959964), 0.025, 1e-6);
});

test("Wilcoxon signed-rank: exact p values match hand counts", () => {
  // all six differences positive: W+ = 21, only 1 of 64 sign patterns is as extreme each way
  let w = S.wilcoxonSignedRank([2, 3, 4, 5, 6, 7], [1, 1, 1, 1, 1, 1]);
  assert.equal(w.n, 6);
  assert.equal(w.wPlus, 21);
  near(w.p, 2 / 64);
  assert.ok(w.exact);
  // one negative (rank 2): W+ = 19; patterns with W+ ≥ 19 leave out rank sets {}, {1}, {2}
  w = S.wilcoxonSignedRank([1, -2, 3, 4, 5, 6], [0, 0, 0, 0, 0, 0]);
  assert.equal(w.wPlus, 19);
  near(w.p, 6 / 64);
});

test("Wilcoxon signed-rank: ties get average ranks, zero differences are dropped", () => {
  // |d| = 1,1,1,2 → ranks 2,2,2,4; W+ = 8 of 10; 4 of 16 patterns are as extreme each way
  const w = S.wilcoxonSignedRank([1, 1, 0, 2, 5], [0, 0, 1, 0, 5]);
  assert.equal(w.n, 4);
  assert.equal(w.wPlus, 8);
  near(w.p, 0.5);
  assert.equal(S.wilcoxonSignedRank([1, 2], [1, 2]).p, null, "no non-zero differences");
  assert.equal(S.wilcoxonSignedRank([1, null, 3], [0, 2, 1]).n, 2, "missing pairs dropped");
});

test("Wilcoxon signed-rank: normal approximation above 30 pairs", () => {
  const a = Array.from({ length: 40 }, (_, i) => i + 1 + (i % 3 === 0 ? -50 : 0));
  const b = Array.from({ length: 40 }, () => 0);
  const w = S.wilcoxonSignedRank(a, b);
  assert.equal(w.exact, false);
  assert.ok(w.p > 0 && w.p < 1);
  assert.ok(w.r >= 0 && w.r <= 1);
});

test("WER: digits and number words are the same word (recognisers write either)", () => {
  assert.equal(S.wer("The library opens at nine in the morning", "the library opens at 9 in the morning"), 0);
  assert.equal(S.wer("twenty five", "25"), 0);
});
