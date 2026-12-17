#!/usr/bin/env node
// Tara study — analysis. Reads one folder per participant and writes
// participants.csv (one row per participant × condition) and report.md
// (mean (SD), median per condition, and Wilcoxon signed-rank tests).
//
//   node tools/study-analysis.js <study-data folder> [--out <folder>]
//
// Each participant folder (e.g. study-data/P01/) holds whatever was saved:
//   study-tasks-*.csv      from study/tasks.html
//   study-forms-*.csv      from study/questionnaires.html
//   tara-tracking-*.csv    from "save tracking log" (also drishti-tracking-*)
//   tara-accuracy-*.csv    saved with it (also drishti-accuracy-*)
"use strict";
const fs = require("fs");
const path = require("path");
const S = require("./study-stats.js");

const CONDITIONS = ["gaze", "head", "mouse", "dictation"];
// Columns of participants.csv after participant, condition. Times are seconds.
const METRICS = [
  "sus", "tlx",
  "accuracy_px", "accuracy_deg", "precision_px", "checks",
  "hz_median", "pct_rows_10hz", "gpu",
  "scroll_time_s", "scroll_steps", "scroll_overshoots", "scroll_timeouts",
  "reading_false_steps",
  "links_dwell_time_s", "links_dwell_wrong", "links_dwell_timeouts",
  "links_voice_time_s", "links_voice_wrong", "links_voice_timeouts",
  "links_mouse_time_s", "links_mouse_wrong", "links_mouse_timeouts",
  "dictation_wer", "dictation_time_s",
];
// Paired comparisons for report.md: [label, metric A, condition A, metric B, condition B]
const PAIRS = [];
for (const m of ["sus", "tlx", "accuracy_px", "hz_median", "scroll_time_s", "scroll_steps", "scroll_overshoots",
  "reading_false_steps", "links_dwell_time_s", "links_dwell_wrong", "links_voice_time_s"]) {
  PAIRS.push([`${m}: gaze vs head`, m, "gaze", m, "head"]);
}
for (const c of ["gaze", "head"]) {
  PAIRS.push([`links time (${c}): dwell vs voice`, "links_dwell_time_s", c, "links_voice_time_s", c]);
  PAIRS.push([`links wrong clicks (${c}): dwell vs voice`, "links_dwell_wrong", c, "links_voice_wrong", c]);
}

const kindOf = (name) => {
  const n = name.toLowerCase();
  if (!n.endsWith(".csv")) return null;
  if (n.startsWith("study-tasks-")) return "tasks";
  if (n.startsWith("study-forms-")) return "forms";
  if (/^(tara|drishti)-tracking-/.test(n)) return "tracking";
  if (/^(tara|drishti)-accuracy-/.test(n)) return "accuracy";
  return null;
};
const sec = (ms) => (Number.isFinite(ms) ? ms / 1000 : NaN);
const round = (x, dp = 2) => (Number.isFinite(x) ? Number(x.toFixed(dp)) : "");
const isOne = (v) => String(v).trim() === "1";

/** Rows from all files of one kind, de-duplicated (the same log can be saved twice). */
function gather(files, kind, keyOf) {
  const seen = new Set();
  const out = [];
  for (const f of files) {
    if (kindOf(f.name) !== kind) continue;
    for (const r of S.parseCsv(f.text)) {
      const k = keyOf ? keyOf(r) : null;
      if (k !== null) { if (seen.has(k)) continue; seen.add(k); }
      out.push({ ...r, _file: f.name });
    }
  }
  return out;
}

/** Only this participant's rows (a "saved results" backup holds everyone's). */
const ownRows = (rows, pid) => (pid ? rows.filter((r) => !r.participant || String(r.participant).trim().toUpperCase() === pid) : rows);

/**
 * Per condition, only the LATEST task session (a condition re-run after a problem must
 * not be averaged with the first run). A session is the `session` column (tasks.js),
 * or the file for older files. warn(msg) is told when a run was dropped.
 */
