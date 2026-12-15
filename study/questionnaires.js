// Tara study — questionnaires: background (once), SUS + raw NASA-TLX after each
// condition, and a final preference form. Every save downloads a CSV in long
// format (one row per answer). The item lists are exported for tests.
"use strict";
(() => {
  const COLUMNS = ["participant", "form", "condition", "item", "value", "saved_at"];
  // System Usability Scale (Brooke, 1996), standard wording. 1 = strongly disagree, 5 = strongly agree.
  const SUS = [
    "I think that I would like to use this system frequently.",
    "I found the system unnecessarily complex.",
    "I thought the system was easy to use.",
    "I think that I would need the support of a technical person to be able to use this system.",
    "I found the various functions in this system were well integrated.",
    "I thought there was too much inconsistency in this system.",
    "I would imagine that most people would learn to use this system very quickly.",
    "I found the system very cumbersome to use.",
    "I felt very confident using the system.",
    "I needed to learn a lot of things before I could get going with this system.",
  ];
  // NASA-TLX (Hart & Staveland, 1988), raw version: 0–100 in steps of 5, no weighting.
  const TLX = [
    { key: "mental", title: "Mental demand", text: "How mentally demanding was the task?", low: "Very low", high: "Very high" },
    { key: "physical", title: "Physical demand", text: "How physically demanding was the task?", low: "Very low", high: "Very high" },
    { key: "temporal", title: "Temporal demand", text: "How hurried or rushed was the pace of the task?", low: "Very low", high: "Very high" },
    { key: "performance", title: "Performance", text: "How successful were you in accomplishing what you were asked to do?", low: "Perfect", high: "Failure" },
    { key: "effort", title: "Effort", text: "How hard did you have to work to accomplish your level of performance?", low: "Very low", high: "Very high" },
    { key: "frustration", title: "Frustration", text: "How insecure, discouraged, irritated, stressed, and annoyed were you?", low: "Very low", high: "Very high" },
  ];
  const BACKGROUND = [
    { key: "age", text: "Age (years)", type: "number" },
    { key: "vision", text: "Vision correction during the study", options: ["none", "glasses", "contact lenses"] },
    { key: "eye_tracking", text: "Used eye or head tracking before?", options: ["never", "once or twice", "regularly"] },
    { key: "computer_hours", text: "Hours of computer use per day", type: "number" },
    { key: "impairment", text: "Any condition that affects using a mouse or keyboard? (optional, own words)", type: "text" },
  ];
  const FINAL = [
    { key: "rank_gaze", text: "Rank of gaze mode (1 = liked best)", options: ["1", "2", "3"] },
    { key: "rank_head", text: "Rank of head mode", options: ["1", "2", "3"] },
    { key: "rank_mouse", text: "Rank of the mouse", options: ["1", "2", "3"] },
    { key: "link_method", text: "Preferred way to open links", options: ["Links button (dwell)", "voice (show links)", "no preference"] },
    { key: "comments", text: "Anything else you'd like to tell us?", type: "textarea" },
  ];

  /** Answers → long-format rows. answers: { item: value }. */
  function rowsFor(participant, form, condition, answers, savedAt) {
    return Object.entries(answers).map(([item, value]) => ({ participant, form, condition, item, value, saved_at: savedAt }));
  }

  const core = { COLUMNS, SUS, TLX, BACKGROUND, FINAL, rowsFor };
  if (typeof module !== "undefined" && module.exports) { module.exports = core; return; }

  // ---------------------------------------------------------------- page --------
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

  function field(prefix, q) {
    const id = `${prefix}_${q.key}`;
    let input;
    if (q.options) input = `<select id="${id}" required><option value="">—</option>${q.options.map((o) => `<option>${esc(o)}</option>`).join("")}</select>`;
    else if (q.type === "textarea") input = `<textarea id="${id}" rows="3" cols="50"></textarea>`;
    else input = `<input type="${q.type}" id="${id}" ${q.type === "number" ? 'min="0" max="120" required' : ""}>`;
    return `<div class="q"><label class="text" for="${id}">${esc(q.text)}</label><div>${input}</div></div>`;
  }

  function render(kind) {
    let html = "";
    if (kind === "condition") {
      html += `<h2>Usability (SUS)</h2><p class="ends">1 = strongly disagree · 5 = strongly agree</p>`;
      html += SUS.map((text, i) => `<div class="q"><div class="text">${i + 1}. ${esc(text)}</div><div class="scale">` +
        [1, 2, 3, 4, 5].map((v) => `<label><input type="radio" name="sus${i + 1}" value="${v}" required>${v}</label>`).join("") +
        `</div></div>`).join("");
      html += `<h2>Workload (NASA-TLX)</h2>`;
      html += TLX.map((q) => `<div class="q tlx"><div class="text">${esc(q.title)}: ${esc(q.text)}<span class="val" id="v_${q.key}">not set</span></div>` +
        `<input type="range" id="tlx_${q.key}" min="0" max="100" step="5" value="50" data-touched="0" aria-label="${esc(q.title)}">` +
        `<div class="ends"><span>${esc(q.low)}</span><span>${esc(q.high)}</span></div></div>`).join("");
    } else if (kind === "background") {
      html += `<h2>Background</h2>` + BACKGROUND.map((q) => field("bg", q)).join("");
    } else {
      html += `<h2>Final questions</h2>` + FINAL.map((q) => field("final", q)).join("");
    }
    $("sections").innerHTML = html;
    $("condWrap").hidden = kind !== "condition";
    for (const r of document.querySelectorAll(".tlx input[type=range]")) {
      const mark = () => { r.dataset.touched = "1"; $(`v_${r.id.slice(4)}`).textContent = r.value; };
      r.addEventListener("input", mark);
      r.addEventListener("change", mark);
    }
  }

  function collect(kind) {
    const answers = {};
    if (kind === "condition") {
      for (let i = 1; i <= 10; i++) {
        const c = document.querySelector(`input[name=sus${i}]:checked`);
        if (!c) return { error: `SUS question ${i} is not answered.` };
        answers[`sus${i}`] = Number(c.value);
      }
      for (const q of TLX) {
        const r = $(`tlx_${q.key}`);
        if (r.dataset.touched !== "1") return { error: `NASA-TLX “${q.title}” is not set (move its slider, even if 50 is right).` };
        answers[`tlx_${q.key}`] = Number(r.value);
      }
      const sus = globalThis.StudyStats.susScore([...Array(10)].map((_, i) => answers[`sus${i + 1}`]));
      const tlx = globalThis.StudyStats.tlxRaw(TLX.map((q) => answers[`tlx_${q.key}`]));
      return { answers, summary: `SUS ${sus}, NASA-TLX ${tlx.toFixed(1)}` };
    }
    const list = kind === "background" ? BACKGROUND : FINAL;
    const prefix = kind === "background" ? "bg" : "final";
    for (const q of list) {
      const v = $(`${prefix}_${q.key}`).value.trim();
      if (!v && (q.options || q.type === "number")) return { error: `“${q.text}” is not answered.` };
      answers[q.key] = v;
    }
    if (kind === "final") {
      const ranks = ["rank_gaze", "rank_head", "rank_mouse"].map((k) => answers[k]);
      if (new Set(ranks).size !== 3) return { error: "Each rank (1, 2, 3) must be used once." };
    }
    return { answers, summary: "" };
  }

  $("kind").addEventListener("change", () => { render($("kind").value); $("msg").textContent = ""; });
  $("form").addEventListener("submit", (e) => {
    e.preventDefault();
    const participant = $("participant").value.trim().toUpperCase();
    if (!/^P\d{2,3}$/.test(participant)) { $("msg").textContent = "Participant ID must look like P01."; return; }
    const kind = $("kind").value;
    const got = collect(kind);
    if (got.error) { $("msg").textContent = got.error; return; }
    const condition = kind === "condition" ? $("condition").value : "";
    const savedAt = new Date().toISOString();
    const rows = rowsFor(participant, kind, condition, got.answers, savedAt);
    const S = globalThis.StudyStats;
    const text = [COLUMNS.join(","), ...rows.map((r) => S.csvLine(COLUMNS.map((k) => r[k])))].join("\r\n") + "\r\n";
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
    a.download = `study-forms-${participant}-${kind}${condition ? "-" + condition : ""}-${savedAt.replace(/[:.]/g, "-").slice(0, 19)}.csv`;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    $("msg").textContent = `Saved ${a.download}. ${got.summary}`;
  });

  render($("kind").value);
})();
