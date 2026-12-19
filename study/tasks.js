// Tara study — task page (measurement phase). Runs the timed tasks of one
// condition and saves one CSV row per trial. The pure parts (task plan, scroll-step
// counting, row format) are exported for tests/study-tasks.test.js.
"use strict";
(() => {
  const COLUMNS = [
    "participant", "condition", "task", "block", "trial", "target", "started_at", "ended_at", "duration_ms",
    "completed", "timed_out", "skipped", "scroll_steps", "reversals", "overshoots", "wrong_clicks",
    "text", "reference", "viewport_w", "viewport_h",
    "session", // when this condition's session started: the analysis keeps only the latest one
  ];
  const LINKS = ["Rainfall", "Volcano", "Glacier", "Harbour", "Lighthouse", "Orchard",
    "Desert", "Canyon", "Meadow", "Island", "Waterfall", "Forest"];
  // Fixed targets, so every participant gets the same trials.
  const LINK_TARGETS = {
    dwell: ["Volcano", "Orchard", "Island", "Canyon", "Harbour"],
    voice: ["Glacier", "Meadow", "Desert", "Lighthouse", "Forest"],
    mouse: ["Waterfall", "Rainfall", "Canyon", "Orchard", "Island"],
  };
  const SCROLL_TARGETS = [7, 3, 10]; // section numbers: down far, back up, down again
  const SENTENCES = [
    "The library opens at nine in the morning",
    "Please send me the weather report for tomorrow",
  ];
  const SECTIONS = 12;
  const MS = { countdown: 3000, hold: 1000, read: 30000, scrollMax: 90000, linkMax: 60000, dictMax: 120000, stepGap: 250 };

  /** The parts of one condition, in order. */
  function blocksFor(condition) {
    const scroll = { task: "scroll", block: "scroll", trials: SCROLL_TARGETS.map((n) => ({ target: `section ${n}`, section: n })) };
    const read = { task: "reading", block: "reading", trials: [{ target: "no scrolling for 30 s" }] };
    const links = (block) => ({ task: "links", block, trials: LINK_TARGETS[block].map((name) => ({ target: name })) });
    switch (condition) {
      case "gaze":
      case "head": return [scroll, read, links("dwell"), links("voice")];
      case "mouse": return [scroll, read, links("mouse")];
      case "dictation": return [{ task: "dictation", block: "voice", trials: SENTENCES.map((s) => ({ target: s })) }];
      default: return [];
    }
  }

  /**
   * Counts scroll "steps": bursts of scrolling separated by a pause of more than
   * gapMs (one dwell on Up/Down = one smooth scroll = one step), and reversals:
   * a step in the opposite direction to the previous one.
   */
  function makeStepCounter(gapMs = MS.stepGap) {
    const c = { steps: 0, reversals: 0, lastDir: 0, lastAt: -Infinity, lastY: null };
    c.feed = (y, t) => {
      if (c.lastY === null) { c.lastY = y; return; }
      const dy = y - c.lastY;
      c.lastY = y;
      if (!dy) return;
      if (t - c.lastAt > gapMs) {
        c.steps++;
        const dir = Math.sign(dy);
        if (c.lastDir && dir !== c.lastDir) c.reversals++;
        c.lastDir = dir;
      }
      c.lastAt = t;
    };
    c.reset = (y) => { c.steps = 0; c.reversals = 0; c.lastDir = 0; c.lastAt = -Infinity; c.lastY = y; };
    return c;
  }

  /** One CSV row, in COLUMNS order. */
  function rowCells(r) {
    return COLUMNS.map((k) => (r[k] === undefined || r[k] === null ? "" : r[k]));
  }

  const core = { COLUMNS, LINKS, LINK_TARGETS, SCROLL_TARGETS, SENTENCES, MS, blocksFor, makeStepCounter, rowCells };
  if (typeof module !== "undefined" && module.exports) { module.exports = core; return; }

  // ---------------------------------------------------------------- page --------
  const $ = (id) => document.getElementById(id);
  const S = globalThis.StudyStats;
  const STORE = "tara-study-rows";
  const ui = {
    bar: $("bar"), instruction: $("instruction"), status: $("status"), setup: $("setup"),
    article: $("article"), linksPanel: $("linksPanel"), links: $("links"),
    dictPanel: $("dictPanel"), dictBox: $("dictBox"), endPanel: $("endPanel"),
  };

  const FILLER = [
    "Rivers carry water from the hills to the sea, and towns grew up where they could be crossed.",
    "Early maps were drawn by hand, and every copy was slightly different from the one before.",
    "A good bridge spreads its weight so that no single part has to carry too much.",
    "In spring the fields turn green within a few weeks, and the first flowers open along the paths.",
    "Markets were held once a week, and people walked for hours to buy and sell what they had grown.",
    "Lighthouses were built on rocky coasts, each with its own pattern of flashes so ships could tell them apart.",
    "The oldest trees in the forest are hundreds of years old and have survived storms, fires and dry summers.",
    "Railways changed how far people could travel in a day, and clocks across a country were set to one time.",
  ];
  function buildArticle() {
    const parts = [];
    for (let n = 1; n <= SECTIONS; n++) {
      const paras = [0, 1, 2, 3].map((k) => `<p>${FILLER[(n + k) % FILLER.length]} ${FILLER[(n * 3 + k) % FILLER.length]}</p>`);
      parts.push(`<section class="part" id="section-${n}"><h2>Section ${n}</h2>${paras.slice(0, 2).join("")}` +
        `<div class="target-box">★ TARGET</div>${paras.slice(2).join("")}</section>`);
    }
    ui.article.innerHTML = parts.join("");
  }
  function buildLinks() {
    ui.links.innerHTML = LINKS.map((n) => `<a href="#go-${n.toLowerCase()}" data-name="${n}">${n}</a>`).join("");
  }

  const say = (text, status = "") => { ui.instruction.textContent = text; ui.status.textContent = status; };
  const show = (panel) => {
    for (const p of [ui.setup, ui.article, ui.linksPanel, ui.dictPanel, ui.endPanel]) p.hidden = p !== panel;
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  let session = null; // { participant, condition, blocks, rows }
  let trial = null;   // the running trial
  let waitKey = null; // resolves on Ctrl+Enter between parts

  const steps = makeStepCounter();
  let ignoreScrollUntil = 0;
  addEventListener("scroll", () => {
    const t = performance.now();
    if (t < ignoreScrollUntil) { steps.lastY = scrollY; return; }
    steps.feed(scrollY, t);
  }, { passive: true });
  function jumpTo(y) {
    ignoreScrollUntil = performance.now() + 400; // our own jump is not a participant step
    scrollTo({ top: y, behavior: "instant" });
    steps.reset(y);
  }

  function saved() { try { return JSON.parse(localStorage.getItem(STORE) || "[]"); } catch (_) { return []; } }
  function keep(row) {
    const all = saved();
    all.push(row);
    try { localStorage.setItem(STORE, JSON.stringify(all)); } catch (_) {}
  }
  function download(rows, name) {
    const text = [COLUMNS.join(","), ...rows.map((r) => S.csvLine(rowCells(r)))].join("\r\n") + "\r\n";
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }
  const stamp = () => new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);

  document.addEventListener("keydown", (e) => {
    if (!(e.ctrlKey && e.key === "Enter")) return;
    e.preventDefault();
    if (waitKey) { const w = waitKey; waitKey = null; w(); return; }
    if (trial && !trial.done) trial.finish(trial.task === "dictation" ? "manual" : "skipped");
  }, true);

  ui.links.addEventListener("click", (e) => {
    const a = e.target.closest("a[data-name]");
    if (!a) return;
    e.preventDefault();
    if (!trial || trial.done || trial.task !== "links") return;
    if (a.dataset.name === trial.target) trial.finish("completed");
    else trial.wrong++;
  });

  /** Run one trial: countdown, then poll until it completes, times out or is skipped. */
  function runTrial(block, spec, index) {
    return new Promise((resolve) => {
      const t = {
        task: block.task, block: block.block, target: spec.target, wrong: 0, overshoots: 0, done: false,
        startedAt: null, t0: 0, finish: null,
      };
      const max = { scroll: MS.scrollMax, reading: MS.read, links: MS.linkMax, dictation: MS.dictMax }[block.task];
      let timer = null, visibleSince = 0, wasVisible = false;
      t.finish = (how) => {
        if (t.done) return;
        t.done = true;
        clearInterval(timer);
        const end = performance.now();
        const ended = new Date();
        const row = {
          participant: session.participant, condition: session.condition, task: t.task, block: t.block,
          trial: index + 1, target: t.target, started_at: t.startedAt.toISOString(), ended_at: ended.toISOString(),
          duration_ms: Math.round(end - t.t0),
          completed: how === "completed" || how === "manual" || (t.task === "reading" && how === "timeout") ? 1 : 0,
          timed_out: how === "timeout" && t.task !== "reading" ? 1 : 0,
          skipped: how === "skipped" ? 1 : 0,
          scroll_steps: t.task === "scroll" || t.task === "reading" ? steps.steps : "",
          reversals: t.task === "scroll" ? steps.reversals : "",
          overshoots: t.task === "scroll" ? t.overshoots : "",
          wrong_clicks: t.task === "links" ? t.wrong : "",
          text: t.task === "dictation" ? ui.dictBox.value : "",
          reference: t.task === "dictation" ? t.target : "",
          viewport_w: innerWidth, viewport_h: innerHeight,
          session: session.id,
        };
        session.rows.push(row);
        keep(row);
        const word = { completed: "Done", manual: "Done", timeout: t.task === "reading" ? "Done" : "Time is up", skipped: "Skipped" }[how];
        say(`${word}.`, "");
        setTimeout(resolve, 1200);
      };
      trial = t;

      (async () => {
        // Prepare the screen for this trial, then count down.
        if (t.task === "scroll") {
          for (const s of ui.article.querySelectorAll("section.part")) s.classList.toggle("is-target", Number(s.id.slice(8)) === spec.section);
          if (index === 0) jumpTo(0);
        } else if (t.task === "reading") {
          for (const s of ui.article.querySelectorAll("section.part")) s.classList.remove("is-target");
          jumpTo(0);
        } else if (t.task === "links") {
          jumpTo(0);
        } else if (t.task === "dictation") {
          ui.dictBox.value = "";
          jumpTo(0);
        }
        const what = {
          scroll: `Scroll until the yellow ★ TARGET box is fully on screen, and keep it there.`,
          reading: `Read the text below silently. Do not scroll.`,
          links: {
            dwell: `Open the link “${t.target}” — use the Links button on the right.`,
            voice: `Open the link “${t.target}” by voice — say “show links”, then “click” and its number.`,
            mouse: `Click the link “${t.target}” with the mouse.`,
          }[t.block],
          dictation: `Say “dictate”, then: “${t.target}”. Then say “done”.`,
        }[t.task];
        for (let k = MS.countdown / 1000; k > 0; k--) {
          say(what, `Trial ${index + 1} of ${block.trials.length} — starting in ${k}…`);
          await sleep(1000);
        }
        if (t.task === "dictation") ui.dictBox.focus();
        // Count from the start of the trial for every trial (trial 1 used to include
        // scrolling during the countdown).
        if (t.task === "scroll") steps.reset(scrollY);
        if (t.task === "reading") steps.reset(scrollY);
        t.startedAt = new Date();
        t.t0 = performance.now();
        say(what, `Trial ${index + 1} of ${block.trials.length}`);

        timer = setInterval(() => {
          const now = performance.now();
          if (now - t.t0 >= max) { t.finish("timeout"); return; }
          if (t.task === "scroll") {
            const box = ui.article.querySelector("section.is-target .target-box").getBoundingClientRect();
            const top = ui.bar.getBoundingClientRect().bottom;
            const visible = box.top >= top && box.bottom <= innerHeight;
            if (visible && !wasVisible) visibleSince = now;
            if (!visible && wasVisible) t.overshoots++;
            wasVisible = visible;
            if (visible && now - visibleSince >= MS.hold) t.finish("completed");
          } else if (t.task === "dictation") {
            if (ui.dictBox.value.trim() && S.wer(t.target, ui.dictBox.value) === 0) t.finish("completed");
          }
        }, 100);
      })();
    });
  }

  async function runSession() {
    const intro = {
      scroll: "Scrolling: 3 targets. Use Up and Down on the right.",
      reading: "Reading: 30 seconds of reading without scrolling.",
      links: {
        dwell: "Links by dwell: 5 links, using the Links button on the right.",
        voice: "Links by voice: 5 links, with “show links” and “click” + number.",
        mouse: "Links with the mouse: 5 links.",
      },
      dictation: "Dictation: 2 sentences, spoken into the text box.",
    };
    for (const [i, block] of session.blocks.entries()) {
      const text = block.task === "links" ? intro.links[block.block] : intro[block.task];
      show(block.task === "links" ? ui.linksPanel : block.task === "dictation" ? ui.dictPanel : ui.article);
      jumpTo(0);
      say(`Part ${i + 1} of ${session.blocks.length} — ${text}`, "Waiting for the experimenter (Ctrl + Enter).");
      await new Promise((r) => { waitKey = r; });
      for (const [k, spec] of block.trials.entries()) await runTrial(block, spec, k);
      trial = null;
    }
    show(ui.endPanel);
    say(`All parts done — thank you!`, `${session.rows.length} trials recorded.`);
    const name = `study-tasks-${session.participant}-${session.condition}-${stamp()}.csv`;
    download(session.rows, name);
    $("download").onclick = () => download(session.rows, name);
  }

  ui.setup.addEventListener("submit", (e) => {
    e.preventDefault();
    const participant = $("participant").value.trim().toUpperCase();
    const condition = $("condition").value;
    if (!/^P\d{2,3}$/.test(participant)) { say("Participant ID must look like P01."); return; }
    session = { id: new Date().toISOString(), participant, condition, blocks: blocksFor(condition), rows: [] };
    // Disable the setup fields so "dictate" and the link picker never pick them.
    for (const el of ui.setup.querySelectorAll("input, select, button")) el.disabled = true;
    runSession();
  });
  // Backup download: only the participant whose ID is typed in (the browser keeps
  // every session ever run here, and other people's rows must not end up in this
  // participant's folder).
  $("saveNow").addEventListener("click", () => {
    const pid = $("participant").value.trim().toUpperCase();
    if (!/^P\d{2,3}$/.test(pid)) { say("Type the participant ID first (like P01), then download."); return; }
    const rows = saved().filter((r) => r.participant === pid);
    if (!rows.length) { say(`Nothing saved for ${pid} in this browser.`); return; }
    download(rows, `study-tasks-${pid}-saved-${stamp()}.csv`);
  });

  buildArticle();
  buildLinks();
})();
