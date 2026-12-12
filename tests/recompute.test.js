// Tests for tools/recompute-accuracy.js — an examiner-runnable check that every
// accuracy number in drishti-accuracy-*.csv follows from the raw gaze samples in
// drishti-samples-*.csv. Run with: npm test

const { test } = require("node:test");
const assert = require("node:assert/strict");
const C = require("../src/content/calibration.js");
const { recompute } = require("../tools/recompute-accuracy.js");

// Build CSVs exactly the way the extension does, from synthetic "live" samples.
function makeRun(runId, offsets) {
  const raw = C.VALIDATION_POINTS.map((p, i) => {
    const target = { x: p.x * 1280, y: p.y * 720 };
    const o = offsets[i];
    const samples = o == null ? [] : Array.from({ length: 30 }, (_, k) => ({
      x: target.x + o.x + ((k * 7) % 5) - 2, y: target.y + o.y + ((k * 3) % 5) - 2, t: k * 33, seq: 1000 + k,
    }));
    return { target, samples };
  });
  const dots = raw.map((r) => C.summarizeDot(r.samples, r.target));
  const rep = C.validationReport(dots, { distanceCm: 58 });
  return {
    sampleRows: C.sampleCsvRows(runId, raw, { viewportW: 1280, viewportH: 720 }),
    accRow: C.validationCsvRow(rep, { mode: "gaze", kind: "calibration", runId, at: new Date("2026-12-02T09:00:00Z"), calibSource: { kind: "fresh", id: 1, ageMin: 0 } }),
  };
}

function csvs(runs) {
  return {
    samples: [C.samplesCsvHeader(), ...runs.flatMap((r) => r.sampleRows)].join("\r\n"),
    accuracy: [C.validationCsvHeader(), ...runs.map((r) => r.accRow)].join("\r\n"),
  };
}

test("honest logs: every run's numbers are reproduced from the raw samples", () => {
  const a = makeRun("r1", [{ x: 30, y: -20 }, { x: 40, y: 10 }, { x: -25, y: 5 }, { x: 10, y: 35 }, { x: -30, y: -30 }]);
  const b = makeRun("r2", [{ x: 80, y: 0 }, null, { x: 60, y: 60 }, { x: 0, y: 90 }, { x: 70, y: -20 }]);
  const res = recompute(csvs([a, b]).samples, csvs([a, b]).accuracy);
  assert.equal(res.ok, true, JSON.stringify(res.runs, null, 1));
  assert.equal(res.runs.length, 2);
  assert.ok(res.runs.every((r) => r.checked > 0));
});

test("edited accuracy number is caught", () => {
  const a = makeRun("r1", [{ x: 30, y: -20 }, { x: 40, y: 10 }, { x: -25, y: 5 }, { x: 10, y: 35 }, { x: -30, y: -30 }]);
  const { samples, accuracy } = csvs([a]);
  const cols = C.validationCsvHeader().split(",");
  const lines = accuracy.split("\r\n");
  const cells = lines[1].split(",");
  cells[cols.indexOf("accuracy_px")] = "12.3"; // flattering edit
  lines[1] = cells.join(",");
  const res = recompute(samples, lines.join("\r\n"));
  assert.equal(res.ok, false);
  assert.ok(res.runs[0].mismatches.some((m) => m.field === "accuracy_px"));
});

test("edited raw sample is caught", () => {
  const a = makeRun("r1", [{ x: 30, y: -20 }, { x: 40, y: 10 }, { x: -25, y: 5 }, { x: 10, y: 35 }, { x: -30, y: -30 }]);
  const { samples, accuracy } = csvs([a]);
  const lines = samples.split("\r\n");
  const cells = lines[5].split(",");
  cells[6] = String(Number(cells[6]) + 400); // move one gaze sample 400 px
  lines[5] = cells.join(",");
  assert.equal(recompute(lines.join("\r\n"), accuracy).ok, false);
});

test("an accuracy row with no raw samples is reported, not silently passed", () => {
  const a = makeRun("r1", [{ x: 30, y: -20 }, { x: 40, y: 10 }, { x: -25, y: 5 }, { x: 10, y: 35 }, { x: -30, y: -30 }]);
  const res = recompute(C.samplesCsvHeader(), csvs([a]).accuracy);
  assert.equal(res.ok, false);
  // recomputed against an empty sample set: every claimed per-dot count is contradicted
  assert.ok(res.runs[0].mismatches.some((m) => m.field === "dot1_n" && m.recomputed === 0));
});

