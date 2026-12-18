// Drishti 2.0 — Gaze controller (content-script side, plan §3 gaze loop, §2 calibration)
//
// The eye-tracking engine (WebGazer + MediaPipe FaceMesh) does NOT run here anymore.
// It runs in an extension-origin iframe (src/gaze/frame.html) so its relative model
// path and injected scripts live under a chrome-extension:// origin + our CSP,
// instead of the host page's (which caused the 404 + CSP failures in the first cut).
//
// This controller:
//   • injects that invisible, click-through, full-viewport iframe once
//   • starts/stops it and relays gaze coords → onGaze(x, y) (the SAME dwell input
//     the mouse uses, so hover → ring → fire is identical)
//   • runs the on-page calibration (9 dots, cursor hidden) and validation dots;
//     the frame records the samples because it sees every camera frame
//   • reuses a recent saved calibration on new pages (restoreCalibration)

(() => {
  "use strict";
  const NS = (window.Drishti = window.Drishti || {});
  const MSG_NS = "drishti-gaze"; // runtime port name shared with src/gaze/frame.js
  const FRAME_PATH = "src/gaze/frame.html";
  const CAL = NS.calibration; // src/content/calibration.js (loaded before this file)

  const CALIB_CANCELLED = Symbol("calibration cancelled");
  const MOVE_MS = 320;          // dot glides to its next spot (eyes can follow it)
  const DOT_TIMEOUT_MS = 8000;  // no face at all for this long → move on
  const RESULT_MS = 8000;       // how long the accuracy card stays up (Space/Esc closes it)
  const RING_LEN = 125.66;      // circumference of the progress ring (r = 20)
  let runCounter = 0;
  /** ID of one validation run; ties the card, tara-accuracy and tara-samples rows together. */
  const newRunId = () => `r${Date.now().toString(36)}-${(++runCounter).toString(36)}`;
  const HOLD_TEXT = {
    "no-face": "can't see your face, check the camera",
    blink: "keep your eyes open",
    "head-moving": "hold your head still",
    "eyes-moving": "keep looking at the dot",
  };

  const CALIB_CSS = `
    .help {
      position: absolute; top: 16px; left: 50%; transform: translateX(-50%);
      color: #fff; font: 600 15px system-ui, sans-serif; background: rgba(12,14,20,0.92);
      padding: 8px 14px; border-radius: 10px; text-align: center; max-width: 80vw;
      box-shadow: 0 4px 12px rgba(0,0,0,0.3);
    }
    .help:empty { display: none; }
    .target {
      position: absolute; left: 50%; top: 50%; width: 48px; height: 48px;
      transform: translate(-50%, -50%); display: flex; align-items: center; justify-content: center;
      transition: left ${MOVE_MS}ms ease-in-out, top ${MOVE_MS}ms ease-in-out;
      pointer-events: none;
    }
    .ring { position: absolute; inset: 0; width: 100%; height: 100%; transform: rotate(-90deg); }
    .ring .track { stroke: rgba(255,255,255,0.18); stroke-width: 3.5; fill: none; }
    .ring .fill {
      stroke: #2ecc71; stroke-width: 3.5; fill: none; stroke-linecap: round;
      stroke-dasharray: ${RING_LEN}px; transition: stroke-dashoffset 80ms linear, stroke 150ms;
    }
    .core {
      width: 16px; height: 16px; border-radius: 50%; background: #e74c3c; border: 2px solid #fff;
      box-shadow: 0 2px 8px rgba(0,0,0,0.5); transition: transform 450ms ease-out, background 150ms;
    }
    .target::after { /* pinpoint centre to fixate on */
      content: ""; position: absolute; width: 4px; height: 4px; border-radius: 50%; background: #fff;
    }
    .target.moving .core { transform: scale(1.5); }
    .target.settle .core, .target.record .core, .target.hold .core { transform: scale(0.7); }
    .target.hold .ring .fill { stroke: #f1c40f; }
    .target.validate .ring { display: none; }
    .target.validate .core { background: #fff; border-color: #38bdf8; }
    .target.validate::after { background: #0b1220; }
    .cursor {
      position: absolute; width: 22px; height: 22px; border-radius: 50%; display: none;
      background: rgba(56,189,248,0.4); border: 2px solid #38bdf8; transform: translate(-50%, -50%);
      pointer-events: none;
    }
    .card {
      display: none; position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%);
      min-width: 300px; max-width: 86vw; padding: 18px 22px; border-radius: 14px;
      background: rgba(12,14,20,0.95); color: #fff; font: 15px/1.45 system-ui, sans-serif;
      text-align: center; box-shadow: 0 8px 30px rgba(0,0,0,0.5);
    }
    .card .title { font-weight: 700; font-size: 18px; margin-bottom: 6px; }
    .card .big { font-weight: 600; font-size: 16px; }
    .card .small { opacity: 0.8; font-size: 13px; margin-top: 4px; }
    .card .fine { opacity: 0.6; font-size: 11px; margin-top: 6px; }
    /* Card actions: big buttons that fire by dwell (gaze or mouse), click, voice or key. */
    .actions { display: flex; gap: 12px; justify-content: center; margin-top: 14px; }
    .act {
      position: relative; overflow: hidden; min-width: 150px; padding: 16px 26px; border-radius: 12px;
      border: 2px solid #38bdf8; background: #12324a; color: #fff; cursor: pointer;
      font: 700 18px system-ui, sans-serif;
    }
    .act.secondary { border-color: #9aa4b2; background: #262b33; }
    .act .fillbar { position: absolute; left: 0; bottom: 0; height: 100%; width: 0; background: rgba(46,204,113,0.45); pointer-events: none; }
    .act span { position: relative; }
    .countdown { height: 4px; border-radius: 2px; background: rgba(255,255,255,0.15); margin-top: 12px; overflow: hidden; }
    .countdown i { display: block; height: 100%; width: 100%; background: #38bdf8; transform-origin: left; }
    .plot { display: block; margin: 10px auto 4px; background: rgba(255,255,255,0.04); border-radius: 6px; }
    .plot .frame { fill: none; stroke: rgba(255,255,255,0.25); }
    .plot .sample.ok { fill: rgba(56,189,248,0.55); }
    .plot .sample.bad { fill: rgba(255,107,107,0.6); }
    .plot .tgt { fill: none; stroke-width: 1.5; }
    .plot .tgt.ok { stroke: #2ecc71; } .plot .tgt.bad { stroke: #ff6b6b; }
    .plot .err { stroke-width: 1.2; stroke-dasharray: 3 2; }
    .plot .err.ok { stroke: #9be7ff; } .plot .err.bad { stroke: #ff9f9f; }
    .plot .mean { fill: none; stroke-width: 1.5; }
    .plot .mean.ok { stroke: #fff; } .plot .mean.bad { stroke: #ffd1d1; }
    @media (prefers-reduced-motion: reduce) {
      .target, .core, .ring .fill { transition: none; }
    }
  `;

  const ext =
    window.Drishti?.platform?.ext ||
    (typeof chrome !== "undefined" ? chrome : browser);

  /** 128-bit hex token. getRandomValues works on http:// pages too (randomUUID does not). */
  function randomToken() {
    const b = new Uint8Array(16);
    crypto.getRandomValues(b);
    return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  }

  /** Refuse a port: say "rejected" (so the frame stops retrying), then close it.
   *  The short delay lets the message arrive before the disconnect. */
  function rejectPort(port) {
    try { port.postMessage({ evt: "rejected" }); } catch (_) {}
    setTimeout(() => { try { port.disconnect(); } catch (_) {} }, 100);
  }

  /**
   * Append a host element with a CLOSED shadow root and return that root. Page
   * scripts get null from host.shadowRoot, so they cannot read or query what is
   * inside (gaze frame, calibration dots + live calibration cursor).
   */
  function mountClosed(id) {
    const host = document.createElement("div");
    host.id = id;
    host.style.setProperty("all", "initial", "important");
    (document.body || document.documentElement).appendChild(host);
    return host.attachShadow({ mode: "closed" });
  }

  class GazeController {
    /**
     * @param {object} opts
     * @param {(x:number,y:number,mode?:string)=>void} opts.onGaze  viewport gaze coords
     * @param {()=>void} opts.onCalibComplete calibration finished
     * @param {(state:object)=>void} opts.onAudioState audio gate and RNNoise VAD state
     * @param {string} [opts.trackingMode] "gaze" or "head"
     * @param {(msg:string, ms?:number)=>void} opts.toast  user-facing status
     * @param {(rep:object, info:object)=>void} [opts.onValidation] accuracy report after validation dots
     * @param {(info:object)=>void} [opts.onRestored] a saved calibration was reused on this page
     * @param {()=>void} [opts.onPointerStop] the tracker stopped driving the pointer (face lost,
     *   tracking off, calibration/accuracy overlay open): drop its last point so nothing dwells
     */
    constructor({ onGaze, onCalibComplete, onAudioState, onQuality, onValidation, onRestored, onPointerStop, trackingMode = "gaze", smoothing = "off", headSensitivity = "normal", toast }) {
      this.onGaze = onGaze || (() => {});
      this.onQuality = onQuality || (() => {});
      this.onValidation = onValidation || (() => {});
      this.onRestored = onRestored || (() => {});
      this.onPointerStop = onPointerStop || (() => {});
      this._enabling = null; // in-flight enable(): concurrent callers share it
      this._reqSeq = 0;
      this.lastResumeFailure = null; // why the last automatic resume could not reuse a calibration
      this.calibSource = null; // {kind:"fresh"|"restored", id, ageMin} of the gaze model in use
      this._valDist = null; // iris distances collected during validation frames
      this._valDistOn = false;
      this._resultShowing = false;
      this._replyWaiters = {}; // evt name → resolver, for _request()
      this._calibSession = null;
      this._onCalibProgress = null;
      this._onValidateSample = null;
      // HUD part 2: bumped whenever the gaze model or its offset changes (calibration,
      // touch-up, recenter, restore, mode switch). Click errors and accuracy figures
      // from an older epoch describe a pointer that no longer exists.
      this.modelEpoch = 0;
      this.lastAccuracy = null; // {px, source, epoch}: last measured error of THIS setup
      this._resultKey = null;   // key that closed the last result card
      this.onCalibComplete = onCalibComplete || (() => {});
      this.onAudioState = onAudioState || (() => {});
      this.trackingMode = trackingMode; // "gaze" or "head"
      // Plan item G: WebGazer ridge smoothing level (off / low / medium / high).
      this.smoothing = CAL ? CAL.smoothingLevel(smoothing) : "off";
      // Head Motion sensitivity (settings page / voice): scales how far the head must turn.
      this.headSensitivity = CAL ? CAL.headSensitivityLevel(headSensitivity) : "normal";
      this.recenterOffsetX = 0;
      this.recenterOffsetY = 0;
      this.lastRawX = window.innerWidth / 2;
      this.lastRawY = window.innerHeight / 2;
      this.toast = toast || (() => {});
      this.running = false;
      this.iframe = null;
      this._frameReady = null; // Promise resolved when the frame's port says hello
      this._frameUrl = ext.runtime.getURL(FRAME_PATH);
      this._nonce = null; // per-session secret, only visible inside our closed shadow root
      this._port = null; // authenticated runtime port to the gaze frame
      this._overlay = null;
      this._onConnect = this._onConnect.bind(this);
      this._startWaiters = null; // {resolve} for the pending start() round-trip
    }

    /**
     * Inject the extension-origin gaze iframe (once) and wait for its port to connect.
     *
     * Privacy (review problem 3): the frame and this script talk ONLY over an
     * extension runtime port, which page scripts cannot see — not window.postMessage,
     * which every script on the page can read and send. The iframe lives in a CLOSED
     * shadow root, so the page cannot read its src (and the nonce in its #hash), and
     * cannot find it with querySelector or window.frames. A frame only gets commands
     * after proving it knows the nonce.
     */
    _ensureFrame() {
      if (this._frameReady) return this._frameReady;

      ext.runtime.onConnect.addListener(this._onConnect);
      this._nonce = randomToken();

      this._frameReady = new Promise((resolve, reject) => {
        const iframe = document.createElement("iframe");
        iframe.src = `${this._frameUrl}#${this._nonce}`;
        iframe.allow = "camera; microphone";
        // Full viewport so WebGazer's coord clamping == the visible viewport.
        // Invisible + click-through: it must never intercept the user's input.
        iframe.style.cssText = [
          "position:fixed", "inset:0",
          "width:100vw", "height:100vh",
          "border:0", "margin:0", "padding:0",
          "background:transparent",
          // Must match frame.html's color-scheme, or pages that support dark mode
          // (Google) get an opaque white frame covering everything.
          "color-scheme:light",
          "pointer-events:none",
          "z-index:2147483645", // just under the sidebar (…647) + calibration (…646)
        ].join(";");
        this._loadTimer = setTimeout(
          () => reject(new Error("gaze frame did not load")),
          10000
        );
        this._resolveLoaded = resolve;
        mountClosed("drishti-gaze-host").appendChild(iframe);
        this.iframe = iframe;
      });
      return this._frameReady;
    }

    /** A runtime port opened toward this tab. Accept only our own, authenticated frame. */
    _onConnect(port) {
      if (port.name !== MSG_NS) return;
      const sender = port.sender || {};
      const fromOurFrame =
        sender.id === ext.runtime.id && String(sender.url || "").startsWith(this._frameUrl);
      if (!fromOurFrame || this._port) {
        // Not our frame, or we already have one: refuse, and tell it not to retry.
        rejectPort(port);
        return;
      }

      let authed = false;
      port.onMessage.addListener((d) => {
        if (!d || typeof d !== "object") return;
        if (!authed) {
          if (d.evt === "hello" && d.nonce === this._nonce && !this._port) {
            authed = true;
            this._port = port;
            port.postMessage({ evt: "welcome" });
            this._handleEvent({ evt: "loaded" });
          } else {
            rejectPort(port);
          }
          return;
        }
        this._handleEvent(d);
      });
      port.onDisconnect.addListener(() => {
        void ext.runtime.lastError; // silence "port closed" noise
        if (this._port === port) this._port = null;
      });
    }

    _post(cmd, extra = {}) {
      if (!this._port) return;
      try {
        this._port.postMessage({ cmd, ...extra });
      } catch (err) {
        console.warn("[Drishti] gaze frame port unavailable:", err?.message || err);
        this._port = null;
      }
    }

    _handleEvent(d) {
      if (!d.evt) return;

      switch (d.evt) {
        case "loaded":
          clearTimeout(this._loadTimer);
          this._resolveLoaded?.(true);
          break;
        case "gaze":
          // Validation dots measure what the user actually gets: tracker output plus
          // any recenter offset (before the smoothing filter in content.js).
          this._onValidateSample?.(d.x + this.recenterOffsetX, d.y + this.recenterOffsetY, d.seq);
          this._onCardPoint?.(d.x + this.recenterOffsetX, d.y + this.recenterOffsetY, "gaze");
          if (this.running && !this._isCalibrating) {
            this.lastRawX = d.x;
            this.lastRawY = d.y;
            const finalX = Math.max(0, Math.min(window.innerWidth, d.x + this.recenterOffsetX));
            const finalY = Math.max(0, Math.min(window.innerHeight, d.y + this.recenterOffsetY));
            this.onGaze(finalX, finalY, d.mode);
          }
          break;
        case "calibGaze":
          // Predictions streamed during calibration: used ONLY by the validation dots.
          if (this._isCalibrating) this._onValidateSample?.(d.x, d.y, d.seq);
          break;
        case "faceLost":
          if (this.running) this.onPointerStop();
          break;
        case "calibProgress":
        case "calibPointDone":
          this._onCalibProgress?.(d);
          break;
        case "quality":
          // Tracking-quality measurements for the HUD (only while tracking runs)
          if (this._valDist && this._valDistOn && Number.isFinite(d.distanceCm)) this._valDist.push(d.distanceCm);
          if (this.running) this.onQuality(d);
          break;
        case "speech":
          // Speech recognition running in the frame (voice.js FrameRecognizer listens).
          this.onSpeech?.(d);
          break;
        case "audioState":
          if (this.onAudioState) {
            this.onAudioState(d);
          }
          break;
        case "audioReady":
          console.info("[Drishti GazeBridge] Audio processor ready in frame");
          break;
        case "audioError":
          console.warn("[Drishti GazeBridge] Audio processor error in frame:", d.error);
          break;
        case "audioStopped":
          break;
        case "status":
          NS.log?.(`[Drishti] ${d.msg}`);
          break;
        case "toast":
          NS.log?.(`[Drishti Toast] ${d.msg}`);
          this.toast(d.msg, d.ms);
          break;
        case "ready":
          if (!this._startWaiters && !this.running) {
            this._post("stop"); // a start we already gave up on (timed out): camera off
            break;
          }
          this._startWaiters?.resolve(true);
          this._startWaiters = null;
          break;
        case "error": {
          const e = new Error(d.message || "gaze error");
          e.camName = d.name || ""; // DOMException name from the frame's preflight
          this._startWaiters?.resolve(e);
          this._startWaiters = null;
          break;
        }
        case "stopped":
          /* acknowledged in disable() */
          break;
        default:
          // Replies to _request() (e.g. "calibRestored"), matched by request id
          this._replyWaiters[`${d.evt}:${d.reqId}`]?.(d);
      }
    }

    /**
     * Turn gaze/head tracking ON: load frame, start camera+model.
     * @param {object} [o]
     * @param {boolean} [o.resume] automatic resume on page load / tab switch: reuse a
     *   saved calibration, but never pop calibration dots up uninvited
     * @param {boolean} [o.forceCalibrate] skip the saved calibration ("calibrate")
     */
    enable(opts = {}) {
      if (this.running && !this._enabling) return Promise.resolve(true);
      // One start at a time: a second caller (voice "calibrate" during an automatic
      // resume, a double click) gets the same promise instead of a second camera start.
      if (!this._enabling) this._enabling = this._enable(opts).finally(() => { this._enabling = null; });
      return this._enabling;
    }

    async _enable({ resume = false, forceCalibrate = false } = {}) {
      if (this.running) return true;
      this.lastResumeFailure = null;
      const startMode = this.trackingMode;
      if (!resume) this.toast(startMode === "head" ? "Starting camera for head tracking…" : "Starting camera for gaze…", 3000);

      try {
        await this._ensureFrame();
      } catch (err) {
        console.error("[Drishti] tracking frame load failed:", err);
        this.toast("Tracking engine could not load — mouse still works", 6000);
        return false;
      }

      // Automatic resume in eye-gaze mode: check the saved calibration BEFORE opening
      // the camera, so a page with nothing to reuse never flashes the camera light.
      if (resume && startMode === "gaze" && !forceCalibrate) {
        const peek = await this._request("calibPeek", "calibPeeked");
        if (!peek?.ok) {
          this.lastResumeFailure = peek?.reason || "error";
          const why = {
            expired: "the saved one is over 6 hours old",
            window: "the window moved or was resized",
            none: "none saved yet",
            unvalidated: "the last one was incomplete",
          }[this.lastResumeFailure] || "the saved one could not be loaded";
          this.toast(`Gaze turned off — it needs calibrating (${why}). Turn Gaze on to calibrate`, 5000);
          return false;
        }
      }

      // Configure tracking mode and smoothing in the frame
      this._post("setTrackingMode", { mode: this.trackingMode });
      this._post("setSmoothing", { level: this.smoothing });
      this._post("setHeadSensitivity", { level: this.headSensitivity });

      // Kick off WebGazer in the frame. The camera preview only shows during calibration.
      const outcome = await new Promise((resolve) => {
        const mine = { resolve };
        this._startWaiters = mine;
        this._post("start", { opts: { preview: false } });
        // Safety net: model download / permission dialog can be slow. Only time out
        // OUR start (a newer one may have replaced it).
        setTimeout(() => {
          if (this._startWaiters === mine) {
            this._startWaiters = null;
            // The frame may still be waiting on the permission prompt or the model; if
            // it gets there later it would turn the camera on with nobody using it.
            this._post("stop");
            resolve(new Error("timed out starting camera"));
          }
        }, 30000);
      });

      if (outcome instanceof Error) {
        console.error("[Drishti] Tracking failed to start:", outcome.camName || "", outcome.message);
        const name = outcome.camName || "";
        let m;
        if (name === "NotAllowedError" || /denied|NotAllowed/i.test(outcome.message)) {
          m = "Camera blocked. Check Windows camera privacy + Edge site camera setting — mouse still works";
        } else if (name === "NotFoundError" || name === "OverconstrainedError") {
          m = "No camera found. Connect a webcam (or DroidCam) — mouse still works";
        } else if (name === "NotReadableError") {
          m = "Camera is in use by another app. Close it and retry — mouse still works";
        } else {
          m = "Camera tracking unavailable — mouse still works";
        }
        this.toast(m, 7000);
        return false;
      }

      this.running = true;
      this.recenterOffsetX = 0;
      this.recenterOffsetY = 0;

      // The tab was hidden while the camera started (a resume, or the user switched tabs
      // right after turning Gaze on): don't run it, or calibrate, in a background tab.
      if (typeof document.visibilityState === "string" && document.visibilityState !== "visible") {
        await this.disable({ silent: true });
        return false;
      }

      // Head mode needs no calibration. The frame reuses the neutral pose saved on an
      // earlier page (if recent), else anchors on the first frame. (Mode re-read: it
      // may have been switched while the camera was starting.)
      if (this.trackingMode === "head") {
        this.toast(resume ? "👤 Head tracking resumed" : "👤 Head Motion Active — tilt/turn head to steer", resume ? 2500 : 4000);
        return true;
      }

      // Eye gaze: reuse a recent calibration from an earlier page if the window
      // has not moved (calibration maps the eyes to positions in this window).
      if (!forceCalibrate) {
        const r = await this._request("calibRestore", "calibRestored");
        if (r?.ok) {
          this._useRestored(r, 6000);
          return true;
        }
        if (resume) {
          // The peek said yes but the restore failed (raced, error): stay off quietly.
          await this.disable({ silent: true });
          this.lastResumeFailure = r?.reason || "error";
          this.toast("Gaze paused — say \u201ccalibrate\u201d to calibrate", 4000);
          return false;
        }
      }

      // The real state, whatever ended the calibration (finished, incomplete, a mode
      // switch keeps tracking on; Esc turns it off).
      await this.calibrate();
      return this.running;
    }

    /**
     * A saved calibration was loaded. Say clearly that it is REUSED (and when it was
     * made), that its accuracy figure is from then, and how to measure it now.
     */
    _useRestored(r, ms) {
      this.calibSource = { kind: "restored", id: r.savedAt, ageMin: r.ageMin };
      this.modelEpoch++;
      const o = r.offset;
      if (o && Number.isFinite(o.dx) && Number.isFinite(o.dy)) { // a touch-up made for it
        this.recenterOffsetX = o.dx;
        this.recenterOffsetY = o.dy;
      }
      const vr = r.validation;
      const vPx = vr && vr.grade !== "incomplete" && Number.isFinite(vr.accuracyPx) ? vr.accuracyPx + (vr.uncertaintyPx || 0) : null;
      const px = o && Number.isFinite(o.afterPx) ? o.afterPx : vPx;
      this.lastAccuracy = px != null ? { px, source: o ? "touchup" : "restored", epoch: this.modelEpoch } : null;
      const made = Number.isFinite(r.savedAt)
        ? new Date(r.savedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "earlier";
      const v = r.validation;
      const pm = v?.uncertaintyDeg != null ? ` ± ${v.uncertaintyDeg}` : "";
      const then = v?.accuracyDeg != null && v.grade !== "incomplete" ? `, ≈${v.accuracyDeg}${pm}° when made` : "";
      const tu = o ? " + its touch-up" : "";
      this.toast(`👁️ Reusing your calibration made ${made}${tu} (${r.ageMin} min ago${then}). Say "check accuracy" to measure it now, or "calibrate" to redo`, ms);
      this.onRestored(r);
    }

    /** Voice "calibrate": a fresh 9-dot calibration (eye-gaze mode only). */
    async recalibrate() {
      if (this.trackingMode === "head") {
        this.toast(`Head mode needs no calibration. Say "recenter" while looking straight ahead, or "check accuracy"`, 4500);
        return this.running;
      }
      if (this._enabling) await this._enabling; // e.g. an automatic resume still starting
      if (!this.running) return this.enable({ forceCalibrate: true });
      if (this._isCalibrating) return true;
      await this.calibrate();
      return this.running;
    }

    /** Turn tracking OFF and release the camera. silent: no toast (tab hidden, cancel). */
    async disable({ silent = false } = {}) {
      if (!this.running) return;
      this._calibSession = null; // ends a calibration in progress
      this.calibSource = null; // the model is released with the camera
      this._post("stop");
      this.running = false;
      this._removeOverlay();
      this.recenterOffsetX = 0;
      this.recenterOffsetY = 0;
      this.onPointerStop();
      if (!silent) this.toast("Tracking off — mouse control active");
    }

    async toggle() {
      return this.running ? (await this.disable(), false) : await this.enable();
    }

    /** Switch tracking mode ("gaze" vs "head"). */
    /**
     * Plan item G: set the gaze smoothing level. Takes effect on the next prediction
     * (same calibration). Accuracy measured at another level no longer applies.
     * @returns {boolean} true if the level changed
     */
    setSmoothing(level) {
      const next = CAL ? CAL.smoothingLevel(level) : "off";
      if (next === this.smoothing) return false;
      this.smoothing = next;
      this.modelEpoch++;
      this.lastAccuracy = null;
      this._post("setSmoothing", { level: next });
      return true;
    }

    /**
     * Head Motion sensitivity. recenter: also take the current pose as straight ahead
     * (when the user asked in this tab, so the pointer doesn't jump).
     * @returns {boolean} true if the level changed
     */
    setHeadSensitivity(level, { recenter = false } = {}) {
      const next = CAL ? CAL.headSensitivityLevel(level) : "normal";
      if (next === this.headSensitivity) return false;
      this.headSensitivity = next;
      this._post("setHeadSensitivity", { level: next, recenter });
      return true;
    }

    setTrackingMode(mode) {
      const next = mode === "head" ? "head" : "gaze";
      // A calibration or accuracy check in progress belongs to the old mode: end it
      // rather than let it finish with mixed samples and the wrong label.
      if (this._calibSession && next !== this.trackingMode) {
        const wasCalibrating = this._calibSession.kind === "calibrate";
        const what = wasCalibrating ? "Calibration" : this._calibSession.kind === "touchup" ? "Touch-up" : "Accuracy check";
        this._calibSession = null;
        this._post("calibPointStop");
        if (wasCalibrating) {
          this._post("calibEnd");
          this._post("preview", { on: false });
          this.calibSource = null; // calibStart wiped the old model; this one is unfinished
        }
        this._removeOverlay();
        this.toast(`${what} stopped — mode changed`, 3000);
      }
      this.trackingMode = next;
      this.modelEpoch++;
      this.lastAccuracy = null;
      this.recenterOffsetX = 0;
      this.recenterOffsetY = 0;
      this._post("setTrackingMode", { mode: this.trackingMode });
      // Switching to eye gaze while running: it needs a calibration. Reuse the saved one.
      if (this.running && this.trackingMode === "gaze" && !this._isCalibrating) {
        const epoch = this.modelEpoch;
        this._request("calibRestore", "calibRestored").then((r) => {
          // Mode switched again (or anything else moved the model) while waiting: this
          // reply is stale. Re-send the current mode so the frame's reference pose is
          // the current mode's, not the restored eye calibration's.
          if (this.trackingMode !== "gaze" || this.modelEpoch !== epoch) {
            this._post("setTrackingMode", { mode: this.trackingMode });
            return;
          }
          if (r?.ok) {
            this._useRestored(r, 4500);
          } else {
            this.toast(`Eye gaze needs calibrating — say "calibrate"`, 4500);
          }
        });
      }
    }

    /** Re-anchor tracking to the user's current posture (Opentrack zero). */
    recenter() {
      this._post("recenter");
      this.modelEpoch++; // the pointer moved: earlier error figures no longer apply
      this.lastAccuracy = null;
      if (this.trackingMode === "head") {
        // The frame re-anchors the neutral pose, which already centres the pointer;
        // an extra offset here would correct twice.
        this.recenterOffsetX = 0;
        this.recenterOffsetY = 0;
      } else {
        this.recenterOffsetX = (window.innerWidth / 2) - this.lastRawX;
        this.recenterOffsetY = (window.innerHeight / 2) - this.lastRawY;
      }
      this.toast("🎯 Re-centered tracking to current posture", 2200);
    }

    /** Start audio processor (RNNoise neural filter + decibel gate) in the extension frame. */
    async startAudio() {
      try {
        await this._ensureFrame();
        this._post("startAudio");
      } catch (err) {
        console.warn("[Drishti] Could not start audio processor:", err);
      }
    }

    /** Stop audio processor in the extension frame. */
    stopAudio() {
      this._post("stopAudio");
    }

    /** Speech recognition in the extension frame (mic allowed once for Tara, not per site). */
    async speechStart(lang) {
      await this._ensureFrame();
      this._post("speechStart", { lang });
    }

    speechStop() {
      this._post("speechStop");
    }

    // --- Calibration + validation (review problem 6) ------------------------------
    //
    // Calibration: one dot at a time, NO cursor (eyes chase a moving cursor, and a
    // cursor that is pulled onto the dot hides real error). The dot glides to each
    // spot, shrinks to pull the eye to its centre, and after SETTLE_MS the frame
    // records ~12 samples while the eyes are steady. The ring fills with samples
    // recorded — never with "the tracker already agrees you're on it".
    //
    // Validation: 5 dots at spots the model never trained on, still no cursor in
    // gaze mode. The offset between where the user was asked to look and where the
    // tracker says they looked is the accuracy figure. One weak area → redo its
    // nearest calibration dots once and re-validate.
    //
    // Keys: Space = accept this dot with relaxed steadiness · Esc = cancel.

    _calibAlive(session) {
      if (this._calibSession !== session) throw CALIB_CANCELLED;
    }

    /** Timed step of a calibration session; rejects as soon as the session is cancelled. */
    _wait(session, ms) {
      return new Promise((resolve) => {
        this._calibWake = resolve; // _removeOverlay() wakes us early on cancel
        this._calibTimer = setTimeout(resolve, ms);
      }).then(() => this._calibAlive(session));
    }

    /** Request/response over the port: post cmd, resolve with the reply event (or null on timeout). */
    _request(cmd, replyEvt, extra = {}, ms = 4000) {
      const reqId = ++this._reqSeq;
      const key = `${replyEvt}:${reqId}`;
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          delete this._replyWaiters[key];
          resolve(null);
        }, ms);
        this._replyWaiters[key] = (d) => {
          clearTimeout(timer);
          delete this._replyWaiters[key];
          resolve(d);
        };
        this._post(cmd, { ...extra, reqId });
      });
    }

    _buildOverlay() {
      this._removeOverlay();
      this.onPointerStop(); // the overlay takes over: the last pointer point must not dwell
      const overlay = document.createElement("div");
      overlay.style.cssText = [
        "position:fixed", "inset:0", "z-index:2147483648",
        "background:rgba(8,10,16,0.78)", "backdrop-filter:blur(2px)",
        "color-scheme:light",
      ].join(";");
      const style = document.createElement("style");
      style.textContent = CALIB_CSS;
      overlay.appendChild(style);

      const help = document.createElement("div");
      help.className = "help";
      overlay.appendChild(help);

      const dot = document.createElement("div");
      dot.className = "target";
      dot.innerHTML = `
        <svg class="ring" viewBox="0 0 48 48" aria-hidden="true">
          <circle class="track" cx="24" cy="24" r="20"></circle>
          <circle class="fill" cx="24" cy="24" r="20"></circle>
        </svg>
        <div class="core"></div>`;
      overlay.appendChild(dot);

      const cursor = document.createElement("div"); // head-mode validation only
      cursor.className = "cursor";
      overlay.appendChild(cursor);

      const card = document.createElement("div");
      card.className = "card";
      overlay.appendChild(card);

      // Closed shadow root: page scripts cannot read the dots or the cursor.
      const root = mountClosed("drishti-calibration-host");
      root.appendChild(overlay);
      this._overlay = root.host;

      const ring = dot.querySelector(".fill");
      const ui = {
        help, dot, cursor, card,
        setRing: (p) => { ring.style.strokeDashoffset = `${(RING_LEN * (1 - Math.max(0, Math.min(1, p)))).toFixed(2)}px`; },
        moveTo: (x, y) => { dot.style.left = `${x}px`; dot.style.top = `${y}px`; },
        mode: (m) => { dot.className = `target ${m}`; },
      };
      ui.setRing(0);
      return ui;
    }

    _bindCalibKeys(onCancel) {
      const onKeyDown = (e) => {
        if (this._resultShowing && (e.code === "Space" || e.key === "Escape")) {
          e.preventDefault();
          this.closeResultCard(e.key === "Escape" ? "Escape" : "Space"); // close the results card early
          return;
        }
        if (e.code === "Space") {
          e.preventDefault();
          this._post("calibRelax"); // accept this dot with relaxed steadiness
        } else if (e.key === "Escape") {
          e.preventDefault();
          onCancel();
        }
      };
      this._onKeyDown = onKeyDown;
      window.addEventListener("keydown", onKeyDown, true);
    }

    /** Record one calibration dot. Resolves with the number of samples recorded. */
    async _calibrateDot(session, ui, idx, total, label) {
      const p = CAL.CALIB_POINTS[idx];
      const x = p.x * window.innerWidth, y = p.y * window.innerHeight;
      ui.mode("moving");
      ui.setRing(0);
      ui.moveTo(x, y);
      ui.help.textContent = `${label} ${total.pos} of ${total.of} — look at the dot`;
      await this._wait(session, MOVE_MS);
      ui.mode("settle");
      await this._wait(session, CAL.SETTLE_MS);

      return new Promise((resolve, reject) => {
        const giveUp = setTimeout(() => finish(-1), DOT_TIMEOUT_MS);
        const finish = (n) => {
          clearTimeout(giveUp);
          this._onCalibProgress = null;
          this._calibAbort = null;
          if (n < 0) this._post("calibPointStop");
          if (this._calibSession !== session) return reject(CALIB_CANCELLED);
          resolve(Math.max(0, n < 0 ? this._calibLastN || 0 : n));
        };
        this._calibLastN = 0;
        this._calibAbort = () => finish(-1); // cancel → finish now (then rejects: session gone)
        this._onCalibProgress = (d) => {
          if (d.evt === "calibPointDone") {
            if (Number.isFinite(d.openEyeRatio)) this._openEyeRatio = d.openEyeRatio;
            return finish(d.n);
          }
          this._calibLastN = d.n;
          ui.setRing(d.n / d.target);
          ui.mode(d.ok ? "record" : "hold");
          const why = d.ok ? "" : ` — ${HOLD_TEXT[d.reason] || "keep looking at the dot"}`;
          ui.help.textContent = `${label} ${total.pos} of ${total.of}${why}${d.relaxed ? "" : " · Space: accept"}`;
        };
        this._post("calibPoint", { x, y, target: CAL.SAMPLES_PER_POINT });
      });
    }

    /**
     * Validation: where the tracker says the user looked vs where they were asked to.
     * Gaze mode hides the cursor. Head mode shows it: steering a visible pointer IS
     * the head-mode task.
     *
     * Every run uses a fresh validationPlan() (outer dots shuffled + nudged), keeps
     * every raw sample with its tracker frame number, and averages the iris-based
     * distance over the frames actually measured — so each figure on the card can be
     * recomputed from the log (tools/recompute-accuracy.js).
     * @returns {{rep:object, raw:object[], plan:object[], runId:string, viewport:{w:number,h:number}}}
     */
    async _runValidation(session, ui, { showCursor, plan = CAL.validationPlan(), label = "Accuracy check" }) {
      const settleMs = showCursor ? CAL.HEAD_VALIDATE_SETTLE_MS : CAL.VALIDATE_SETTLE_MS;
      const W = window.innerWidth, H = window.innerHeight;
      const t0 = performance.now();
      const dots = [], raw = [];
      let smooth = null;
      this._valDist = [];
      for (let i = 0; i < plan.length; i++) {
        const x = plan[i].x * W, y = plan[i].y * H;
        ui.mode("moving validate");
        ui.moveTo(x, y);
        ui.help.textContent = showCursor
          ? `${label} ${i + 1} of ${plan.length} — steer the pointer onto the dot and hold`
          : `${label} ${i + 1} of ${plan.length} — just look at the dot`;
        let samples = null;
        this._onValidateSample = (sx, sy, seq) => {
          if (showCursor) {
            smooth = smooth ? { x: smooth.x + 0.4 * (sx - smooth.x), y: smooth.y + 0.4 * (sy - smooth.y) } : { x: sx, y: sy };
            ui.cursor.style.display = "block";
            ui.cursor.style.left = `${smooth.x}px`;
            ui.cursor.style.top = `${smooth.y}px`;
          }
          if (samples) samples.push({ x: sx, y: sy, t: performance.now() - t0, seq });
        };
        await this._wait(session, MOVE_MS);
        ui.mode("settle validate");
        await this._wait(session, settleMs);
        samples = [];
        this._valDistOn = true;
        ui.mode("record validate");
        // At least VALIDATE_COLLECT_MS; a slow tracker gets longer (up to the cap)
        // so the dot ends with enough samples to say something.
        const tRec = performance.now();
        await this._wait(session, CAL.VALIDATE_COLLECT_MS);
        while (!CAL.collectDone(samples.length, performance.now() - tRec)) await this._wait(session, 100);
        this._valDistOn = false;
        raw.push({ target: { x, y }, samples });
        dots.push(CAL.summarizeDot(samples, { x, y }));
        samples = null;
      }
      this._onValidateSample = null;
      const dist = this._valDist.length ? this._valDist.reduce((a, v) => a + v, 0) / this._valDist.length : null;
      this._valDist = null;
      ui.cursor.style.display = "none";
      const rep = CAL.validationReport(dots, { distanceCm: dist });
      return { rep, raw, plan, runId: newRunId(), viewport: { w: W, h: H } };
    }

    /** Which calibration is in use right now (for the card and the logs). */
    _currentCalibSource() {
      if (this.trackingMode === "head") return { kind: "none" };
      const c = this.calibSource;
      if (!c) return { kind: "unknown" };
      return { ...c, ageMin: Math.max(0, Math.round((Date.now() - c.id) / 60000)) };
    }

    _emitValidation(v, info) {
      const recenter = { dx: this.recenterOffsetX, dy: this.recenterOffsetY }; // applied to live samples
      const r = v.rep;
      if (info.mode === "gaze" && r.grade !== "incomplete" && Number.isFinite(r.accuracyPx)) {
        // Mean error + its ± : the circle the true gaze point is likely inside.
        this.lastAccuracy = { px: r.accuracyPx + (r.uncertaintyPx || 0), source: info.kind, epoch: this.modelEpoch };
      }
      this.onValidation(v.rep, { ...info, recenter, smoothing: this.smoothing, runId: v.runId, raw: v.raw, viewport: v.viewport });
    }

    /**
     * Results card. It shows the evidence, not just a verdict: every raw gaze sample
     * of this run plotted around its dot, the error line from each dot to the mean,
     * how many samples/dots it is based on, which calibration was tested, and the
     * assumptions behind the degree figure.
     */
    _showResult(ui, v, { mode, calibSource, previous = null, missed = "" }) {
      const rep = v.rep;
      const fmt = (px, deg) => (px == null ? "?" : `${px} px (≈ ${deg ?? "?"}°)`);
      const title = {
        good: "✅ Accuracy good", fair: "🟡 Accuracy fair", poor: "🔴 Accuracy rough",
        incomplete: "⚪ Accuracy check incomplete",
        unreliable: "⚪ Not enough evidence for a grade",
      }[rep.grade];
      const hzTxt = rep.sampleHz != null ? `${rep.sampleHz} Hz` : "an unknown rate";
      const tip = {
        good: "",
        fair: "Bigger targets will be easier. Better light helps.",
        poor: mode === "head"
          ? "Say “recenter” while looking straight ahead, then “check accuracy”."
          : "Check the light, sit at arm's length, then say “calibrate”.",
        incomplete: `Only ${rep.measured} of ${rep.total} dots were measured (face not seen?). No grade from so few.`,
        unreliable: (rep.reliableDots < Math.min(CAL.MIN_VALID_DOTS, rep.total)
          ? `Too few samples per dot (fewest: ${rep.minDotN}; a grade needs ${CAL.MIN_DOT_SAMPLES}+ on ${CAL.MIN_VALID_DOTS} dots) — the tracker ran at ${hzTxt}.`
          : `The samples are too scattered: ± ${rep.uncertaintyDeg}° could mean good or poor.`)
          + ` The average alone would read “${rep.indicativeGrade}”. Say “check accuracy” to measure again.`,
      }[rep.grade];
      const nSamples = v.raw.reduce((a, d) => a + d.samples.length, 0);
      const clock = (ms) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      const source = calibSource?.kind === "fresh"
        ? (calibSource.ageMin ? `Calibration: made this session at ${clock(calibSource.id)} (${calibSource.ageMin} min ago)`
          : `Calibration: fresh, made just now (${clock(calibSource.id)})`)
        : calibSource?.kind === "restored" ? `Calibration: reused, made ${clock(calibSource.id)} (${calibSource.ageMin} min ago)`
        : calibSource?.kind === "none" ? "Head mode: no gaze calibration involved"
        : "Calibration: unknown";
      const distTxt = rep.distanceSource === "iris"
        ? `≈${rep.distanceCm} cm (from iris size; assumes 11.7 mm iris, 62° webcam)`
        : "60 cm (not measured)";

      ui.dot.style.display = "none";
      ui.help.textContent = "";
      ui.card.style.display = "block";
      ui.card.replaceChildren();
      const add = (cls, text) => {
        const el = document.createElement("div");
        el.className = cls;
        el.textContent = text;
        ui.card.appendChild(el);
        return el;
      };
      // A calibration that got too few samples on part of the screen can't point there,
      // whatever the average error says: say so first.
      add("title", missed ? `⚠️ Calibration missed ${missed}` : title);
      if (missed) {
        add("small", `Too few samples on the dots at ${missed}, even after a second try, so the pointer may not reach there. `
          + "Your eyes may look closed to the camera when you look there (the camera is above the screen; glasses make it worse). "
          + "Tilt the screen back a little or sit a bit higher, then say “calibrate”. Not saved for other pages.");
      }
      const pm = rep.uncertaintyPx != null ? ` ± ${rep.uncertaintyPx} px` : "";
      add("big", `${fmt(rep.accuracyPx, rep.accuracyDeg)}${pm} off target`);
      if (previous) add("small", `Before improving the weak area: ${fmt(previous.accuracyPx, previous.accuracyDeg)}`);
      ui.card.appendChild(this._resultPlot(v));
      add("small", `${nSamples} live gaze samples on ${rep.measured}/${rep.total} dots (fewest on one dot: ${rep.minDotN}) · tracker ${hzTxt}`);
      add("small", `Jitter ${rep.precisionPx ?? "?"} px (RMS step between samples; larger when the tracker is slow)`);
      add("small", source);
      if (mode === "gaze") add("small", `Smoothing: ${this.smoothing}`);
      else add("small", `Head sensitivity: ${CAL ? CAL.headSensitivityLabel(this.headSensitivity) : this.headSensitivity}`);
      if (tip) add("small", tip);
      add("fine", `Degrees assume 96 px/inch and ${distTxt}. ± is ≈95 % (2 × standard error over the dots). Run ${v.runId} — raw samples are in “save tracking log”.`);
      this._cardActions(ui, RESULT_MS);
    }

    /** SVG of the viewport: dot targets, raw sample clouds, error lines. */
    _resultPlot(v) {
      const NS_SVG = "http://www.w3.org/2000/svg";
      const W = 300, H = Math.round((W * v.viewport.h) / v.viewport.w);
      const sx = W / v.viewport.w, sy = H / v.viewport.h;
      const svg = document.createElementNS(NS_SVG, "svg");
      svg.setAttribute("class", "plot");
      svg.setAttribute("width", W);
      svg.setAttribute("height", H);
      svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
      svg.setAttribute("role", "img");
      svg.setAttribute("aria-label", "Raw gaze samples around each accuracy dot");
      const mk = (tag, attrs) => {
        const el = document.createElementNS(NS_SVG, tag);
        for (const [k, val] of Object.entries(attrs)) el.setAttribute(k, val);
        svg.appendChild(el);
        return el;
      };
      mk("rect", { x: 0.5, y: 0.5, width: W - 1, height: H - 1, class: "frame" });
      // Order: target ring, error line, raw samples on top, hollow ring at their mean.
      v.raw.forEach((d, i) => {
        const cls = v.rep.badDots.includes(i) ? "bad" : "ok";
        const tx = d.target.x * sx, ty = d.target.y * sy;
        const stat = v.rep.perDot[i];
        mk("circle", { cx: tx.toFixed(1), cy: ty.toFixed(1), r: 5, class: `tgt ${cls}` });
        if (stat) mk("line", { x1: tx.toFixed(1), y1: ty.toFixed(1), x2: (stat.meanX * sx).toFixed(1), y2: (stat.meanY * sy).toFixed(1), class: `err ${cls}` });
        for (const s of d.samples) {
          mk("circle", { cx: (s.x * sx).toFixed(1), cy: (s.y * sy).toFixed(1), r: 1.5, class: `sample ${cls}` });
        }
        if (stat) mk("circle", { cx: (stat.meanX * sx).toFixed(1), cy: (stat.meanY * sy).toFixed(1), r: 3.2, class: `mean ${cls}` });
      });
      return svg;
    }

    /**
     * Full 9-dot calibration, then validation (+ one redo round for weak areas).
     * Resolves with the validation report, or null if cancelled.
     */
    async calibrate() {
      if (!CAL) {
        this.toast("Calibration module missing — reload the extension", 5000);
        return null;
      }
      const ui = this._buildOverlay(); // first: it resets the calibration state
      const session = (this._calibSession = { kind: "calibrate" });
      const calibId = Date.now(); // this calibration's ID (also its creation time)
      // A new model makes an old recenter offset meaningless (and would make the
      // card's accuracy differ from what the pointer actually does).
      this.recenterOffsetX = 0;
      this.recenterOffsetY = 0;
      const fresh = { kind: "fresh", id: calibId, ageMin: 0 };
      this.calibSource = null; // the old model is wiped by calibStart
      this.modelEpoch++;
      this.lastAccuracy = null;
      this._isCalibrating = true;
      this._openEyeRatio = null; // reported by the frame after the first dot
      this._post("preview", { on: true });
      this._post("calibStart");
      this._bindCalibKeys(() => this._cancelCalibration());

      try {
        await this._wait(session, 400);
        const order = CAL.CALIB_POINTS.map((_, i) => i);
        const dotN = order.map(() => 0); // samples actually recorded on each dot
        for (let k = 0; k < order.length; k++) {
          dotN[order[k]] += await this._calibrateDot(session, ui, order[k], { pos: k + 1, of: order.length }, "Calibration dot");
        }
        // A dot that got (almost) no samples taught the model nothing about that part of
        // the screen (e.g. the bottom row, when looking down made the eyes look closed):
        // the pointer could then never get there. Try those dots once more.
        const retry = CAL.lowSampleDots(dotN);
        for (let k = 0; k < retry.length; k++) {
          dotN[retry[k]] += await this._calibrateDot(session, ui, retry[k], { pos: k + 1, of: retry.length }, "Trying that area again — dot");
        }
        const dotInfo = () => ({ calibDots: dotN.slice(), lowDots: CAL.lowSampleDots(dotN), openEyeRatio: this._openEyeRatio });

        let v = await this._runValidation(session, ui, { showCursor: false });
        let redone = false, previous = null;
        const redo = CAL.redoTargets(v.rep.badDots, v.plan);
        if (redo.length) { // any weak area, even when the average looks fine
          // The weaker first pass is logged too, so the improvement is on record.
          this._emitValidation(v, { mode: "gaze", kind: "calibration-pre-redo", redone: false, calibSource: fresh, ...dotInfo() });
          previous = v.rep;
          redone = true;
          for (let k = 0; k < redo.length; k++) {
            dotN[redo[k]] += await this._calibrateDot(session, ui, redo[k], { pos: k + 1, of: redo.length }, "Improving weak area — dot");
          }
          v = await this._runValidation(session, ui, { showCursor: false });
        }

        this.calibSource = fresh;
        this._post("calibEnd"); // commits the HUD baseline before saving
        // Only a validated calibration that covered the whole screen is saved for reuse
        // on other pages (one that missed an area would carry that gap for hours).
        const info = dotInfo();
        const missed = info.lowDots.length ? CAL.missedAreaText(info.lowDots) : "";
        const usable = v.rep.grade !== "incomplete" && !missed;
        if (usable) this._post("calibSave", { validation: v.rep, id: calibId });
        this._post("preview", { on: false });
        this._showResult(ui, v, { mode: "gaze", calibSource: fresh, previous, missed });
        this._emitValidation(v, { mode: "gaze", kind: "calibration", redone, calibSource: fresh, ...info });
        await this._wait(session, RESULT_MS);

        this._calibSession = null;
        this._isCalibrating = false;
        this._removeOverlay();
        this.onCalibComplete();
        this.toast(usable ? "Gaze ready — look at a button to activate it"
          : missed ? `Calibration missed ${missed} (not saved) — tilt the screen back a little, then say \u201ccalibrate\u201d`
          : "Calibration incomplete (not saved) — check the camera can see you, then say \u201ccalibrate\u201d", usable ? 3500 : 6000);
        return v.rep;
      } catch (err) {
        if (err !== CALIB_CANCELLED) {
          console.error("[Drishti] calibration failed:", err);
          this._cancelCalibration();
        }
        return null;
      }
    }

    /** "Check accuracy": a live measurement in the current mode, without retraining. */
    async validate() {
      if (!CAL || !this.running || this._isCalibrating) return null;
      const mode = this.trackingMode;
      const calibSource = this._currentCalibSource();
      const ui = this._buildOverlay(); // first: it resets the calibration state
      const session = (this._calibSession = { kind: "validate" });
      this._isCalibrating = true; // pointer stops driving buttons while the dots run
      this._bindCalibKeys(() => this._cancelCalibration({ keepTracking: true }));
      try {
        await this._wait(session, 300);
        const v = await this._runValidation(session, ui, { showCursor: mode === "head" });
        this._showResult(ui, v, { mode, calibSource });
        this._emitValidation(v, { mode, kind: "check", redone: false, calibSource });
        await this._wait(session, RESULT_MS);
        this._calibSession = null;
        this._isCalibrating = false;
        this._removeOverlay();
        return v.rep;
      } catch (err) {
        if (err !== CALIB_CANCELLED) {
          console.error("[Drishti] accuracy check failed:", err);
          this._cancelCalibration({ keepTracking: true });
        }
        return null;
      }
    }

    /**
     * Voice "touch up" (HUD part 2): 3 dots measure the drift since calibrating. A
     * shift-shaped error is corrected by an offset (no retraining); anything else
     * falls back to the full 9-dot calibration. The card's "after" figure is a
     * leave-one-out estimate (see drift.js), never the dots grading themselves.
     * @returns {Promise<object|null>} the touchUpPlan() result, or null if cancelled
     */
    async touchUp() {
      const D = NS.drift;
      if (!CAL || !D) return null;
      if (this.trackingMode === "head") {
        this.toast(`Head mode needs no touch-up. Say "recenter" while looking straight ahead`, 4000);
        return null;
      }
      if (this._enabling) await this._enabling;
      if (!this.running) {
        this.toast("Turn on Gaze first, then say “touch up”", 3500);
        return null;
      }
      if (this._isCalibrating) return null;
      const calibSource = this._currentCalibSource();
      const ui = this._buildOverlay(); // first: it resets the calibration state
      const session = (this._calibSession = { kind: "touchup" });
      this._isCalibrating = true;
      this._resultKey = null;
      this._bindCalibKeys(() => this._cancelCalibration({ keepTracking: true }));
      try {
        await this._wait(session, 300);
        const v = await this._runValidation(session, ui, {
          showCursor: false, plan: D.TOUCHUP_POINTS.map((p) => ({ ...p })), label: "Touch-up",
        });
        const distanceCm = v.rep.distanceSource === "iris" ? v.rep.distanceCm : null;
        const plan = D.touchUpPlan(v.raw.map((d) => ({ target: d.target, stat: CAL.summarizeDot(d.samples, d.target) })), { distanceCm });
        const before = { dx: this.recenterOffsetX, dy: this.recenterOffsetY };
        if (plan.status === "apply") {
          this.recenterOffsetX += plan.shift.dx;
          this.recenterOffsetY += plan.shift.dy;
          this.modelEpoch++;
          this.lastAccuracy = { px: plan.afterPx, source: "touchup", epoch: this.modelEpoch };
          if (calibSource.kind === "fresh" || calibSource.kind === "restored") {
            this._post("calibOffset", { dx: this.recenterOffsetX, dy: this.recenterOffsetY, id: calibSource.id, afterPx: plan.afterPx });
          }
        }
        console.log(`[Drishti] touch-up ${v.runId}: ${plan.status} (${plan.reason}), error ${plan.beforePx} px → ${plan.afterPx} px held-out, shift (${plan.shift?.dx}, ${plan.shift?.dy}) ± ${plan.shiftSePx} px, offset before (${before.dx}, ${before.dy})`, plan);
        this._showTouchUp(ui, v, plan, calibSource);
        await this._wait(session, RESULT_MS); // also the "not now" window before a full calibration
        this._calibSession = null;
        this._isCalibrating = false;
        this._removeOverlay();
        if (plan.status === "recalibrate") {
          if (this._resultKey === "Escape") {
            this.toast("Touch-up couldn't fix it — say “calibrate” when ready", 4000);
          } else {
            await this.calibrate();
          }
        }
        return plan;
      } catch (err) {
        if (err !== CALIB_CANCELLED) {
          console.error("[Drishti] touch-up failed:", err);
          this._cancelCalibration({ keepTracking: true });
        }
        return null;
      }
    }

    _showTouchUp(ui, v, plan, calibSource) {
      const D = NS.drift;
      const fmt = (px, deg) => (px == null ? "?" : `${px} px (≈ ${deg ?? "?"}°)`);
      const title = {
        apply: "✅ Drift corrected",
        "no-change": "👍 No drift to correct",
        recalibrate: "🔁 A touch-up can't fix this",
        incomplete: "⚪ Touch-up incomplete",
      }[plan.status];
      ui.dot.style.display = "none";
      ui.help.textContent = "";
      ui.card.style.display = "block";
      ui.card.replaceChildren();
      const add = (cls, text) => {
        const el = document.createElement("div");
        el.className = cls;
        el.textContent = text;
        ui.card.appendChild(el);
      };
      add("title", title);
      if (plan.status === "apply") {
        add("big", `${fmt(plan.beforePx, plan.beforeDeg)} → about ${fmt(plan.afterPx, plan.afterDeg)} off target`);
        add("small", `The pointer was landing ${D.directionArrow(plan.shift.dx, plan.shift.dy)} of where you looked, by ${plan.shiftPx} ± ${Math.round(2 * plan.shiftSePx)} px. It is now shifted back.`);
      } else if (plan.status === "no-change") {
        add("big", `${fmt(plan.beforePx, plan.beforeDeg)} off target, with no clear shift`);
        add("small", "Nothing changed. Say “check accuracy” for a full measurement.");
      } else if (plan.status === "recalibrate") {
        add("big", plan.beforePx != null ? `${fmt(plan.beforePx, plan.beforeDeg)} off target` : "");
        add("small", plan.reason === "too-far-off"
          ? "Too far off for a shift to fix. Starting the full calibration…"
          : "The dots are off in different directions, so a shift won't help. Starting the full calibration…");
      } else {
        add("small", `Too few gaze samples on a dot (fewest: ${plan.minDotN}; needs ${CAL.MIN_DOT_SAMPLES}). Nothing changed — check the camera can see you, then try again.`);
      }
      if (plan.status !== "incomplete") ui.card.appendChild(this._resultPlot({ ...v, rep: { ...v.rep, badDots: [] } }));
      const nSamples = v.raw.reduce((a, d) => a + d.samples.length, 0);
      add("small", `${nSamples} live gaze samples on 3 dots (fewest on one dot: ${plan.minDotN})`);
      if (calibSource?.kind === "restored" || calibSource?.kind === "fresh") add("small", `Touch-up on the calibration made ${new Date(calibSource.id).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`);
      add("fine", `“After” is held-out: each dot is corrected with the shift measured on the other two. ± is ≈95 %. Run ${v.runId}.`);
      this._cardActions(ui, RESULT_MS, { notNow: plan.status === "recalibrate" });
    }

    /**
     * The results card must close without keys (users may not be able to press any):
     * a big Close button fired by dwell (gaze or mouse), a click, voice ("close",
     * "OK"), Space/Esc, or simply waiting — a shrinking bar shows the auto-close.
     * notNow adds a "Not now" button (= Esc) for the touch-up → full calibration card.
     */
    _cardActions(ui, ms, { notNow = false } = {}) {
      this._resultOffer = notNow; // voice "close" on this card = Not now (content.js)
      const row = document.createElement("div");
      row.className = "actions";
      const mk = (label, key, cls = "") => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = `act ${cls}`.trim();
        b.innerHTML = `<div class="fillbar"></div><span>${label}</span>`;
        b.addEventListener("click", () => this.closeResultCard(key));
        row.appendChild(b);
        return { el: b, key, fill: b.firstChild };
      };
      const buttons = notNow ? [mk("Not now", "Escape", "secondary"), mk("Continue", "Space")] : [mk("Close", "Space")];
      ui.card.appendChild(row);
      const bar = document.createElement("div");
      bar.className = "countdown";
      bar.innerHTML = "<i></i>";
      ui.card.appendChild(bar);
      const fine = document.createElement("div");
      fine.className = "fine";
      fine.textContent = notNow
        ? "Starting by itself when the bar runs out. Look at a button, or say “not now” / “continue”. Keys: Esc / Space."
        : "Closes by itself when the bar runs out. Look at Close, say “close”, or wait. Keys: Space / Esc.";
      ui.card.appendChild(fine);
      bar.firstChild.animate([{ transform: "scaleX(1)" }, { transform: "scaleX(0)" }], { duration: ms, easing: "linear", fill: "forwards" });

      // Dwell on the buttons: same dwell time as the sidebar; gaze gets a margin, mouse is exact.
      const dwellMs = NS.dwellInstance?.dwellMs || 750;
      let last = null, cur = null, start = 0;
      this._onCardPoint = (x, y, src) => {
        last = { x, y, src, t: performance.now() };
        if (src === "gaze") {
          ui.cursor.style.display = "block"; // a visible pointer to aim with
          ui.cursor.style.left = `${x}px`;
          ui.cursor.style.top = `${y}px`;
        }
      };
      const onMouse = (e) => this._onCardPoint?.(e.clientX, e.clientY, "mouse");
      window.addEventListener("mousemove", onMouse, true);
      const tick = setInterval(() => {
        const now = performance.now();
        const fresh = last && now - last.t < (last.src === "mouse" ? Infinity : 400);
        const pad = last?.src === "gaze" ? 30 : 0;
        const hit = fresh ? buttons.find((b) => {
          const r = b.el.getBoundingClientRect();
          return last.x >= r.left - pad && last.x <= r.right + pad && last.y >= r.top - pad && last.y <= r.bottom + pad;
        }) : null;
        if (hit !== cur) { cur = hit; start = now; }
        for (const b of buttons) b.fill.style.width = b === cur ? `${Math.min(100, ((now - start) / dwellMs) * 100)}%` : "0";
        if (cur && now - start >= dwellMs) this.closeResultCard(cur.key);
      }, 40);
      this._cardStop = () => { clearInterval(tick); window.removeEventListener("mousemove", onMouse, true); };
      this._resultShowing = true;
      NS.resultCardOpen = true;
    }

    _stopCardActions() {
      this._cardStop?.();
      this._cardStop = null;
      this._onCardPoint = null;
      NS.resultCardOpen = false;
    }

    /** Close the results card now. key "Escape" = "not now" (skip the offered calibration). */
    closeResultCard(key = "Space") {
      if (!this._resultShowing) return false;
      this._resultKey = key === "Escape" ? "Escape" : "Space";
      this._stopCardActions();
      this._calibWake?.();
      return true;
    }

    /** Esc during calibration: stop. A half-trained model is useless, so gaze turns off. */
    _cancelCalibration({ keepTracking = false } = {}) {
      if (!this._calibSession) return;
      const kind = this._calibSession.kind;
      this._calibSession = null; // pending waits reject with CALIB_CANCELLED
      this._post("calibPointStop");
      this._removeOverlay();
      if (keepTracking) {
        this.toast(kind === "touchup" ? "Touch-up cancelled — nothing changed" : "Accuracy check cancelled", 2000);
        return;
      }
      this._post("calibEnd");
      this._post("preview", { on: false });
      this.disable({ silent: true }).then(() => {
        this.toast("Calibration cancelled — gaze is off (mouse still works)", 3500);
      });
    }

    /** Forget the calibration + head pose saved on this computer. */
    async forgetCalibration() {
      try {
        await this._ensureFrame(); // loads the frame only; the camera stays off
        this._post("calibForget");
      } catch (_) {
        this.toast("Could not reach the tracking engine to delete calibration", 3500);
      }
    }

    _removeOverlay() {
      this._isCalibrating = false;
      this._resultShowing = false;
      this._valDist = null;
      this._valDistOn = false;
      this._onCalibProgress = null;
      this._onValidateSample = null;
      this._stopCardActions();
      if (this._calibTimer) {
        clearTimeout(this._calibTimer);
        this._calibTimer = null;
      }
      if (this._overlay) {
        this._overlay.remove();
        this._overlay = null;
      }
      if (this._onKeyDown) {
        window.removeEventListener("keydown", this._onKeyDown, true);
        this._onKeyDown = null;
      }
      // Wake a pending calibration step so a cancelled session ends instead of hanging.
      const wake = this._calibWake, abort = this._calibAbort;
      this._calibWake = null;
      this._calibAbort = null;
      wake?.();
      abort?.();
    }
  }

  NS.GazeController = GazeController;
})();
