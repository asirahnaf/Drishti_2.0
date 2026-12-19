// Statistics for the measurement phase (tools/study-analysis.js and the study pages).
// Plain functions, no dependencies, unit-tested in tests/study-stats.test.js.
"use strict";

/** Parse CSV text (quoted cells, "" escapes, CRLF) into an array of row objects. */
function parseCsv(text) {
  const rows = [];
  let row = [], cell = "", quoted = false;
  const s = String(text || "").replace(/^﻿/, "");
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
    } else cell += c;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  if (!rows.length) return [];
  const head = rows[0];
  return rows.slice(1).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""])));
}

/** One CSV line; cells with commas, quotes or line breaks are quoted. */
function csvLine(cells) {
  return cells.map((c) => {
    const v = c == null ? "" : String(c);
    return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
  }).join(",");
}

// Empty cells and nulls are missing values, never 0 (Number("") and Number(null) are 0).
const finite = (xs) => xs.filter((x) => x !== null && x !== undefined && String(x).trim() !== "")
  .map(Number).filter((x) => Number.isFinite(x));

function mean(xs) {
  const v = finite(xs);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
}

/** Sample standard deviation (n − 1). */
function sd(xs) {
  const v = finite(xs);
  if (v.length < 2) return null;
  const m = mean(v);
  return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / (v.length - 1));
}

function median(xs) {
  const v = finite(xs).sort((a, b) => a - b);
  if (!v.length) return null;
  const h = v.length >> 1;
  return v.length % 2 ? v[h] : (v[h - 1] + v[h]) / 2;
}

/**
 * System Usability Scale: ten answers 1–5 (item 1 first). Odd items score
 * answer − 1, even items 5 − answer; the sum × 2.5 gives 0–100. Null if any
 * answer is missing or out of range.
 */
function susScore(answers) {
  if (!Array.isArray(answers) || answers.length !== 10) return null;
  let sum = 0;
  for (let i = 0; i < 10; i++) {
    const a = Number(answers[i]);
    if (!Number.isInteger(a) || a < 1 || a > 5) return null;
    sum += i % 2 === 0 ? a - 1 : 5 - a;
  }
  return sum * 2.5;
}

/** Raw NASA-TLX: the mean of the six 0–100 ratings (no pairwise weighting). */
function tlxRaw(ratings) {
  if (!Array.isArray(ratings) || ratings.length !== 6) return null;
  const v = ratings.map(Number);
  if (v.some((x) => !Number.isFinite(x) || x < 0 || x > 100)) return null;
  return v.reduce((a, b) => a + b, 0) / 6;
}

// Speech recognisers write numbers either way ("nine" or "9"): digits 0–99 are spelled
// out, so the same words count as the same, and a dictation trial can finish.
const ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve",
  "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
function spellNumber(tok) {
  if (!/^\d{1,2}$/.test(tok)) return [tok];
  const n = Number(tok);
  if (n < 20) return [ONES[n]];
  return n % 10 ? [TENS[Math.floor(n / 10)], ONES[n % 10]] : [TENS[n / 10]];
}

/** Lower case, punctuation removed (apostrophes kept), digits 0–99 spelled out, split into words. */
function words(text) {
  return String(text || "").toLowerCase().replace(/[’]/g, "'").replace(/[^a-z0-9'\s]/g, " ").split(/\s+/).filter(Boolean).flatMap(spellNumber);
}

/**
 * Word error rate: (substitutions + deletions + insertions) ÷ words in the
 * reference, by word-level edit distance. 0 = perfect; can exceed 1.
 */
function wer(reference, hypothesis) {
  const r = words(reference), h = words(hypothesis);
  if (!r.length) return h.length ? 1 : 0;
  let prev = Array.from({ length: h.length + 1 }, (_, j) => j);
  for (let i = 1; i <= r.length; i++) {
    const cur = [i];
    for (let j = 1; j <= h.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (r[i - 1] === h[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[h.length] / r.length;
}

/** Standard normal CDF (Abramowitz–Stegun 7.1.26 via erf; error < 1.5e-7). */
function normCdf(z) {
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const erf = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return z >= 0 ? 0.5 * (1 + erf) : 0.5 * (1 - erf);
}

/**
 * Wilcoxon signed-rank test on paired values (a[i] vs b[i]), two-sided.
 * Pairs with a missing value or a zero difference are dropped; tied |differences|
 * get their average rank. The p value is exact (every sign pattern counted, ties
 * included) for up to 30 pairs, else from the normal approximation with tie
 * correction. r = |z| / √n is the effect size.
 * @returns {{n:number, wPlus:number, wMinus:number, p:number|null, z:number|null, r:number|null, exact:boolean}}
 */
function wilcoxonSignedRank(a, b) {
  const d = [];
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const x = Number(a[i]), y = Number(b[i]);
    if (a[i] === null || b[i] === null || a[i] === "" || b[i] === "") continue;
    if (!Number.isFinite(x) || !Number.isFinite(y) || x === y) continue;
    d.push(x - y);
  }
  const n = d.length;
  if (!n) return { n: 0, wPlus: 0, wMinus: 0, p: null, z: null, r: null, exact: false };
  const order = d.map((v, i) => ({ abs: Math.abs(v), i })).sort((p, q) => p.abs - q.abs);
  const rank = new Array(n);
  let tieTerm = 0;
  for (let s = 0; s < n;) {
    let e = s;
    while (e + 1 < n && order[e + 1].abs === order[s].abs) e++;
    const avg = (s + e + 2) / 2;
    for (let k = s; k <= e; k++) rank[order[k].i] = avg;
    const t = e - s + 1;
    tieTerm += t ** 3 - t;
    s = e + 1;
  }
  let wPlus = 0;
  for (let i = 0; i < n; i++) if (d[i] > 0) wPlus += rank[i];
  const total = (n * (n + 1)) / 2;
  const wMinus = total - wPlus;
  const mu = total / 2;
  const varW = (n * (n + 1) * (2 * n + 1)) / 24 - tieTerm / 48;
  const z = varW > 0 ? (wPlus - mu) / Math.sqrt(varW) : 0;
  let p, exact = false;
  if (n <= 30) {
    // Distribution of W+ over all 2^n sign patterns, on doubled ranks (integers).
    const r2 = rank.map((x) => Math.round(x * 2));
    const max = r2.reduce((s, x) => s + x, 0);
    let dist = new Float64Array(max + 1);
    dist[0] = 1;
    for (const x of r2) {
      const next = new Float64Array(max + 1);
      for (let s = 0; s <= max; s++) {
        if (!dist[s]) continue;
        next[s] += dist[s];
        next[s + x] += dist[s];
      }
      dist = next;
    }
    const all = 2 ** n, w2 = Math.round(wPlus * 2);
    let lo = 0, hi = 0;
    for (let s = 0; s <= max; s++) {
      if (s <= w2) lo += dist[s];
      if (s >= w2) hi += dist[s];
    }
    p = Math.min(1, (2 * Math.min(lo, hi)) / all);
    exact = true;
  } else {
    p = Math.min(1, 2 * (1 - normCdf(Math.abs(z))));
  }
  return { n, wPlus, wMinus, p, z, r: Math.abs(z) / Math.sqrt(n), exact };
}

const api = { parseCsv, csvLine, mean, sd, median, susScore, tlxRaw, words, wer, normCdf, wilcoxonSignedRank };
// Node (analysis script, tests) and the study pages (study/*.html load this file too).
if (typeof module !== "undefined" && module.exports) module.exports = api;
else globalThis.StudyStats = api;
