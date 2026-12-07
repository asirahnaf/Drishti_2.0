#!/usr/bin/env node
// Drishti 2.0 — independent re-check of the accuracy log
//
//   node tools/recompute-accuracy.js drishti-samples-<time>.csv drishti-accuracy-<time>.csv
//
// "save tracking log" downloads two files from the same session:
//   • drishti-samples-*.csv   every raw gaze sample the tracker produced during the
//                             validation dots (target, time, frame number, x, y)
//   • drishti-accuracy-*.csv  the numbers shown on the accuracy card, one row per run
//
// This script recomputes every accuracy figure from the raw samples and reports any
// figure that does not follow from them (an edited number, an edited sample, or a
// run with no samples behind it). It deliberately does NOT import the extension's
// own code (src/content/calibration.js): it is a second, independent implementation
// of the same published definitions:
//   accuracy  = distance from the dot to the MEAN of that dot's samples (px)
//   precision = RMS distance between consecutive samples (px)
//   degrees   = atan(px / px_per_cm / distance_cm)
//   spread    = sample SD of the samples' 2-D distances from their mean (n − 1)
//   ±         = 2 × √(Σ SE²) / dots, with SE = spread / √n per dot (≈ 95 %)
//   sample Hz = median over dots of (n − 1) / (last t − first t)
// Run totals are the mean over dots with ≥ 3 samples.
// Grade: "incomplete" (< 4 dots measured), else "unreliable" when < 4 dots have
// ≥ 8 samples or when a ± over 2° spans two grade bands, else good/fair/poor.
// Logs written before the ± columns existed are checked with the earlier rule.

"use strict";

const MIN_SAMPLES = 3;
const PX_PER_CM = 96 / 2.54; // the documented CSS-pixel assumption the extension logs
const MIN_VALID_DOTS = 4;
const GRADE_DEG = { good: 3, fair: 5 };
const MIN_DOT_SAMPLES = 8;
const MAX_UNCERTAINTY_DEG = 2;

function parseCsv(text) {
  const lines = String(text || "").split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return [];
  const header = lines[0].split(",");
  return lines.slice(1).map((l) => {
    const c = l.split(",");
    return Object.fromEntries(header.map((h, i) => [h, c[i] ?? ""]));
  });
}

const round1 = (v) => Math.round(v * 10) / 10;

function dotStats(points) {
  if (points.length < MIN_SAMPLES) return null;
  const n = points.length;
  const mx = points.reduce((a, p) => a + p.x, 0) / n;
  const my = points.reduce((a, p) => a + p.y, 0) / n;
  let sq = 0;
  for (let i = 1; i < n; i++) sq += (points[i].x - points[i - 1].x) ** 2 + (points[i].y - points[i - 1].y) ** 2;
  let dev = 0;
  for (const p of points) dev += (p.x - mx) ** 2 + (p.y - my) ** 2;
  const spread = round1(Math.sqrt(dev / (n - 1)));
  const dt = points[n - 1].t - points[0].t;
  const { tx, ty } = points[0];
  return {
    n, acc: round1(Math.hypot(mx - tx, my - ty)), prec: round1(Math.sqrt(sq / (n - 1))),
    se: round1(spread / Math.sqrt(n)), hz: dt > 0 ? round1(((n - 1) * 1000) / dt) : null,
  };
}

/**
 * @param {string} samplesText  contents of drishti-samples-*.csv
 * @param {string} accuracyText contents of drishti-accuracy-*.csv
 * @returns {{ok:boolean, runs:{runId:string, kind:string, ok:boolean, checked:number, mismatches:object[]}[]}}
 */
