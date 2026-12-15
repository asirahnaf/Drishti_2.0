"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const A = require("../tools/study-analysis.js");
const Q = require("../study/questionnaires.js");
const T = require("../study/tasks.js");
const S = require("../tools/study-stats.js");

const csv = (cols, rows) => [cols.join(","), ...rows.map((r) => S.csvLine(cols.map((k) => r[k] ?? "")))].join("\r\n");
const taskRow = (o) => ({ participant: "P01", skipped: 0, timed_out: 0, completed: 1, ...o });

test("kindOf recognises the four file kinds and ignores the rest", () => {
  assert.equal(A.kindOf("study-tasks-P01-gaze-2026.csv"), "tasks");
  assert.equal(A.kindOf("study-forms-P01-condition-gaze-2026.csv"), "forms");
  assert.equal(A.kindOf("tara-tracking-2026.csv"), "tracking");
  assert.equal(A.kindOf("drishti-accuracy-2026.csv"), "accuracy");
  assert.equal(A.kindOf("tara-samples-2026.csv"), null);
  assert.equal(A.kindOf("notes.txt"), null);
});

test("task metrics: skipped trials are left out, timeouts counted, time from completed trials only", () => {
  const rows = [
    taskRow({ condition: "gaze", task: "scroll", block: "scroll", trial: 1, duration_ms: 10000, scroll_steps: 4, overshoots: 1, started_at: "a" }),
    taskRow({ condition: "gaze", task: "scroll", block: "scroll", trial: 2, duration_ms: 20000, scroll_steps: 6, overshoots: 0, started_at: "b" }),
    taskRow({ condition: "gaze", task: "scroll", block: "scroll", trial: 3, duration_ms: 90000, scroll_steps: 20, overshoots: 3, completed: 0, timed_out: 1, started_at: "c" }),
    taskRow({ condition: "gaze", task: "reading", block: "reading", trial: 1, duration_ms: 30000, scroll_steps: 2, started_at: "d" }),
    taskRow({ condition: "gaze", task: "links", block: "dwell", trial: 1, duration_ms: 4000, wrong_clicks: 1, started_at: "e" }),
    taskRow({ condition: "gaze", task: "links", block: "dwell", trial: 2, duration_ms: 6000, wrong_clicks: 0, started_at: "f" }),
    taskRow({ condition: "gaze", task: "links", block: "dwell", trial: 3, duration_ms: 1000, wrong_clicks: 5, completed: 0, skipped: 1, started_at: "g" }),
    taskRow({ condition: "dictation", task: "dictation", block: "voice", trial: 1, duration_ms: 8000, target: "one two three four", text: "one two tree four", started_at: "h" }),
  ];
  const text = csv(T.COLUMNS, rows);
  // The same file saved twice must not double the rows.
  const m = A.analyzeParticipant([{ name: "study-tasks-P01-gaze-1.csv", text }, { name: "study-tasks-P01-gaze-2.csv", text }]);
  assert.equal(m.gaze.scroll_time_s, 15);
  assert.equal(m.gaze.scroll_steps, 10);
  assert.equal(m.gaze.scroll_overshoots, 4 / 3);
  assert.equal(m.gaze.scroll_timeouts, 1);
  assert.equal(m.gaze.reading_false_steps, 2);
  assert.equal(m.gaze.links_dwell_time_s, 5);
  assert.equal(m.gaze.links_dwell_wrong, 0.5);
  assert.equal(m.gaze.links_dwell_timeouts, 0);
  assert.equal(m.dictation.dictation_wer, 0.25);
  assert.equal(m.dictation.dictation_time_s, 8);
});