function latestTaskSessions(rows, warn) {
  const byCond = {};
  for (const r of rows) ((byCond[r.condition] ||= {})[r.session || r._file] ||= []).push(r);
  const out = [];
  for (const [c, sessions] of Object.entries(byCond)) {
    const last = (rs) => rs.reduce((m, r) => (String(r.started_at) > m ? String(r.started_at) : m), "");
    const keys = Object.keys(sessions).sort((a, b) => (last(sessions[a]) < last(sessions[b]) ? -1 : 1));
    if (keys.length > 1) warn(`${c}: ${keys.length} task sessions found; using only the latest (${last(sessions[keys.at(-1)]) || keys.at(-1)})`);
    out.push(...sessions[keys.at(-1)]);
  }
  return out;
}

/** Per form + condition, only the LATEST save (a corrected re-save replaces the first). */
function latestFormSaves(rows, warn) {
  const groups = {};
  for (const r of rows) ((groups[`${r.form}|${r.condition}`] ||= {})[r.saved_at] ||= []).push(r);
  const out = [];
  for (const [g, saves] of Object.entries(groups)) {
    const keys = Object.keys(saves).sort();
    if (keys.length > 1) warn(`${g.replace("|", " ").trim()}: saved ${keys.length} times; using the latest (${keys.at(-1)})`);
    out.push(...saves[keys.at(-1)]);
  }
  return out;
}

/**
 * One participant's files → { [condition]: { metric: value } }.
 * files: [{ name, text }]; pid (e.g. "P01") keeps only that participant's rows;
 * warn(msg) receives notes about dropped duplicate runs / saves.
 */
function analyzeParticipant(files, pid = null, warn = () => {}) {
  const tasks = latestTaskSessions(ownRows(gather(files, "tasks", (r) => [r.participant, r.condition, r.block, r.trial, r.started_at].join("|")), pid), warn);
  const forms = latestFormSaves(ownRows(gather(files, "forms", (r) => [r.participant, r.form, r.condition, r.item, r.saved_at].join("|")), pid), warn);
  const tracking = gather(files, "tracking", (r) => [r.time, r.seq].join("|"));
  const accuracy = gather(files, "accuracy", (r) => [r.time, r.run_id, r.kind].join("|"));
  const out = {};
  const get = (c) => (out[c] ||= {});

  // Tasks. A skipped trial counts nowhere except as missing; a timed-out trial
  // counts as a timeout and its time is left out of the mean time.
  const byCond = {};
  for (const r of tasks) (byCond[r.condition] ||= []).push(r);
  for (const [c, rows] of Object.entries(byCond)) {
    const m = get(c);
    const pick = (task, block) => rows.filter((r) => r.task === task && (!block || r.block === block) && !isOne(r.skipped));
    const doneTime = (rs) => S.mean(rs.filter((r) => isOne(r.completed)).map((r) => sec(Number(r.duration_ms))));
    const timeouts = (rs) => rs.filter((r) => isOne(r.timed_out)).length;
    const scroll = pick("scroll");
    if (scroll.length) {
      m.scroll_time_s = doneTime(scroll);
      m.scroll_steps = S.mean(scroll.map((r) => r.scroll_steps));
      m.scroll_overshoots = S.mean(scroll.map((r) => r.overshoots));
      m.scroll_timeouts = timeouts(scroll);
    }
    const reading = pick("reading");
    if (reading.length) m.reading_false_steps = S.mean(reading.map((r) => r.scroll_steps));
    for (const b of ["dwell", "voice", "mouse"]) {
      const links = pick("links", b);
      if (!links.length) continue;
      m[`links_${b}_time_s`] = doneTime(links);
      m[`links_${b}_wrong`] = links.reduce((s, r) => s + (Number(r.wrong_clicks) || 0), 0) / links.length;
      m[`links_${b}_timeouts`] = timeouts(links);
    }
    const dict = pick("dictation");
    if (dict.length) {
      m.dictation_wer = S.mean(dict.map((r) => S.wer(r.target, r.text)));
      m.dictation_time_s = doneTime(dict); // completed trials only, like every other time
    }
  }

  // Questionnaires (only the per-condition form has scores).
  const formsBy = {};
  for (const r of forms) if (r.form === "condition") (formsBy[r.condition] ||= {})[r.item] = r.value;
  for (const [c, items] of Object.entries(formsBy)) {
    const sus = [...Array(10)].map((_, i) => items[`sus${i + 1}`]);
    const tlx = ["mental", "physical", "temporal", "performance", "effort", "frustration"].map((k) => items[`tlx_${k}`]);
    if (sus.every((v) => v !== undefined)) get(c).sus = S.susScore(sus);
    if (tlx.every((v) => v !== undefined)) get(c).tlx = S.tlxRaw(tlx);
  }

  // Accuracy checks ("check accuracy" runs, not the check right after calibrating).
  for (const c of ["gaze", "head"]) {
    const checks = accuracy.filter((r) => r.kind === "check" && r.mode === c);
    if (!checks.length) continue;
    const m = get(c);
    m.accuracy_px = S.median(checks.map((r) => r.accuracy_px));
    m.accuracy_deg = S.median(checks.map((r) => r.accuracy_deg));
    m.precision_px = S.median(checks.map((r) => r.precision_px));
    m.checks = checks.length;
  }

  // Tracker speed while that mode was on (calibration rows left out).
  for (const c of ["gaze", "head"]) {
    const rows = tracking.filter((r) => r.mode === c && !isOne(r.calibrating) && r.hz !== "");
    if (!rows.length) continue;
    const hz = rows.map((r) => Number(r.hz)).filter(Number.isFinite);
    const m = get(c);
    m.hz_median = S.median(hz);
    m.pct_rows_10hz = hz.length ? (100 * hz.filter((x) => x >= 10).length) / hz.length : NaN;
    const gpus = [...new Set(rows.map((r) => r.gpu).filter(Boolean))];
    if (gpus.length) m.gpu = gpus.join(" | ");
  }
  return out;
}