function recompute(samplesText, accuracyText, { tolPx = 0.15, tolDeg = 0.11 } = {}) {
  // run_id → dot → samples (in recorded order)
  const byRun = new Map();
  for (const r of parseCsv(samplesText)) {
    const p = { tx: +r.target_x, ty: +r.target_y, t: +r.t_ms, seq: +r.frame_seq, x: +r.x, y: +r.y };
    if (![p.tx, p.ty, p.x, p.y].every(Number.isFinite)) continue;
    if (!byRun.has(r.run_id)) byRun.set(r.run_id, new Map());
    const dots = byRun.get(r.run_id);
    const d = +r.dot;
    if (!dots.has(d)) dots.set(d, []);
    dots.get(d).push(p);
  }

  const runs = [];
  const seenRuns = new Set();
  for (const row of parseCsv(accuracyText)) {
    const runId = row.run_id;
    seenRuns.add(runId);
    const mismatches = [];
    let checked = 0;
    const cmp = (field, expected, tol) => {
      const got = row[field] === "" ? null : Number(row[field]);
      checked++;
      const same = expected == null ? got == null : got != null && Math.abs(got - expected) <= tol;
      if (!same) mismatches.push({ field, logged: row[field], recomputed: expected });
    };

    // A run where the camera saw nothing has no sample rows: recompute it against an
    // empty set (honest "incomplete" rows pass; rows claiming numbers do not).
    const dots = byRun.get(runId) || new Map();

    const stats = [];
    for (let d = 1; d <= 5; d++) {
      const pts = (dots.get(d) || []).slice().sort((a, b) => a.t - b.t || a.seq - b.seq);
      const s = dotStats(pts);
      stats.push(s);
      cmp(`dot${d}_n`, s ? s.n : 0, 0);
      cmp(`dot${d}_px`, s ? s.acc : null, tolPx);
    }
    const valid = stats.filter(Boolean);
    const mean = (k) => (valid.length ? valid.reduce((a, s) => a + s[k], 0) / valid.length : null);
    const acc = mean("acc"), prec = mean("prec");
    cmp("dots_measured", valid.length, 0);
    cmp("accuracy_px", acc == null ? null : round1(acc), tolPx);
    cmp("precision_px", prec == null ? null : round1(prec), tolPx);

    // Degrees: the assumptions must be present and must be the documented ones.
    const pxPerCm = row.px_per_cm === "" ? NaN : Number(row.px_per_cm);
    const dist = row.distance_cm === "" ? NaN : Number(row.distance_cm);
    checked += 2;
    if (!(Math.abs(pxPerCm - PX_PER_CM) <= 0.001)) mismatches.push({ field: "px_per_cm", logged: row.px_per_cm, recomputed: PX_PER_CM.toFixed(3) });
    if (!(dist >= 20 && dist <= 150)) mismatches.push({ field: "distance_cm", logged: row.distance_cm, recomputed: "a distance between 20 and 150 cm" });
    const deg = (px) => (Math.atan(px / PX_PER_CM / dist) * 180) / Math.PI;
    if (dist >= 20 && dist <= 150) {
      const accDeg = acc == null ? null : deg(acc);
      cmp("accuracy_deg", accDeg == null ? null : round1(accDeg), tolDeg);
      cmp("precision_deg", prec == null ? null : round1(deg(prec)), tolDeg);
      const band = (d) => (d <= GRADE_DEG.good ? "good" : d <= GRADE_DEG.fair ? "fair" : "poor");
      let grade = valid.length < MIN_VALID_DOTS || accDeg == null ? "incomplete" : band(accDeg);
      if ("uncertainty_px" in row) {
        // ± on the average, samples per dot, sample rate — then the reliability rule
        const unc = valid.length ? round1((2 * Math.sqrt(valid.reduce((a, s) => a + s.se * s.se, 0))) / valid.length) : null;
        const uncDeg = unc == null ? null : round1(deg(unc));
        const reliable = valid.filter((s) => s.n >= MIN_DOT_SAMPLES).length;
        const rates = valid.map((s) => s.hz).filter((h) => h != null).sort((a, b) => a - b);
        const mid = rates.length >> 1;
        const hz = rates.length ? Math.round(rates.length % 2 ? rates[mid] : (rates[mid - 1] + rates[mid]) / 2) : null;
        cmp("uncertainty_px", unc, tolPx);
        cmp("uncertainty_deg", uncDeg, tolDeg);
        cmp("reliable_dots", reliable, 0);
        cmp("sample_hz", hz, 1);
        const tooWide = uncDeg != null && uncDeg > MAX_UNCERTAINTY_DEG && band(Math.max(0, accDeg - uncDeg)) !== band(accDeg + uncDeg);
        if (grade !== "incomplete" && (reliable < MIN_VALID_DOTS || tooWide)) grade = "unreliable";
      }
      checked++;
      if (grade !== row.grade) mismatches.push({ field: "grade", logged: row.grade, recomputed: grade });
      // Bad dots: no usable samples, or more than 5° off.
      const bad = stats.map((s, i) => (!s || deg(s.acc) > GRADE_DEG.fair ? i + 1 : null)).filter(Boolean).join(" ");
      checked++;
      if (bad !== (row.bad_dots || "")) mismatches.push({ field: "bad_dots", logged: row.bad_dots, recomputed: bad });
    }
    runs.push({ runId, kind: row.kind, ok: mismatches.length === 0, checked, mismatches });
  }

  for (const runId of byRun.keys()) {
    if (!seenRuns.has(runId)) {
      runs.push({ runId, kind: "", ok: false, checked: 0, mismatches: [{ field: "accuracy row", logged: "missing", recomputed: "raw samples exist for this run" }] });
    }
  }
  return { ok: runs.length > 0 && runs.every((r) => r.ok), runs };
}

if (require.main === module) {
  const fs = require("fs");
  const [samplesPath, accuracyPath] = process.argv.slice(2);
  if (!samplesPath || !accuracyPath) {
    console.error("usage: node tools/recompute-accuracy.js <drishti-samples-*.csv> <drishti-accuracy-*.csv>");
    process.exit(2);
  }
  const res = recompute(fs.readFileSync(samplesPath, "utf8"), fs.readFileSync(accuracyPath, "utf8"));
  for (const r of res.runs) {
    console.log(`${r.ok ? "OK      " : "MISMATCH"}  run ${r.runId} (${r.kind || "?"}): ${r.checked} values checked`);
    for (const m of r.mismatches) console.log(`          ${m.field}: logged ${m.logged}, recomputed ${m.recomputed}`);
  }
  console.log(res.ok ? "\nAll accuracy figures follow from the raw samples." : "\nSome figures do NOT follow from the raw samples (see above).");
  process.exit(res.ok ? 0 : 1);
}

module.exports = { recompute, parseCsv };