test("questionnaire, accuracy and tracker metrics", () => {
  const answers = { sus1: 5, sus2: 1, sus3: 5, sus4: 1, sus5: 5, sus6: 1, sus7: 5, sus8: 1, sus9: 5, sus10: 1,
    tlx_mental: 30, tlx_physical: 60, tlx_temporal: 20, tlx_performance: 10, tlx_effort: 40, tlx_frustration: 0 };
  const forms = csv(Q.COLUMNS, Q.rowsFor("P01", "condition", "head", answers, "t"));
  const acc = csv(["time", "run_id", "kind", "mode", "accuracy_px", "accuracy_deg", "precision_px"], [
    { time: 1, run_id: "a", kind: "calibration", mode: "head", accuracy_px: 10 },
    { time: 2, run_id: "b", kind: "check", mode: "head", accuracy_px: 50, accuracy_deg: 1.2, precision_px: 20 },
    { time: 3, run_id: "c", kind: "check", mode: "head", accuracy_px: 70, accuracy_deg: 1.6, precision_px: 30 },
    { time: 4, run_id: "d", kind: "check", mode: "gaze", accuracy_px: 120, accuracy_deg: 3, precision_px: 60 },
  ]);
  const trk = csv(["time", "seq", "mode", "hz", "calibrating", "gpu"], [
    { time: 1, seq: 1, mode: "head", hz: 20, calibrating: 0, gpu: "Intel, UHD" },
    { time: 2, seq: 2, mode: "head", hz: 6, calibrating: 0, gpu: "Intel, UHD" },
    { time: 3, seq: 3, mode: "head", hz: 14, calibrating: 0 },
    { time: 4, seq: 4, mode: "head", hz: 2, calibrating: 1 },
  ]);
  const m = A.analyzeParticipant([
    { name: "study-forms-P01-condition-head-x.csv", text: forms },
    { name: "tara-accuracy-x.csv", text: acc },
    { name: "tara-tracking-x.csv", text: trk },
  ]);
  assert.equal(m.head.sus, 100);
  assert.equal(m.head.tlx, 160 / 6);
  assert.equal(m.head.accuracy_px, 60);
  assert.equal(m.head.accuracy_deg, 1.4);
  assert.equal(m.head.checks, 2);
  assert.equal(m.gaze.accuracy_px, 120);
  assert.equal(m.head.hz_median, 14);
  assert.equal(m.head.pct_rows_10hz, 200 / 3);
  assert.equal(m.head.gpu, "Intel, UHD");
});

test("table rows and report: per-condition summary and paired tests", () => {
  const participants = {};
  for (let i = 1; i <= 6; i++) {
    participants[`P0${i}`] = { gaze: { sus: 50 + i, scroll_time_s: 30 + i }, head: { sus: 70 + i, scroll_time_s: 20 + i } };
  }
  const rows = A.tableRows(participants);
  assert.equal(rows.length, 12);
  assert.deepEqual(rows[0].slice(0, 3), ["P01", "gaze", 51]);
  assert.equal(rows[0].length, 2 + A.METRICS.length);
  const md = A.report(participants, { P01: { age: "24", vision: "glasses" }, P02: { age: "30", vision: "none" } });
  assert.match(md, /Participants: 6/);
  assert.match(md, /Age: mean 27\.0/);
  assert.match(md, /\| sus \| 53\.50 \(1\.87\), 53\.50, n=6 \| 73\.50/);
  // All six head SUS scores are higher: exact two-sided p = 2/64.
  assert.match(md, /\| sus: gaze vs head \| 6 \| 53\.50 \| 73\.50 \| 0\.0 \| \.031 \|/);
  assert.match(md, /\| scroll_time_s: gaze vs head \| 6 \|/);
});

test("questionnaire rows are long format with every item", () => {
  const rows = Q.rowsFor("P02", "final", "", { rank_gaze: "2", comments: "nice, but slow" }, "t");
  assert.equal(rows.length, 2);
  assert.deepEqual(Object.keys(rows[0]), Q.COLUMNS);
  assert.equal(Q.SUS.length, 10);
  assert.equal(Q.TLX.length, 6);
});