/** Background answers of one participant (for the sample description). */
function background(files, pid = null) {
  const rows = latestFormSaves(ownRows(gather(files, "forms", null), pid).filter((r) => r.form === "background"), () => {});
  return Object.fromEntries(rows.map((r) => [r.item, r.value]));
}

/** participants: { P01: { gaze: {...}, head: {...} } } → array of rows for participants.csv. */
function tableRows(participants) {
  const rows = [];
  for (const pid of Object.keys(participants).sort()) {
    for (const c of CONDITIONS) {
      const m = participants[pid][c];
      if (!m) continue;
      rows.push([pid, c, ...METRICS.map((k) => (typeof m[k] === "number" ? round(m[k], 3) : m[k] ?? ""))]);
    }
  }
  return rows;
}

const fmt = (x, dp = 2) => (Number.isFinite(x) ? x.toFixed(dp) : "–");
const fmtP = (p) => (!Number.isFinite(p) ? "–" : p < 0.001 ? "< .001" : p.toFixed(3).replace(/^0/, ""));

/** The markdown report. */
function report(participants, backgrounds = {}) {
  const pids = Object.keys(participants).sort();
  const L = [];
  L.push("# Tara study — results", "", `Participants: ${pids.length} (${pids.join(", ") || "none"})`, "");
  const ages = Object.values(backgrounds).map((b) => b.age).filter((a) => a !== undefined && a !== "").map(Number).filter(Number.isFinite);
  if (ages.length) L.push(`Age: mean ${fmt(S.mean(ages), 1)} (SD ${fmt(S.sd(ages), 1)}), range ${Math.min(...ages)}–${Math.max(...ages)}`, "");
  const tally = (k) => Object.entries(Object.values(backgrounds).reduce((t, b) => (b[k] ? ((t[b[k]] = (t[b[k]] || 0) + 1), t) : t), {}))
    .map(([v, n]) => `${v} ${n}`).join(", ");
  if (tally("vision")) L.push(`Vision correction: ${tally("vision")}`, "");
  if (tally("eye_tracking")) L.push(`Eye/head tracking before: ${tally("eye_tracking")}`, "");

  L.push("## Per condition", "", "Each cell: mean (SD), median, n. Times in seconds; accuracy in px and degrees.", "");
  const present = CONDITIONS.filter((c) => pids.some((p) => participants[p][c]));
  L.push(`| metric | ${present.join(" | ")} |`, `|---|${present.map(() => "---").join("|")}|`);
  for (const k of METRICS) {
    if (k === "gpu") continue;
    const cells = present.map((c) => {
      const v = pids.map((p) => participants[p][c]?.[k]).filter((x) => Number.isFinite(x));
      return v.length ? `${fmt(S.mean(v))} (${fmt(S.sd(v))}), ${fmt(S.median(v))}, n=${v.length}` : "";
    });
    if (cells.some(Boolean)) L.push(`| ${k} | ${cells.join(" | ")} |`);
  }

  L.push("", "## Paired comparisons (Wilcoxon signed-rank)", "",
    "Only participants with both values. Pairs with no difference are dropped by the test, so n (non-zero) can be smaller than pairs; p and r use n. Exact p for n ≤ 30 (two-sided). r = |z| / √n (0.1 small, 0.3 medium, 0.5 large).", "",
    "| comparison | pairs | n (non-zero) | median A | median B | W+ | p | r |", "|---|---|---|---|---|---|---|---|");
  for (const [label, ka, ca, kb, cb] of PAIRS) {
    const a = [], b = [];
    for (const p of pids) {
      const x = participants[p][ca]?.[ka], y = participants[p][cb]?.[kb];
      if (Number.isFinite(x) && Number.isFinite(y)) { a.push(x); b.push(y); }
    }
    if (a.length < 2) continue;
    const w = S.wilcoxonSignedRank(a, b);
    L.push(`| ${label} | ${a.length} | ${w.n ?? ""} | ${fmt(S.median(a))} | ${fmt(S.median(b))} | ${fmt(w.wPlus, 1)} | ${fmtP(w.p)} | ${fmt(w.r)} |`);
  }
  L.push("", "With fewer than 6 pairs no two-sided exact p can fall below .05; report those as descriptive only.", "");
  return L.join("\n");
}

