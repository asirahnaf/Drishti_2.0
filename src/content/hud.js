// Drishti 2.0 — Tracking-quality HUD, part 1 (src/content/hud.js)
//
// A camera-style positioning display. Data comes from the gaze frame ("quality"
// events over the private port) and is scored by quality.js.
//
// Design rules (PROGRESS.md, review-fix item 4):
//   • Quiet by default: a small dot while tracking is good. When quality stays fair/poor
//     for 1.5 s a ONE-LINE note slides in (what's wrong + what to do), and leaves after
//     3 s of good tracking. The full card (head position, light, figures) opens only when
//     pinned (Alt+H, voice "show tracking", or the note's Details button).
//   • "hide tracking" keeps even the note closed (saved, every tab) until "show tracking".
//   • Never a dwell target: it sits bottom-left, outside the sidebar's dwell band,
//     and the dwell engine doesn't know it exists. Click-through except the pin button.
//   • Colour is always paired with a shape and a word (● Good / ▲ Fair / ■ Poor).
//   • Honours prefers-reduced-motion.
//   • Lives in a CLOSED shadow root: head pose is personal data, pages can't read it.
//   • Shows positioning + precision only — never a live "accuracy" number.

(() => {
  "use strict";
  const NS = (window.Drishti = window.Drishti || {});

  const EXPAND_AFTER_MS = 1500;
  const COLLAPSE_AFTER_MS = 3000;
  const LEVEL_UI = {
    good: { shape: "●", word: "Good", cls: "good" },
    fair: { shape: "▲", word: "Fair", cls: "fair" },
    poor: { shape: "■", word: "Poor", cls: "poor" },
  };

  const CSS = `
    :host { all: initial; }
    .hud {
      position: fixed; left: 16px; bottom: 16px; z-index: 2147483646;
      font: 13px/1.35 system-ui, -apple-system, "Segoe UI", sans-serif;
      color: #e8eaed; pointer-events: none; display: none;
    }
    .hud.on { display: block; }
    .dot {
      width: 18px; height: 18px; border-radius: 50%;
      background: rgba(20,22,28,.85); border: 2px solid currentColor;
      display: flex; align-items: center; justify-content: center;
      font-size: 10px; box-shadow: 0 2px 8px rgba(0,0,0,.4);
    }
    .card {
      width: 248px; padding: 12px; border-radius: 14px;
      background: rgba(20,22,28,.92); border: 1px solid rgba(255,255,255,.12);
      box-shadow: 0 8px 28px rgba(0,0,0,.45);
      transform-origin: bottom left;
      transition: opacity 220ms ease, transform 220ms ease;
    }
    .hud:not(.expanded) .card { display: none; }
    /* Automatic note: one line, no diagram or figures. */
    .hud.compact .card { width: auto; max-width: 300px; padding: 7px 10px; border-radius: 10px; }
    .hud.compact .row, .hud.compact .meas, .hud.compact .ref, .hud.compact .label { display: none; }
    .hud.compact .tip { margin: 0; min-height: 0; }
    .hud.compact .head { gap: 8px; }
    /* Full card: the tip gets its own line under the title. */
    .hud:not(.compact) .head { flex-wrap: wrap; }
    .hud:not(.compact) .tip { order: 3; flex-basis: 100%; }
    .hud.expanded .dot { display: none; }
    .good { color: #2ecc71; } .fair { color: #f5b041; } .poor { color: #ff6b6b; }
    .head { display: flex; align-items: center; gap: 6px; font-weight: 600; }
    .head .label { flex: 1; color: #e8eaed; }
    .pin {
      pointer-events: auto; cursor: pointer; border: 1px solid rgba(255,255,255,.2);
      background: transparent; color: #cfd3d8; border-radius: 8px; font: inherit;
      font-size: 11px; padding: 2px 7px;
    }
    .pin[aria-pressed="true"] { background: rgba(56,189,248,.18); border-color: #38bdf8; color: #e8eaed; }
    .tip { margin: 6px 0 10px; color: #e8eaed; min-height: 18px; }
    .row { display: flex; gap: 12px; align-items: center; }
    svg.level { flex: none; }
    .level .ring { fill: none; stroke: rgba(255,255,255,.18); stroke-width: 1.5; }
    .level .target { fill: none; stroke-width: 2; stroke-dasharray: 3 3; }
    .level .cross { stroke: rgba(255,255,255,.25); stroke-width: 1; }
    .level .horizon { stroke-width: 2.5; stroke-linecap: round; transition: transform 160ms linear; }
    .level .you { transition: transform 160ms linear; }
    .meters { flex: 1; display: grid; gap: 7px; }
    .info { font-size: 11px; color: #9aa0a6; margin-top: -3px; white-space: nowrap; }
    .info b { font-weight: 600; } .info .warn { color: #f5b041; } .info .bad { color: #ff6b6b; }
    .ref { font-size: 10.5px; color: #80868b; margin-top: 6px; }
    .meas { font-size: 11px; color: #9aa0a6; margin-top: 8px; line-height: 1.4; }
    .meas:empty { display: none; }
    .meas .warn { color: #f5b041; }
    .zoom { font: 600 20px/1 system-ui, sans-serif; letter-spacing: .5px; }
    .zoom small { font-size: 11px; font-weight: 500; color: #9aa0a6; margin-left: 4px; }
    .bar { font-size: 11px; color: #9aa0a6; }
    .bar .track { height: 6px; border-radius: 3px; background: rgba(255,255,255,.12); overflow: hidden; margin-top: 2px; }
    .bar .fill { height: 100%; width: 0; border-radius: 3px; background: #9aa0a6; transition: width 200ms ease; }
    .bar.good .fill { background: #2ecc71; } .bar.fair .fill { background: #f5b041; } .bar.poor .fill { background: #ff6b6b; }
    .na { opacity: .45; }
    @media (prefers-reduced-motion: reduce) {
      .card, .horizon, .you, .fill { transition: none !important; }
    }
  `;

  class TrackingHud {
    constructor() {
      const host = document.createElement("div");
      host.id = "drishti-hud-host";
      host.style.setProperty("all", "initial", "important");
      (document.body || document.documentElement).appendChild(host);
      const root = host.attachShadow({ mode: "closed" });
      root.innerHTML = `
        <style>${CSS}</style>
        <div class="hud" role="status" aria-live="polite">
          <div class="dot fair" title="Tracking quality: waiting for the camera">…</div>
          <div class="card">
            <div class="head">
              <span class="shape fair">…</span>
              <span class="label">Tracking: starting…</span>
              <div class="tip">Waiting for the first camera frames…</div>
              <button class="pin" type="button" aria-pressed="false" title="Keep this panel open (Alt+H)">Pin</button>
            </div>
            <div class="row">
              <svg class="level" width="96" height="96" viewBox="-48 -48 96 96" aria-hidden="true">
                <circle class="ring" r="44"></circle>
                <line class="cross" x1="-44" y1="0" x2="44" y2="0"></line>
                <line class="cross" x1="0" y1="-44" x2="0" y2="44"></line>
                <circle class="target good" r="12" stroke="currentColor"></circle>
                <g class="you good"><line class="horizon" x1="-20" y1="0" x2="20" y2="0" stroke="currentColor"></line>
                  <circle r="5" fill="currentColor"></circle></g>
              </svg>
              <div class="meters">
                <div class="zoom fair">—<small>distance</small></div>
                <div class="info" title="≈ distance from iris size · tracker updates per second · each eye seen open (●) or hidden (○)">—</div>
                <div class="bar light"><span>Light</span><div class="track"><div class="fill"></div></div></div>
                <div class="bar steady"><span>Smoothness</span><div class="track"><div class="fill"></div></div></div>
              </div>
            </div>
            <div class="meas" title="Errors MEASURED against known targets: the last accuracy check or touch-up, and where you recently clicked. Not a live accuracy reading."></div>
            <div class="ref" title="What 'turned', 'closer' and 'further' are measured against">reference: not set yet</div>
          </div>
        </div>`;
      const $ = (s) => root.querySelector(s);
      this.el = {
        hud: $(".hud"), dot: $(".dot"), shape: $(".head .shape"), label: $(".head .label"),
        pin: $(".pin"), tip: $(".tip"), target: $(".target"), you: $(".you"), horizon: $(".horizon"),
        zoom: $(".zoom"), info: $(".info"), light: $(".bar.light"), steady: $(".bar.steady"), ref: $(".ref"), meas: $(".meas"),
      };
      this.el.pin.addEventListener("click", () => this.setPinned(!this.pinned));
      this.pinned = false;
      this.hidden = false; // "hide tracking": no automatic note (the dot stays)
      this.visible = false;
      this.expanded = false;
      this.badSince = 0;
      this.goodSince = 0;
      this.lastTip = "";
    }

    /** Show only while tracking is running. */
    setVisible(on) {
      this.visible = !!on;
      this.el.hud.classList.toggle("on", this.visible);
      if (!on) {
        this.expanded = false;
        this.el.hud.classList.remove("expanded", "compact");
        // A new tracking session starts fresh: the 1.5 s "problem lasts" timer too.
        this.level = null;
        this.badSince = 0;
        this.goodSince = 0;
      }
    }

    /** "hide tracking": never open on its own (pinning still works and clears it). */
    setHidden(on) {
      this.hidden = !!on;
      if (this.hidden) this.pinned = false;
      this.el.pin.setAttribute("aria-pressed", String(this.pinned));
      this._applyExpanded(Date.now());
      return this.hidden;
    }

    setPinned(on) {
      this.pinned = !!on;
      if (this.pinned) this.hidden = false;
      this.el.pin.setAttribute("aria-pressed", String(this.pinned));
      this._applyExpanded(Date.now());
      return this.pinned;
    }

    togglePinned() {
      return this.setPinned(!this.pinned);
    }

    /** @param {object} q  assessQuality() result  @param {object} raw  frame event */
    update(q, raw = {}) {
      if (!this.visible || !q) return;
      // Calibration has its own full-screen overlay; stay out of the way.
      this.el.hud.classList.toggle("on", !raw.calibrating);
      if (raw.calibrating) return;

      const now = Date.now();
      if (q.level === "good") {
        this.badSince = 0;
        if (!this.goodSince) this.goodSince = now;
      } else {
        this.goodSince = 0;
        if (!this.badSince) this.badSince = now;
      }
      this.level = q.level;
      this._applyExpanded(now);
      this._render(q, raw);
    }

    _applyExpanded(now) {
      let next = this.expanded;
      if (this.pinned) next = true;
      else if (this.hidden) next = false;
      else if (this.level && this.level !== "good" && this.badSince && now - this.badSince >= EXPAND_AFTER_MS) next = true;
      else if (this.level === "good" && this.goodSince && now - this.goodSince >= COLLAPSE_AFTER_MS) next = false;
      if (!this.pinned && !this.level) next = false;
      this.expanded = next;
      this.el.hud.classList.toggle("expanded", next);
      this.el.hud.classList.toggle("compact", next && !this.pinned);
      this.el.pin.textContent = this.pinned ? "Unpin" : next ? "Details" : "Pin";
    }

    _render(q, raw = {}) {
      const ui = LEVEL_UI[q.level] || LEVEL_UI.good;
      const setCls = (node, cls) => node.setAttribute("class", node.getAttribute("class").replace(/\b(good|fair|poor)\b/g, "").trim() + " " + cls);

      setCls(this.el.dot, ui.cls);
      this.el.dot.textContent = ui.shape;
      this.el.dot.title = `Tracking: ${ui.word} — ${q.top}`;
      setCls(this.el.shape, ui.cls);
      this.el.shape.textContent = ui.shape;
      this.el.label.textContent = `Tracking: ${ui.word}`;
      if (q.top !== this.lastTip) { // avoid spamming the live region at 5 Hz
        this.el.tip.textContent = q.top;
        this.lastTip = q.top;
      }

      // Level: dot = head offset from the calibration pose (selfie view), line = roll.
      const d = q.deltas;
      const poseOk = !q.issues.some((i) => i.code === "yaw" || i.code === "pitch" || i.code === "roll");
      const poseCls = d ? (poseOk ? "good" : q.issues.find((i) => ["yaw", "pitch", "roll"].includes(i.code)).severity) : "fair";
      setCls(this.el.you, poseCls);
      setCls(this.el.target, poseCls);
      const clamp = (v) => Math.max(-38, Math.min(38, v));
      const x = d ? clamp((-d.yaw / 0.16) * 38) : 0; // selfie view: turn right → dot moves right
      const y = d ? clamp((d.pitch / 0.12) * 38) : 0;
      this.el.you.setAttribute("transform", `translate(${x.toFixed(1)} ${y.toFixed(1)})`);
      this.el.horizon.setAttribute("transform", `rotate(${d ? (-d.roll).toFixed(1) : 0})`);
      this.el.you.classList.toggle("na", !d);

      // Distance as a camera zoom readout: 1.0× = calibration distance.
      if (d) {
        const z = d.zoom;
        const zIssue = q.issues.find((i) => i.code === "near" || i.code === "far");
        setCls(this.el.zoom, zIssue ? zIssue.severity : "good");
        const hint = zIssue ? (zIssue.code === "near" ? "move back" : "move closer") : "distance";
        this.el.zoom.innerHTML = `${z.toFixed(1)}×<small>${hint}</small>`;
      } else {
        const noFace = q.issues.some((i) => i.code === "no-face");
        setCls(this.el.zoom, noFace ? "poor" : "fair");
        this.el.zoom.innerHTML = noFace ? `—<small>no face</small>` : `—<small>setting reference…</small>`;
      }

      // Info line: ≈ cm (iris-based estimate) · sampling rate · per-eye visibility.
      const info = q.info || {};
      const parts = [];
      if (info.distanceCm != null) parts.push(`≈${info.distanceCm} cm`);
      if (info.hz != null) {
        const slow = q.issues.find((i) => i.code === "slow");
        parts.push(`<span class="${slow ? (slow.severity === "poor" ? "bad" : "warn") : ""}">${info.hz} Hz</span>`);
        // What the camera delivered, so a slow tracker can be told apart from a slow camera.
        const cam = Number(raw?.camFps);
        if (Number.isFinite(cam)) parts.push(`camera ${Math.round(cam)} fps`);
      }
      // Steady pointer (eye gaze): the raw shake vs what is left after the fixation filter.
      if (Number.isFinite(raw?.steadyPx) && Number.isFinite(raw?.precisionPx)) {
        parts.push(`shake ${Math.round(raw.precisionPx)} → <b>${Math.round(raw.steadyPx)} px</b>`);
      }
      if (info.eyes) {
        const eyeIssue = q.issues.find((i) => i.code === "one-eye" || i.code === "eyes-closed");
        const pips = info.eyes.map((open) => (open ? "●" : "○")).join("");
        parts.push(`eyes <b class="${eyeIssue ? (eyeIssue.severity === "poor" ? "bad" : "warn") : ""}">${pips}</b>`);
      }
      this.el.info.innerHTML = parts.length ? parts.join(" · ") : "—";

      // Where the reference pose came from: a fresh calibration, one reused from an
      // earlier page, or (head mode) the first seconds of tracking.
      const at = Number.isFinite(raw.baselineAt)
        ? new Date(raw.baselineAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
      const refText = {
        calibration: `reference: your pose at calibration (${at})`,
        restored: `reference: reused calibration made ${at}`,
        auto: `reference: your pose when tracking started (${at})`,
      }[raw.baselineSource] || "reference: not set yet";
      if (this.el.ref.textContent !== refText) this.el.ref.textContent = refText;

      this._bar(this.el.light, q.meters.light, q.issues.find((i) => i.code === "dark" || i.code === "bright"));
      this._bar(this.el.steady, q.meters.steady, q.issues.find((i) => i.code === "jitter"));
    }

    /**
     * HUD part 2: measured error figures (never a live accuracy claim).
     * @param {{measured?:{px:number, source:string}|null, clicks?:object|null, arrow?:string, mode?:string}} m
     *   clicks = drift.ClickDrift#summary()
     */
    setMeasured({ measured = null, clicks = null, arrow = "", mode = "gaze" } = {}) {
      const node = this.el.meas;
      if (mode !== "gaze") { if (this._measHtml) node.textContent = this._measHtml = ""; return; }
      const SRC = { check: "accuracy check", calibration: "calibration check", touchup: "touch-up", restored: "when calibrated" };
      const lines = [];
      lines.push(measured
        ? `Measured error: ≈${Math.round(measured.px)} px (${SRC[measured.source] || measured.source})`
        : `Measured error: not since the last change — say “check accuracy”`);
      if (clicks) {
        const from = [clicks.mouse ? `${clicks.mouse} clicks` : "", clicks.dwell ? `${clicks.dwell} dwells` : ""].filter(Boolean).join(" + ");
        const dir = clicks.consistent && arrow ? `, mostly ${arrow}` : "";
        const tip = clicks.suggest ? ` — say “touch up”` : "";
        lines.push(`<span class="${clicks.suggest ? "warn" : ""}">Recent clicks: ≈${Math.round(clicks.errPx)} px off${dir} (${from})${tip}</span>`);
      }
      const html = lines.join("<br>");
      if (this._measHtml !== html) node.innerHTML = this._measHtml = html; // no live-region spam
    }

    _bar(node, value, issue) {
      const fill = node.querySelector(".fill");
      node.classList.toggle("na", value == null);
      node.setAttribute("class", `bar ${node.classList.contains("light") ? "light" : "steady"} ${value == null ? "na" : issue ? issue.severity : "good"}`);
      // Keep a visible sliver when the reading is bad, so the red is never invisible.
      const pct = value == null ? 0 : Math.max(issue ? 8 : 0, Math.round(value * 100));
      fill.style.width = `${pct}%`;
    }
  }

  NS.TrackingHud = TrackingHud;
  if (typeof module !== "undefined" && module.exports) module.exports = { TrackingHud };
})();