// --- Review fixes ------------------------------------------------------------------

function editCell(csvText, field, value) {
  const lines = csvText.split("\r\n");
  const cols = lines[0].split(",");
  const cells = lines[1].split(",");
  cells[cols.indexOf(field)] = value;
  lines[1] = cells.join(",");
  return lines.join("\r\n");
}
const honest = () => makeRun("r1", [{ x: 30, y: -20 }, { x: 40, y: 10 }, { x: -25, y: 5 }, { x: 10, y: 35 }, { x: -30, y: -30 }]);

test("blanking or changing the assumption columns is caught (degrees can't be skipped)", () => {
  const { samples, accuracy } = csvs([honest()]);
  assert.equal(recompute(samples, editCell(accuracy, "distance_cm", "")).ok, false);
  assert.equal(recompute(samples, editCell(accuracy, "px_per_cm", "")).ok, false);
  assert.equal(recompute(samples, editCell(accuracy, "px_per_cm", "20")).ok, false, "px_per_cm is a fixed documented constant");
});

test("forged precision_deg or bad_dots is caught", () => {
  const { samples, accuracy } = csvs([honest()]);
  assert.equal(recompute(samples, editCell(accuracy, "precision_deg", "2.5")).ok, false);
  assert.equal(recompute(samples, editCell(accuracy, "bad_dots", "3")).ok, false);
});

test("an honest run with no samples at all (camera covered) passes as incomplete", () => {
  const empty = makeRun("r9", [null, null, null, null, null]);
  const res = recompute(csvs([empty]).samples, csvs([empty]).accuracy);
  assert.equal(res.ok, true, JSON.stringify(res.runs));
  const forged = editCell(csvs([empty]).accuracy, "accuracy_px", "40");
  assert.equal(recompute(csvs([empty]).samples, forged).ok, false, "claiming numbers with no samples is still caught");
});

// --- Reliability (± and samples per dot) -------------------------------------------

// A run like the user's 5 Hz one: few, widely scattered samples per dot.
function sparseRun(runId) {
  const raw = C.VALIDATION_POINTS.map((p, i) => {
    const target = { x: p.x * 1280, y: p.y * 720 };
    const samples = Array.from({ length: 5 }, (_, k) => ({
      x: target.x + 60 + Math.cos(k * 1.3 + i) * 350, y: target.y + Math.sin(k * 1.3 + i) * 300, t: k * 200, seq: 50 + k,
    }));
    return { target, samples };
  });
  const rep = C.validationReport(raw.map((r) => C.summarizeDot(r.samples, r.target)), { distanceCm: 56 });
  return {
    rep,
    sampleRows: C.sampleCsvRows(runId, raw, { viewportW: 1280, viewportH: 720 }),
    accRow: C.validationCsvRow(rep, { mode: "gaze", kind: "check", runId, calibSource: { kind: "fresh", id: 1, ageMin: 0 } }),
  };
}

test("an honest 'unreliable' run passes, and its ± / samples / rate are re-derived", () => {
  const s = sparseRun("r5");
  assert.equal(s.rep.grade, "unreliable");
  const { samples, accuracy } = csvs([s]);
  const res = recompute(samples, accuracy);
  assert.equal(res.ok, true, JSON.stringify(res.runs));
  assert.ok(res.runs[0].checked >= 23, "uncertainty, reliable dots and sample rate are checked too");
});

test("upgrading 'unreliable' to a grade, or shrinking the ±, is caught", () => {
  const { samples, accuracy } = csvs([sparseRun("r5")]);
  assert.equal(recompute(samples, editCell(accuracy, "grade", "fair")).ok, false);
  assert.equal(recompute(samples, editCell(accuracy, "uncertainty_px", "5")).ok, false);
  assert.equal(recompute(samples, editCell(accuracy, "reliable_dots", "5")).ok, false);
  assert.equal(recompute(samples, editCell(accuracy, "sample_hz", "30")).ok, false);
});

test("logs from before the ± columns are still checked (with the earlier rule)", () => {
  const { samples, accuracy } = csvs([honest()]);
  // An old log ends just before the ± columns (newer columns are appended after them).
  const cut = accuracy.split("\r\n")[0].split(",").indexOf("uncertainty_px");
  const lines = accuracy.split("\r\n").map((l) => l.split(",").slice(0, cut).join(","));
  const res = recompute(samples, lines.join("\r\n"));
  assert.equal(res.ok, true, JSON.stringify(res.runs));
});