// ------------------------------------------------------------------ CLI --------
function readFolder(dir) {
  const files = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (kindOf(e.name)) files.push({ name: e.name, text: fs.readFileSync(p, "utf8") });
    }
  };
  walk(dir);
  return files;
}

function main(argv) {
  const args = argv.slice(2);
  const root = args.find((a) => !a.startsWith("--"));
  const oi = args.indexOf("--out");
  if (!root) { console.error("usage: node tools/study-analysis.js <study-data folder> [--out <folder>]"); process.exit(2); }
  const out = oi >= 0 && args[oi + 1] ? args[oi + 1] : root;
  const participants = {}, backgrounds = {}, allNotes = [];
  for (const e of fs.readdirSync(root, { withFileTypes: true })) {
    if (!e.isDirectory() || !/^P\d{2,3}$/i.test(e.name)) continue;
    const files = readFolder(path.join(root, e.name));
    const pid = e.name.toUpperCase();
    const notes = [];
    participants[pid] = analyzeParticipant(files, pid, (m) => notes.push(m));
    backgrounds[pid] = background(files, pid);
    for (const m of notes) console.log(`  ! ${pid} ${m}`);
    allNotes.push(...notes.map((m) => `${pid}: ${m}`));
    const n = (k) => files.filter((f) => kindOf(f.name) === k).length;
    console.log(`${pid}: ${n("tasks")} task, ${n("forms")} form, ${n("tracking")} tracking, ${n("accuracy")} accuracy file(s)`);
  }
  fs.mkdirSync(out, { recursive: true });
  const csv = [["participant", "condition", ...METRICS], ...tableRows(participants)].map(S.csvLine).join("\r\n") + "\r\n";
  fs.writeFileSync(path.join(out, "participants.csv"), csv);
  fs.writeFileSync(path.join(out, "report.md"), report(participants, backgrounds) +
    (allNotes.length ? "\n## Data notes\n\n" + allNotes.map((n) => `- ${n}`).join("\n") + "\n" : ""));
  console.log(`Wrote ${path.join(out, "participants.csv")} and ${path.join(out, "report.md")}`);
}

module.exports = { METRICS, PAIRS, kindOf, analyzeParticipant, background, tableRows, report };
if (require.main === module) main(process.argv);
