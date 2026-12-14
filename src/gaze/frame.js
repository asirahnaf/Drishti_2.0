// Drishti 2.0 — Gaze frame worker (runs at chrome-extension:// origin)
//
// Why this file exists (the Step 3 rebuild):
//   WebGazer downloads a MediaPipe FaceMesh model and injects helper <script>/WASM
//   into the DOM at runtime. Loaded as a content script it inherited the HOST page's
//   origin + CSP, so:
//     • its relative model path "./mediapipe/face_mesh" resolved against the page
//       (e.g. en.wikipedia.org/wiki/Mediapipe/... → 404), and
//     • the host page's CSP blocked the injected TF/MediaPipe scripts.
//   Running WebGazer *here*, inside an extension-origin iframe, fixes both: the
//   relative path resolves to chrome-extension://…/src/vendor/mediapipe/face_mesh
//   (bundled), and the CSP is our own (manifest content_security_policy.extension_pages).
//
// This frame is an invisible, click-through, full-viewport overlay the content
// script injects. Full-viewport matters: WebGazer clamps predictions to this
// window's innerWidth/innerHeight, so matching the page viewport keeps gaze coords
// in viewport space with no rescaling. Coords are posted to the parent (content
// script), which feeds the SAME dwell engine the mouse uses.

(() => {
  "use strict";

  const ext = typeof chrome !== "undefined" ? chrome : browser;
  const NS = "drishti-gaze"; // runtime port name shared with src/content/gaze.js

  let wg = null;
  let running = false;
  // Calibration maths shared with the content script (src/content/calibration.js,
  // loaded by frame.html before this file).
  const CAL = window.Drishti?.calibration;
  if (!CAL) console.error("[Drishti/frame] calibration.js not loaded — check frame.html");

  // --- Private channel to the content script (review problem 3) -------------------
  // Everything this frame sends (gaze x/y, head pose, audio levels) is
  // personal data. It travels over an extension runtime port, which page scripts
  // cannot observe — never window.postMessage, which the host page can read.
  // The content script gave us a per-session nonce in our URL #hash; we prove we
  // are its frame by sending it back. Window messages are ignored entirely.
  const nonce = location.hash.slice(1);
  let port = null;
  let rejected = false;
  let reconnects = 0;

  function post(msg) {
    if (!port) return; // not connected yet (or page gone): drop
    try {
      port.postMessage(msg);
    } catch (_) {
      port = null;
    }
  }

  async function getTabId() {
    // The service worker sees which tab this frame lives in (sender.tab).
    try {
      const res = await ext.runtime.sendMessage({ type: "drishti:whoami" });
      if (res?.tabId != null) return res.tabId;
    } catch (_) {}
    try {
      const tab = await ext.tabs.getCurrent();
      if (tab?.id != null) return tab.id;
    } catch (_) {}
    return null;
  }

  async function connect() {
    if (port || rejected) return;
    if (!nonce) {
      console.error("[Drishti/frame] missing session nonce — not loaded by Drishti; staying idle");
      return;
    }
    const tabId = await getTabId();
    if (tabId == null) {
      console.error("[Drishti/frame] could not determine host tab");
      return scheduleReconnect();
    }
    let p;
    try {
      p = ext.tabs.connect(tabId, { frameId: 0, name: NS }); // top frame = our content script
    } catch (err) {
      console.warn("[Drishti/frame] connect failed:", err?.message || err);
      return scheduleReconnect();
    }
    port = p;
    p.onMessage.addListener(onPortMessage);
    p.onDisconnect.addListener(() => {
      void ext.runtime.lastError;
      if (port === p) port = null;
      scheduleReconnect();
    });
    p.postMessage({ evt: "hello", nonce });
  }

  function scheduleReconnect() {
    // e.g. page restored from back/forward cache closes ports. Bounded retries.
    if (rejected || reconnects >= 8) return;
    reconnects++;
    setTimeout(connect, 400 * reconnects);
  }

  function webgazer() {
    return typeof window.webgazer !== "undefined" ? window.webgazer : null;
  }

  async function start(opts = {}) {
    if (running) {
      post({ evt: "ready" });
      return;
    }
    wg = webgazer();
    if (!wg) {
      post({ evt: "error", message: "webgazer.js failed to load in the gaze frame" });
      return;
    }

    try {
      localStorage.clear();
      if (typeof wg.clearData === "function") {
        wg.clearData();
      }
    } catch (e) {
      console.warn("[Drishti/frame] failed to clear stale webgazer data:", e);
    }

    // Preflight the camera OURSELVES first, so we get the exact DOMException name
    // instead of WebGazer's vague "No stream" / "Permission denied". This is the
    // same getUserMedia WebGazer will use, just with precise error reporting.
    try {
      const probe = await navigator.mediaDevices.getUserMedia({ video: true });
      // Release the probe stream immediately; WebGazer opens its own.
      probe.getTracks().forEach((t) => t.stop());
    } catch (err) {
      const name = (err && err.name) || "Error";
      const message = (err && err.message) || String(err);
      // NotAllowedError → OS/Edge block or denied; NotFoundError → no camera device;
      // NotReadableError → camera busy/held by another app.
      post({ evt: "error", name, message: `${name}: ${message}` });
      return;
    }

    try {
      // Camera resolution (speed step S). "high": 720p gives the eyes more pixels.
      // "low": 640×480 — about a third of the pixels to copy out of the camera every
      // frame, for slow laptops. The tracking log's video_w column shows which one ran.
      wg.params.camConstraints = {
        video: opts.camera === "low"
          ? {
              width: { ideal: 640, max: 640 },
              height: { ideal: 480, max: 480 },
              facingMode: "user"
            }
          : {
              width: { min: 640, ideal: 1280, max: 1280 },
              height: { min: 480, ideal: 720, max: 720 },
              facingMode: "user"
            }
      };
      probeHardware();

      // Point the FaceMesh solution at our BUNDLED assets (absolute extension URL).
      // WebGazer's locateFile does: solutionPath.replace(/\/+$/,'') + '/' + filename,
      // so this yields chrome-extension://<id>/src/vendor/mediapipe/face_mesh/<file>.
      wg.params.faceMeshSolutionPath = ext.runtime.getURL("src/vendor/mediapipe/face_mesh");
      // Do NOT persist regression data across sessions so each session starts with fresh calibration.
      wg.saveDataAcrossSessions(false);
      // Regression keeps only the newest N calibration samples (WebGazer default 300).
      // Small for per-frame solver speed, but big enough for 9 dots + one redo round
      // (see DATA_WINDOW in calibration.js), so redoing a weak area never pushes the
      // first dots out of the model.
      wg.params.dataWindowSize = CAL?.DATA_WINDOW || 150;
      wg.params.refineLandmarks = true;

      // Disable WebGazer's internal Kalman filter: our Accela filter in content.js
      // performs optimal non-linear velocity damping without double-filtering lag.
      try {
        if (typeof wg.applyKalmanFilter === "function") {
          wg.applyKalmanFilter(false);
        }
      } catch (e) {
        console.warn("[Drishti/frame] failed to configure Kalman filter:", e);
      }

      // Ensure iframe document never listens to mouse clicks or moves
      try {
        if (typeof wg.removeMouseEventListeners === "function") {
          wg.removeMouseEventListeners();
        }
      } catch (_) {}

      // We draw our own UI. Keep WebGazer's overlays off; video feed active
      // while visually hidden by the frame.html container styles (opacity 0 unless preview).
      wg.showPredictionPoints(false);
      wg.showFaceOverlay(false);
      wg.showFaceFeedbackBox(false);
      wg.showVideoPreview(true);
      document.documentElement.classList.toggle("show", !!opts.preview);

      wg.setGazeListener((data) => {
        if (!running) return;
        perfLoopTick();
        // WebGazer's loop runs per animation frame and re-analyses the SAME camera
        // image when it outruns the camera. A repeat is not a new observation: it
        // would pass the steadiness check, shrink jitter and inflate sample counts.
        if (!isNewVideoFrame()) {
          FACE.ref = wg.getTracker?.()?.getPositions?.() ?? FACE.ref; // its re-detection is not "fresh"
          return;
        }
        Q.frames++; // tracker sampling rate for the HUD (camera frames)
        frameSeq++; // every camera frame gets a number (logged with each sample)
        noteFaceFreshness();

        // Head Motion Mode: 3D head pitch & yaw derived from rigid facial landmarks.
        // Only from a face seen in THIS frame; with no face the pointer stops.
        if (trackingMode === "head") {
          const head = computeHeadPoseCoords();
          if (head) {
            noteQualitySample(head.x, head.y);
            post({ evt: "gaze", x: head.x, y: head.y, mode: "head", seq: frameSeq, ft: performance.now() });
          }
          return;
        }

        // When calibrating: record a sample for the active dot if the eyes are steady
        // (one per camera frame), and stream predictions for the validation dots.
        if (isCalibrating) {
          collectCalibSample();
          if (data && Number.isFinite(data.x) && Number.isFinite(data.y)) {
            // Same clamping as the live "gaze" events, so calibration-time validation
            // and "check accuracy" measure the same quantity.
            const clampedX = Math.max(-100, Math.min(window.innerWidth + 100, data.x));
            const clampedY = Math.max(-100, Math.min(window.innerHeight + 100, data.y));
            post({ evt: "calibGaze", x: clampedX, y: clampedY, seq: frameSeq, ft: performance.now() });
          }
          return;
        }

        if (!data) return;
        // WebGazer returns viewport-space pixels (this frame == full viewport).
        const x = data.x;
        const y = data.y;
        if (Number.isFinite(x) && Number.isFinite(y)) {
          const clampedX = Math.max(-100, Math.min(window.innerWidth + 100, x));
          const clampedY = Math.max(-100, Math.min(window.innerHeight + 100, y));
          noteQualitySample(clampedX, clampedY);
          post({ evt: "gaze", x: clampedX, y: clampedY, mode: "gaze", seq: frameSeq, ft: performance.now() });
        }
      });

      // Start WebGazer. On first run this loads the FaceMesh model, so it can take
      // a few seconds. begin() resolves once the video pipeline is up.
      console.info("[Drishti/frame] webgazer.begin() …");
      await wg.begin();

      // begin() can resolve before the tracker's model is actually ready to emit
      // predictions. Poll isReady() briefly so we don't declare "ready" too early.
      if (typeof wg.isReady === "function") {
        const t0 = Date.now();
        while (!wg.isReady() && Date.now() - t0 < 15000) {
          await new Promise((r) => setTimeout(r, 200));
        }
      }
      console.info("[Drishti/frame] webgazer ready:", typeof wg.isReady === "function" ? wg.isReady() : "n/a");

      // Head mode: reuse the neutral pose saved on an earlier page (if recent).
      await loadHeadNeutral();
      applyHeadNeutral();

      // WebGazer's tracker survives stop()/start(): its landmarks from BEFORE this
      // start must not count as a face seen now.
      FACE.ref = wg.getTracker?.()?.getPositions?.() ?? null;
      FACE.freshAt = 0;
      watchVideoFrames();
      installGazeModel(); // before instrumentPipeline: its timer then wraps this hook once
      instrumentPipeline();
      running = true;
      startQualityLoop();
      post({ evt: "ready" });
    } catch (err) {
      running = false;
      const name = (err && err.name) || "";
      const message =
        (err && (err.message || err.name)) || "camera/model unavailable";
      // Log the FULL error to the frame console so we can see model/WASM failures.
      console.error("[Drishti/frame] webgazer.begin() failed:", err);
      // Common cases: NotAllowedError (permission denied), NotFoundError (no cam),
      // NotReadableError (cam busy), or a model/WASM load failure. Surface it.
      post({ evt: "error", name, message: String(message) });
      try { wg.end(); } catch (_) {}
    }
  }

  // --- Calibration (review problem 6) --------------------------------------------
  // The content script shows one dot at a time and tells us where it is
  // ("calibPoint"). We record one sample per camera frame while the user's eyes are
  // STEADY — judged from the face itself (eyes open, head still, iris still), never
  // from where the tracker currently thinks they are looking. Grading samples by the
  // tracker's own guess was circular: a badly-off corner could never be fixed.
  let isCalibrating = false;
  let prevHead = null;
  let prevIris = null;
  let calibPt = null; // { x, y, target, n, startedAt, relaxed } for the active dot

  /**
   * Is the user holding a steady fixation right now? Call once per camera frame.
   * strict=false (after a few seconds on one dot, or Space) only needs an open-eyed
   * face, so users with tremor or nystagmus can still finish calibration.
   */
  function checkFixation(strict) {
    const positions = wg?.getTracker?.()?.getPositions?.();
    if (!FACE.freshThisFrame || !positions || positions.length < 468) {
      prevHead = null;
      prevIris = null;
      return { ok: false, reason: "no-face" };
    }

    // 1. Eyes open: eye aspect ratio (lid gap ÷ eye width) of both eyes.
    const p159 = positions[159], p145 = positions[145], p33 = positions[33], p133 = positions[133];
    const p386 = positions[386], p374 = positions[374], p263 = positions[263], p362 = positions[362];
    const leftH = Math.hypot(p159[0] - p145[0], p159[1] - p145[1]);
    const leftW = Math.hypot(p33[0] - p133[0], p33[1] - p133[1]) || 1;
    const rightH = Math.hypot(p386[0] - p374[0], p386[1] - p374[1]);
    const rightW = Math.hypot(p263[0] - p362[0], p263[1] - p362[1]) || 1;
    if ((leftH / leftW + rightH / rightW) / 2 < 0.125) return { ok: false, reason: "blink" };

    // 2. Head still: nose-bridge movement since the last frame (video pixels).
    //    With no previous frame to compare against, steadiness is unknown, not proven.
    const hadReference = !!(prevHead && prevIris);
    const head = positions[168] || positions[1];
    const headDelta = prevHead ? Math.hypot(head[0] - prevHead[0], head[1] - prevHead[1]) : 0;
    prevHead = [head[0], head[1]];

    // 3. Eyes still: iris position inside the eye opening (needs iris landmarks),
    //    else the eye-corner midpoint relative to the nose bridge.
    let irisDelta = 0, irisLimit;
    if (positions.length > 473) {
      const p468 = positions[468], p473 = positions[473];
      const cur = [
        ((p468[0] - p33[0]) / leftW + (p473[0] - p362[0]) / rightW) / 2,
        ((p468[1] - p159[1]) / (leftH || 1) + (p473[1] - p386[1]) / (rightH || 1)) / 2,
      ];
      if (prevIris) irisDelta = Math.hypot(cur[0] - prevIris[0], cur[1] - prevIris[1]);
      prevIris = cur;
      irisLimit = 0.045;
    } else {
      const cur = [(p33[0] + p133[0] + p263[0] + p362[0]) / 4 - head[0], (p159[1] + p145[1] + p386[1] + p374[1]) / 4 - head[1]];
      if (prevIris) irisDelta = Math.hypot(cur[0] - prevIris[0], cur[1] - prevIris[1]);
      prevIris = cur;
      irisLimit = 2.5;
    }

    if (!strict) return { ok: true, reason: "relaxed" };
    if (!hadReference) return { ok: false, reason: "settling" };
    if (headDelta > 4.5) return { ok: false, reason: "head-moving" };
    if (irisDelta > irisLimit) return { ok: false, reason: "eyes-moving" };
    return { ok: true, reason: "steady" };
  }

  /** Start recording samples for one dot (viewport px). */
  function startCalibPoint(x, y, target) {
    if (!wg || !running || !isCalibrating || !Number.isFinite(x) || !Number.isFinite(y)) return;
    calibPt = { x, y, target: Math.max(1, Math.min(40, target | 0)), n: 0, startedAt: performance.now(), relaxed: false };
    prevHead = null;
    prevIris = null;
  }

  /** Called once per camera frame while calibrating. */
  function collectCalibSample() {
    const p = calibPt;
    if (!p) return;
    const relaxed = p.relaxed || performance.now() - p.startedAt > (CAL?.STRICT_MS || 3000);
    const fx = checkFixation(!relaxed);
    if (fx.ok) {
      try {
        // Pairs THIS frame's eye features with the dot. WebGazer silently skips the
        // call when it has no eye features, so count only what it actually stored.
        const before = regSampleCount();
        wg.recordScreenPosition(p.x, p.y, "click");
        const after = regSampleCount();
        const windowFull = before >= (wg.params?.dataWindowSize || CAL?.DATA_WINDOW || 150);
        if (after > before || (windowFull && FACE.freshThisFrame)) p.n++;
      } catch (_) {}
    }
    post({ evt: "calibProgress", n: p.n, target: p.target, ok: fx.ok, reason: fx.reason, relaxed });
    if (p.n >= p.target) {
      calibPt = null;
      post({ evt: "calibPointDone", n: p.n });
    }
  }

  let calibGen = 0; // bumped by calibration start / stop: invalidates in-flight restores

  async function onCalibStart() {
    calibGen++;
    console.info("[Drishti/frame] Calibration started: clearing old regression data");
    isCalibrating = true;
    calibPt = null;
    resetQualityBaseline(); // the pose held during calibration becomes the new baseline
    resetSteadiness();
    prevHead = null;
    prevIris = null;
    if (wg && typeof wg.clearData === "function") {
      try {
        await wg.clearData();
      } catch (err) {
        console.warn("[Drishti/frame] Error clearing regression data:", err);
      }
    }
  }

  function onCalibEnd() {
    console.info("[Drishti/frame] Calibration ended");
    isCalibrating = false;
    calibPt = null;
    commitBaseline(5, "calibration");
    resetSteadiness();
    prevHead = null;
    prevIris = null;
  }

  // --- Saved calibration + head neutral pose (persist across pages) --------------
  // Stored in this extension's own IndexedDB (chrome-extension:// origin): web pages
  // cannot read it. Eye images are shrunk to the 10×6-pixel thumbnails WebGazer
  // actually learns from — enough to rebuild the model, too small to identify anyone.
  // Expires after CAL.MAX_AGE_MS; "forget calibration" deletes it.
  const KV_GAZE = "gazeCalibration";
  const KV_HEAD = "headNeutral";
  let dbPromise = null;

  function openDb() {
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open("drishti", 1);
        req.onupgradeneeded = () => req.result.createObjectStore("kv");
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      dbPromise.catch(() => { dbPromise = null; });
    }
    return dbPromise;
  }

  async function kv(op, key, value) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("kv", op === "get" ? "readonly" : "readwrite");
      const store = tx.objectStore("kv");
      const req = op === "get" ? store.get(key) : op === "put" ? store.put(value, key) : store.delete(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  function windowGeometry() {
    return {
      innerW: window.innerWidth, innerH: window.innerHeight,
      outerW: window.outerWidth, outerH: window.outerHeight,
      screenX: window.screenX, screenY: window.screenY,
      dpr: window.devicePixelRatio || 1,
    };
  }

  function shrinkEye(eye) {
    const patch = wg.util.resizeEye(eye, 10, 6);
    return { patch, imagex: eye.imagex, imagey: eye.imagey, width: 10, height: 6 };
  }

  /** id = the calibration's ID (its creation time, ms), shared with the content
   *  script so logs and the accuracy card name the same calibration. */
  async function saveCalibration(validation, id) {
    if (!wg || !CAL) return;
    const savedAt = Number.isFinite(id) ? id : Date.now();
    try {
      const data = wg.getRegression()?.[0]?.getData?.() || [];
      const samples = data
        .filter((s) => s && s.type === "click" && s.eyes?.left && s.eyes?.right)
        .map((s) => ({ screenPos: [s.screenPos[0], s.screenPos[1]], type: "click", eyes: { left: shrinkEye(s.eyes.left), right: shrinkEye(s.eyes.right) } }));
      if (!samples.length) return;
      await kv("put", KV_GAZE, {
        version: CAL.STORE_VERSION,
        savedAt,
        geometry: windowGeometry(),
        samples,
        baseline: Q.baseline,
        validation: validation || null,
      });
      if (Q.baselineSource === "calibration") Q.baselineAt = savedAt;
      console.info(`[Drishti/frame] Calibration saved (${samples.length} samples)`);
    } catch (err) {
      console.warn("[Drishti/frame] Could not save calibration:", err?.message || err);
    }
  }

  /** Load + check the saved calibration (no camera needed). */
  async function readSavedCalibration() {
    let saved = null;
    try {
      saved = await kv("get", KV_GAZE);
    } catch (err) {
      console.warn("[Drishti/frame] Could not read saved calibration:", err?.message || err);
    }
    const chk = CAL.restoreCheck(saved, { now: Date.now(), geometry: windowGeometry() });
    // An incomplete validation is not a calibration worth reusing.
    if (chk.ok && saved.validation?.grade === "incomplete") return { saved, chk: { ok: false, reason: "unvalidated" } };
    return { saved, chk };
  }

  /** Camera-free: would a restore succeed? Lets auto-resume skip opening the camera. */
  async function peekCalibration(reqId) {
    if (!CAL) return post({ evt: "calibPeeked", reqId, ok: false, reason: "error" });
    const { chk } = await readSavedCalibration();
    post({ evt: "calibPeeked", reqId, ok: chk.ok, reason: chk.reason });
  }

  async function restoreCalibration(reqId) {
    const reply = (extra) => post({ evt: "calibRestored", reqId, ...extra });
    if (!wg || !running || !CAL) return reply({ ok: false, reason: "not-running" });
    const gen = calibGen;
    const { saved, chk } = await readSavedCalibration();
    // A calibration started (or tracking stopped) while we were reading: don't
    // overwrite the new model with the old one.
    if (gen !== calibGen || !running || isCalibrating) return reply({ ok: false, reason: "superseded" });
    if (!chk.ok) return reply({ ok: false, reason: chk.reason });
    try {
      await wg.clearData();
      if (gen !== calibGen || !running || isCalibrating) return reply({ ok: false, reason: "superseded" });
      const reg = wg.getRegression()?.[0];
      // Page zoom differs from when it was saved → rescale the dot positions.
      reg.setData(saved.samples.map((s) => ({ ...s, screenPos: [s.screenPos[0] * chk.scale, s.screenPos[1] * chk.scale] })));
      Q.baseline = saved.baseline || null; // HUD guides the user back to the calibrated pose
      Q.baselineSource = Q.baseline ? "restored" : null;
      Q.baselineAt = Q.baseline ? saved.savedAt : null;
      Q.acc = null;
      resetSteadiness();
      console.info(`[Drishti/frame] Calibration restored (${saved.samples.length} samples, ${chk.ageMin} min old)`);
      // A touch-up correction made for this calibration (same zoom rescale as the dots).
      const o = saved.offset;
      const offset = o && Number.isFinite(o.dx) && Number.isFinite(o.dy)
        ? { dx: o.dx * chk.scale, dy: o.dy * chk.scale, at: o.at ?? null, afterPx: o.afterPx ?? null } : null;
      reply({ ok: true, ageMin: chk.ageMin, savedAt: saved.savedAt, validation: saved.validation || null, offset });
    } catch (err) {
      console.warn("[Drishti/frame] Could not restore calibration:", err?.message || err);
      reply({ ok: false, reason: "error" });
    }
  }

  /** Quick touch-up: remember its correction with the saved calibration it was made for. */
  async function saveCalibOffset(dx, dy, id, afterPx) {
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
    try {
      const saved = await kv("get", KV_GAZE);
      if (!saved || saved.savedAt !== id) return; // a different (or no) saved calibration
      saved.offset = { dx, dy, at: Date.now(), afterPx: Number.isFinite(afterPx) ? afterPx : null };
      await kv("put", KV_GAZE, saved);
    } catch (err) {
      console.warn("[Drishti/frame] Could not save touch-up:", err?.message || err);
    }
  }

  async function forgetCalibration() {
    savedHead = null;
    try {
      await kv("delete", KV_GAZE);
      await kv("delete", KV_HEAD);
      post({ evt: "toast", msg: "🗑️ Saved calibration deleted from this computer", ms: 3000 });
    } catch (err) {
      post({ evt: "toast", msg: `Could not delete calibration: ${err?.message || err}`, ms: 3500 });
    }
  }

  // Head mode's "looking straight ahead" pose. Before, it was re-captured on every
  // page from wherever the head pointed while the page loaded.
  let savedHead = null;

  async function loadHeadNeutral() {
    try {
      const h = await kv("get", KV_HEAD);
      savedHead = CAL && CAL.headNeutralCheck(h, Date.now()).ok ? h : null;
    } catch (_) {
      savedHead = null;
    }
  }

  /** Use the saved neutral pose if there is one; otherwise anchor on the next frame. */
  function applyHeadNeutral() {
    neutralYaw = savedHead ? savedHead.yaw : null;
    neutralPitch = savedHead ? savedHead.pitch : null;
  }

  function saveHeadNeutral() {
    if (!CAL || !Number.isFinite(neutralYaw) || !Number.isFinite(neutralPitch)) return;
    savedHead = { version: CAL.STORE_VERSION, savedAt: Date.now(), yaw: neutralYaw, pitch: neutralPitch };
    kv("put", KV_HEAD, savedHead).catch(() => {});
  }

  function preview(on) {
    if (!wg) return;
    try {
      wg.showVideoPreview(!!on);
      document.documentElement.classList.toggle("show", !!on);
    } catch (_) {}
  }

  // --- Tracking-quality measurements for the HUD (sent ~5×/s as evt "quality") ------
  // Raw numbers only; src/content/quality.js turns them into good/fair/poor + hints.
  // Baseline = the user's pose during calibration (or the first ~2 s in head mode),
  // so "turned / closer / further" is always relative to how they were calibrated.
  const Q = {
    timer: null,
    s2s: [],          // sample-to-sample step lengths, px (saccades excluded)
    lastPt: null,
    baseline: null,   // { yaw, pitch, roll, scale }
    acc: null,        // running sums while collecting a baseline
    canvas: null,
    ctx: null,
    luma: null,
    lumaAt: 0,
    frames: 0,        // tracker callbacks since the last tick (→ sampling rate)
    lastTickAt: 0,
    closedSince: [0, 0], // per eye: when it was first seen closed (0 = open)
    baselineSource: null, // "calibration" | "restored" | "auto" — where the reference pose came from
    baselineAt: null,     // when that reference was made (epoch ms)
  };

  // --- Is the face in THIS camera frame? (audit fix A1) ------------------------------
  // WebGazer keeps its last landmarks when it loses the face (getEyePatches returns
  // early without clearing them), so getPositions() would keep reporting a face that
  // is gone and the HUD would freeze on "Tracking: Good". A successful detection
  // always stores a NEW array, so a changed array reference = a face seen this frame.
  const FACE = { ref: null, freshThisFrame: false, freshAt: 0, lostPosted: false };
  const FACE_STALE_MS = 300; // ~3 missed frames at 10 Hz before "no face"
  let frameSeq = 0;

  function noteFaceFreshness() {
    const pos = wg?.getTracker?.()?.getPositions?.();
    FACE.freshThisFrame = !!pos && pos !== FACE.ref && pos.length >= 468;
    if (FACE.freshThisFrame) {
      FACE.ref = pos;
      FACE.freshAt = performance.now();
      FACE.lostPosted = false;
    } else if (!faceVisible() && !FACE.lostPosted) {
      FACE.lostPosted = true;
      resetSteadiness(); // a frozen pointer has no jitter; don't report "steady"
      post({ evt: "faceLost" }); // content stops the pointer so nothing dwells/fires
    }
  }

  // New-camera-frame detector (requestVideoFrameCallback.presentedFrames). If the
  // callback is unavailable or silent (e.g. video not composited), every loop
  // iteration counts as new — the old behaviour — rather than freezing tracking.
  // --- Where does each frame's time go? (diagnostics for the tracking log) ------------
  // camFps   camera frames the <video> presented per second (requestVideoFrameCallback)
  // loopHz   WebGazer loop iterations per second, including repeats of the same image
  // meshMs   mean wall time of one FaceMesh pass (tracker.getEyePatches)
  // predictMs mean time of one gaze-model prediction (regression.predict)
  // audioMsPerS / longTaskMsPerS  main-thread time per second spent on the voice VAD,
  //          and on any task over 50 ms (browser-reported)
  // maxGapMs longest pause between two loop iterations
  const PERF = {
    loops: 0, lastLoopAt: 0, maxGap: 0, meshMs: 0, meshN: 0, predMs: 0, predN: 0,
    audioMs: 0, longMs: 0, presentedAtTick: null, observer: null,
  };
  // Which machine produced the log (speed step S, measurement phase): the graphics
  // chip the browser draws with ("SwiftShader" or "Basic Render" = no hardware
  // acceleration), CPU cores, and whether the laptop is on battery.
  const HW = { gpu: null, cores: null, onBattery: null, probed: false };
  function probeHardware() {
    if (HW.probed) return;
    HW.probed = true;
    HW.cores = Number.isFinite(navigator.hardwareConcurrency) ? navigator.hardwareConcurrency : null;
    try {
      const gl = document.createElement("canvas").getContext("webgl");
      if (gl) {
        const info = gl.getExtension("WEBGL_debug_renderer_info");
        HW.gpu = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER) || "") || null;
        gl.getExtension("WEBGL_lose_context")?.loseContext();
      }
    } catch (_) { /* unknown stays empty in the log */ }
    try {
      navigator.getBattery?.().then((b) => {
        const update = () => { HW.onBattery = !b.charging; };
        update();
        b.addEventListener("chargingchange", update);
      }).catch(() => {});
    } catch (_) {}
  }

  function perfLoopTick() {
    const t = performance.now();
    if (PERF.lastLoopAt) PERF.maxGap = Math.max(PERF.maxGap, t - PERF.lastLoopAt);
    PERF.lastLoopAt = t;
    PERF.loops++;
  }
  // --- Gaze model: smoothing (plan item G) + solve once per data change (speed) -------
  // WebGazer's RidgeReg.predict() re-solves (XᵀX + λI)w = Xᵀy TWICE per camera frame
  // (x and y) from calibration samples that only change when one is added: 40–48 ms
  // of every ~200 ms loop in the 9 Dec Edge logs. Here the weights are solved once
  // per change of the samples or the smoothing level and reused every frame.
  // CAL.ridgeWeights is WebGazer's arithmetic in the same order, so predictions are
  // unchanged. λ follows the smoothing level (CAL.ridgeLambda, see calibration.js).
  let smoothing = CAL?.DEFAULT_SMOOTHING || "off";
  let lastLambda = null;
  const MODEL = new WeakMap(); // regression → { win, ver, level, lambda, w }
  function modelFor(reg) {
    const win = reg.eyeFeaturesClicks; // init() (clearData) swaps in a new window
    const ver = reg.__drishtiVer || 0; // bumped by every addData (record, redo, restore)
    let m = MODEL.get(reg);
    if (!(m && m.win === win && m.ver === ver && m.level === smoothing)) {
      const lambda = CAL ? CAL.ridgeLambda(win?.data || [], smoothing) : 1e-5;
      m = { win, ver, level: smoothing, lambda, w: null };
      MODEL.set(reg, m);
    }
    reg.ridgeParameter = m.lambda;
    lastLambda = m.lambda;
    return m;
  }
  function installGazeModel() {
    for (const reg of wg?.getRegression?.() || []) {
      if (!reg || reg.__drishtiModel || typeof reg.predict !== "function") continue;
      const predict = reg.predict;
      const addData = reg.addData;
      // Every route that changes the samples goes through addData: recordScreenPosition
      // (calibration, redo) and setData (restore).
      if (typeof addData === "function") {
        reg.addData = function (...args) {
          this.__drishtiVer = (this.__drishtiVer || 0) + 1;
          return addData.apply(this, args);
        };
      }
      // Only WebGazer's plain ridge model has the solve we reproduce.
      const cacheable = reg.name === "ridge" && typeof CAL?.ridgeWeights === "function"
        && typeof wg.util?.getEyeFeats === "function";
      reg.predict = function (eyes) {
        let m = null;
        try { m = modelFor(this); } catch (e) { /* keep WebGazer's own λ */ }
        // WebGazer's own path whenever it would do something we don't: its Kalman
        // filter, or mouse-move "trail" samples (never recorded here: mouse listeners off).
        if (!cacheable || !m || wg.params?.applyKalmanFilter || this.trailTimes?.length) {
          return predict.call(this, eyes);
        }
        if (!eyes || this.eyeFeaturesClicks.length === 0) return null; // as WebGazer
        try {
          if (!m.w) {
            m.w = CAL.ridgeWeights(this.eyeFeaturesClicks.data,
              [this.screenXClicksArray.data, this.screenYClicksArray.data], m.lambda);
          }
          const h = wg.util.getEyeFeats(eyes);
          const [wx, wy] = m.w;
          let x = 0;
          for (let i = 0; i < h.length; i++) x += h[i] * wx[i];
          let y = 0;
          for (let i = 0; i < h.length; i++) y += h[i] * wy[i];
          return { x: Math.floor(x), y: Math.floor(y) };
        } catch (e) {
          return predict.call(this, eyes);
        }
      };
      reg.__drishtiModel = true;
    }
  }

  function instrumentPipeline() {
    const timed = (obj, name, onDone) => {
      if (!obj || typeof obj[name] !== "function" || obj[name].__drishtiTimed) return;
      const fn = obj[name];
      const wrapped = function (...args) {
        const t0 = performance.now();
        const r = fn.apply(this, args);
        if (r && typeof r.then === "function") return r.finally(() => onDone(performance.now() - t0));
        onDone(performance.now() - t0);
        return r;
      };
      wrapped.__drishtiTimed = true;
      obj[name] = wrapped;
    };
    try {
      timed(wg.getTracker?.(), "getEyePatches", (ms) => { PERF.meshMs += ms; PERF.meshN++; });
      for (const reg of wg.getRegression?.() || []) timed(reg, "predict", (ms) => { PERF.predMs += ms; PERF.predN++; });
    } catch (e) {
      console.warn("[Drishti/frame] timing diagnostics unavailable:", e);
    }
    if (!PERF.observer && typeof PerformanceObserver === "function") {
      try {
        PERF.observer = new PerformanceObserver((list) => {
          for (const e of list.getEntries()) PERF.longMs += e.duration;
        });
        PERF.observer.observe({ type: "longtask", buffered: false });
      } catch (_) { PERF.observer = null; }
    }
  }
  function perfWindow(now, since) {
    const dt = since ? now - since : 0;
    const perS = (v) => (dt > 0 ? Math.round((v * 1000) / dt) : null);
    const presented = VID.el ? VID.presented : null;
    const out = {
      camFps: presented != null && PERF.presentedAtTick != null ? perS(presented - PERF.presentedAtTick) : null,
      loopHz: perS(PERF.loops),
      meshMs: PERF.meshN ? Math.round((PERF.meshMs / PERF.meshN) * 10) / 10 : null,
      predictMs: PERF.predN ? Math.round((PERF.predMs / PERF.predN) * 10) / 10 : null,
      audioMsPerS: perS(PERF.audioMs),
      longTaskMsPerS: perS(PERF.longMs),
      maxGapMs: PERF.maxGap ? Math.round(PERF.maxGap) : null,
    };
    PERF.presentedAtTick = presented;
    PERF.loops = 0; PERF.maxGap = 0; PERF.meshMs = 0; PERF.meshN = 0; PERF.predMs = 0; PERF.predN = 0;
    PERF.audioMs = 0; PERF.longMs = 0;
    return out;
  }

  const VID = { el: null, presented: 0, lastUsed: -1, lastCbAt: 0 };
  function watchVideoFrames() {
    const v = document.getElementById("webgazerVideoFeed");
    if (!v || typeof v.requestVideoFrameCallback !== "function" || VID.el === v) return;
    VID.el = v;
    const onFrame = (_now, meta) => {
      if (VID.el !== v) return;
      VID.presented = meta?.presentedFrames ?? VID.presented + 1;
      VID.lastCbAt = performance.now();
      v.requestVideoFrameCallback(onFrame);
    };
    v.requestVideoFrameCallback(onFrame);
  }
  function isNewVideoFrame() {
    if (!VID.el || performance.now() - VID.lastCbAt > 500) return true;
    if (VID.presented === VID.lastUsed) return false;
    VID.lastUsed = VID.presented;
    return true;
  }

  function faceVisible() {
    return FACE.freshAt > 0 && performance.now() - FACE.freshAt < FACE_STALE_MS;
  }

  function resetSteadiness() {
    Q.s2s = [];
    Q.lastPt = null;
  }

  function regSampleCount() {
    const d = wg?.getRegression?.()?.[0]?.getData?.();
    return Array.isArray(d) ? d.length : 0;
  }
  // Webcam assumptions for the ≈cm estimate (documented, not measured):
  const IRIS_MM = 11.7;     // human horizontal iris diameter is ~11.7 mm (±0.5) across adults
  const CAM_HFOV_DEG = 62;  // typical laptop webcam horizontal field of view
  const EYE_CLOSED_EAR = 0.15;
  const Q_SACCADE_PX = 120; // larger jumps are eye movements, not jitter
  const Q_WINDOW = 30;      // ~1 s of samples at 30 fps

  /** Feed every pointer sample (gaze or head) for the precision estimate. */
  function noteQualitySample(x, y) {
    if (Q.lastPt) {
      const d = Math.hypot(x - Q.lastPt.x, y - Q.lastPt.y);
      if (d < Q_SACCADE_PX) {
        Q.s2s.push(d); // step length; summarised by CAL.typicalStepPx
        if (Q.s2s.length > Q_WINDOW) Q.s2s.shift();
      }
    }
    Q.lastPt = { x, y };
  }

  /** Head pose + face size from FaceMesh landmarks (video pixel space). */
  function measureFace() {
    if (!faceVisible()) return null; // stale landmarks are not a face
    const positions = wg?.getTracker?.()?.getPositions?.();
    if (!positions || positions.length < 468) return null;
    const p1 = positions[1], p168 = positions[168], p33 = positions[33];
    const p263 = positions[263], p152 = positions[152];
    if (!p1 || !p168 || !p33 || !p263 || !p152) return null;
    const faceW = Math.hypot(p263[0] - p33[0], p263[1] - p33[1]) || 1;
    const faceH = Math.hypot(p152[0] - p168[0], p152[1] - p168[1]) || 1;
    const video = document.getElementById("webgazerVideoFeed");
    const vw = video?.videoWidth || 640;
    const vh = video?.videoHeight || 480;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < 468; i += 6) { // sparse pass is enough for a bounding box
      const p = positions[i];
      if (!p) continue;
      if (p[0] < minX) minX = p[0];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[1] > maxY) maxY = p[1];
    }
    // Per-eye openness (eye aspect ratio: lid gap ÷ eye width). Eye A = landmarks
    // 33/133/159/145, eye B = 263/362/386/374. Not labelled left/right on purpose.
    const ear = (top, bottom, outer, inner) => {
      const a = positions[top], b = positions[bottom], o = positions[outer], n = positions[inner];
      if (!a || !b || !o || !n) return null;
      return Math.hypot(a[0] - b[0], a[1] - b[1]) / (Math.hypot(o[0] - n[0], o[1] - n[1]) || 1);
    };
    const earA = ear(159, 145, 33, 133);
    const earB = ear(386, 374, 263, 362);

    // ≈ distance from iris size (needs the refined 478-point mesh with iris landmarks).
    let distanceCm = null;
    let irisPx = null;
    if (positions.length >= 478) {
      const d = (i, j) => Math.hypot(positions[i][0] - positions[j][0], positions[i][1] - positions[j][1]);
      irisPx = (d(469, 471) + d(474, 476)) / 2;
      const focalPx = vw / 2 / Math.tan(((CAM_HFOV_DEG / 2) * Math.PI) / 180);
      const cm = irisPx > 1 ? (focalPx * IRIS_MM) / irisPx / 10 : null;
      distanceCm = cm && cm >= 20 && cm <= 150 ? Math.round(cm) : null;
    }

    return {
      earA,
      earB,
      distanceCm,
      irisPx, // raw input of the ≈cm estimate (logged so cm can be recomputed)
      vw,
      yaw: (p1[0] - (p33[0] + p263[0]) / 2) / faceW,
      pitch: (p1[1] - p168[1]) / faceH,
      roll: (Math.atan2(p263[1] - p33[1], p263[0] - p33[0]) * 180) / Math.PI,
      scale: faceW / vw,
      bbox: { x: minX / vw, y: minY / vh, w: (maxX - minX) / vw, h: (maxY - minY) / vh },
    };
  }

  /** Mean brightness (0–255) of the face region, sampled at most twice a second. */
  function measureLuma(face) {
    const now = performance.now();
    if (now - Q.lumaAt < 500) return Q.luma;
    Q.lumaAt = now;
    const video = document.getElementById("webgazerVideoFeed");
    if (!video || video.readyState < 2 || !video.videoWidth) return Q.luma;
    if (!Q.canvas) {
      Q.canvas = document.createElement("canvas");
      Q.canvas.width = 64;
      Q.canvas.height = 36;
      Q.ctx = Q.canvas.getContext("2d", { willReadFrequently: true });
    }
    try {
      Q.ctx.drawImage(video, 0, 0, 64, 36);
      const b = face?.bbox;
      const x = b ? Math.max(0, Math.floor(b.x * 64)) : 0;
      const y = b ? Math.max(0, Math.floor(b.y * 36)) : 0;
      const w = b ? Math.max(1, Math.min(64 - x, Math.ceil(b.w * 64))) : 64;
      const h = b ? Math.max(1, Math.min(36 - y, Math.ceil(b.h * 36))) : 36;
      const d = Q.ctx.getImageData(x, y, w, h).data;
      let sum = 0;
      for (let i = 0; i < d.length; i += 4) sum += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
      Q.luma = Math.round(sum / (d.length / 4));
    } catch (_) {
      /* frame not ready */
    }
    return Q.luma;
  }

  function addToBaseline(face) {
    if (!Q.acc) Q.acc = { n: 0, yaw: 0, pitch: 0, roll: 0, scale: 0 };
    Q.acc.n++;
    Q.acc.yaw += face.yaw;
    Q.acc.pitch += face.pitch;
    Q.acc.roll += face.roll;
    Q.acc.scale += face.scale;
  }

  function commitBaseline(minSamples = 5, source = "auto") {
    const a = Q.acc;
    if (a && a.n >= minSamples) {
      Q.baseline = { yaw: a.yaw / a.n, pitch: a.pitch / a.n, roll: a.roll / a.n, scale: a.scale / a.n };
      Q.baselineSource = source;
      Q.baselineAt = Date.now();
    }
    Q.acc = null;
  }

  function resetQualityBaseline() {
    Q.baseline = null;
    Q.baselineSource = null;
    Q.baselineAt = null;
    Q.acc = null;
  }

  function qualityTick() {
    if (!running) return;
    const now = performance.now();
    const hz = Q.lastTickAt ? Math.round((Q.frames * 1000) / (now - Q.lastTickAt)) : null;
    const perf = perfWindow(now, Q.lastTickAt);
    Q.frames = 0;
    Q.lastTickAt = now;
    const face = measureFace();
    // How long each eye has been continuously closed (blinks are ~100-400 ms).
    const closedMs = [face?.earA, face?.earB].map((e, i) => {
      if (e == null || e >= EYE_CLOSED_EAR) { Q.closedSince[i] = 0; return 0; }
      if (!Q.closedSince[i]) Q.closedSince[i] = now;
      return Math.round(now - Q.closedSince[i]);
    });
    if (face) {
      if (isCalibrating) {
        addToBaseline(face); // committed at calibration end
      } else if (!Q.baseline) {
        // Head mode (no calibration) or a reset: settle on the first ~2 s.
        addToBaseline(face);
        if (Q.acc.n >= 10) commitBaseline(10, "auto");
      }
    }
    const s2s = Q.s2s;
    post({
      evt: "quality",
      seq: frameSeq,              // tracker frame counter at this reading
      frameMs: Math.round(now),   // frame clock (performance.now)
      irisPx: face?.irisPx ?? null,
      videoW: face?.vw ?? null,
      baselineSource: Q.baselineSource,
      baselineAt: Q.baselineAt,
      faceFound: !!face,
      yaw: face?.yaw ?? null,
      pitch: face?.pitch ?? null,
      roll: face?.roll ?? null,
      scale: face?.scale ?? null,
      luma: measureLuma(face),
      precisionPx: CAL ? CAL.typicalStepPx(s2s) : null,
      hz,
      eyeClosedMs: face ? closedMs : null,
      distanceCm: face?.distanceCm ?? null,
      baseline: Q.baseline,
      calibrating: isCalibrating,
      mode: trackingMode,
      smoothing,
      ridgeLambda: lastLambda,
      gpu: HW.gpu,
      cpuCores: HW.cores,
      onBattery: HW.onBattery,
      ...perf,
    });
  }

  function startQualityLoop() {
    if (Q.timer) return;
    Q.timer = setInterval(qualityTick, 200);
  }

  function stopQualityLoop() {
    clearInterval(Q.timer);
    Q.timer = null;
    Q.frames = 0;
    Q.lastTickAt = 0;
    PERF.presentedAtTick = null;
    PERF.lastLoopAt = 0;
    Q.closedSince = [0, 0];
    Q.s2s = [];
    Q.lastPt = null;
  }

  // --- Head Pose Kinematics (Pitch & Yaw via 3D FaceMesh Landmarks) ---
  let trackingMode = "gaze"; // "gaze" or "head"
  let headSensitivity = CAL?.DEFAULT_HEAD_SENSITIVITY || "normal";
  let neutralYaw = null;
  let neutralPitch = null;
  let lastRawHeadYaw = 0;
  let lastRawHeadPitch = 0;

  function computeHeadPoseCoords() {
    if (!wg || !running || !FACE.freshThisFrame) return null; // no face in this frame → no pointer
    const tracker = wg.getTracker();
    if (!tracker) return null;
    const positions = tracker.getPositions();
    if (!positions || positions.length < 468) return null;

    // Landmark 1: Nose tip
    // Landmark 168: Nose bridge (midpoint between eyes)
    // Landmark 33: Outer left eye corner
    // Landmark 263: Outer right eye corner
    // Landmark 152: Chin bottom
    const p1 = positions[1];
    const p168 = positions[168];
    const p33 = positions[33];
    const p263 = positions[263];
    const p152 = positions[152];

    if (!p1 || !p168 || !p33 || !p263 || !p152) return null;

    // 1. Horizontal Head Yaw: Scale-invariant offset of nose tip relative to eye midpoint
    const midEyeX = (p33[0] + p263[0]) / 2;
    const faceW = Math.hypot(p263[0] - p33[0], p263[1] - p33[1]) || 1;
    const rawYaw = (p1[0] - midEyeX) / faceW;

    // 2. Vertical Head Pitch: Scale-invariant distance from nose bridge to nose tip
    const faceH = Math.hypot(p152[0] - p168[0], p152[1] - p168[1]) || 1;
    const rawPitch = (p1[1] - p168[1]) / faceH;

    lastRawHeadYaw = rawYaw;
    lastRawHeadPitch = rawPitch;

    // Auto-anchor neutral reference on initial face capture (only when no recent
    // neutral pose was saved on an earlier page), and remember it for later pages.
    if (neutralYaw === null || neutralPitch === null) {
      neutralYaw = rawYaw;
      neutralPitch = rawPitch;
      saveHeadNeutral();
    }

    const deltaYaw = rawYaw - neutralYaw;
    const deltaPitch = rawPitch - neutralPitch;

    // Sensitivity gains: ±12° head turn and ±10° nod covers the full viewport
    // × the user's Head sensitivity setting (calibration.js HEAD_SENSITIVITY).
    const k = CAL ? CAL.headSensitivityGain(headSensitivity) : 1;
    const GAIN_YAW = 4.2 * k;
    const GAIN_PITCH = 4.8 * k;

    const targetX = (window.innerWidth / 2) + (deltaYaw * window.innerWidth * GAIN_YAW);
    const targetY = (window.innerHeight / 2) + (deltaPitch * window.innerHeight * GAIN_PITCH);

    return {
      x: Math.max(-50, Math.min(window.innerWidth + 50, targetX)),
      y: Math.max(-50, Math.min(window.innerHeight + 50, targetY)),
    };
  }

  function recenterHeadPose() {
    if (trackingMode === "head" && !faceVisible()) {
      post({ evt: "toast", msg: "Can't see your face — look at the camera, then say \u201crecenter\u201d again", ms: 3000 });
      return;
    }
    if (Number.isFinite(lastRawHeadYaw) && Number.isFinite(lastRawHeadPitch) && lastRawHeadPitch !== 0) {
      neutralYaw = lastRawHeadYaw;
      neutralPitch = lastRawHeadPitch;
      console.info(`[Drishti/frame] Head pose re-centered to neutral: yaw=${neutralYaw.toFixed(3)}, pitch=${neutralPitch.toFixed(3)}`);
      post({ evt: "toast", msg: "🎯 Head pose re-centered to neutral", ms: 2000 });
      if (trackingMode === "head") saveHeadNeutral(); // later pages start from this pose
    } else {
      neutralYaw = null;
      neutralPitch = null;
    }
  }

  // --- Two-Stage Audio Processing: Decibel Gate + RNNoise Neural VAD ---
  let audioCtx = null;
  let audioStream = null;
  let audioSource = null;
  let scriptNode = null;
  let silentGain = null;
  let rnnModule = null;
  let rnnState = null;
  let rnnInPtr = null;
  let rnnOutPtr = null;
  let isAudioRunning = false;

  async function initRNNoise() {
    if (rnnModule) return rnnModule;
    if (typeof window.createRNNWasmModule !== "function") {
      console.warn("[Drishti/frame] createRNNWasmModule not found in frame");
      return null;
    }
    try {
      const wasmUrl = ext.runtime.getURL("src/vendor/rnnoise/rnnoise.wasm");
      const resp = await fetch(wasmUrl);
      if (!resp.ok) throw new Error(`RNNoise WASM fetch failed: ${resp.status}`);
      const wasmBinary = new Uint8Array(await resp.arrayBuffer());

      // Isolate global Module during initialization to prevent cross-library collisions
      const savedModule = window.Module;
      window.Module = undefined;
      if (typeof self !== "undefined") self.Module = undefined;

      try {
        rnnModule = await window.createRNNWasmModule({ wasmBinary });
      } finally {
        if (savedModule) window.Module = savedModule;
      }

      rnnInPtr = rnnModule._malloc(480 * 4);
      rnnOutPtr = rnnModule._malloc(480 * 4);
      rnnState = rnnModule._rnnoise_create(null);
      console.info("[Drishti/frame] RNNoise WASM initialized successfully!");
      return rnnModule;
    } catch (err) {
      console.error("[Drishti/frame] RNNoise initialization failed:", err);
      return null;
    }
  }

  async function startAudioProcessor() {
    if (isAudioRunning) {
      post({ evt: "audioReady" });
      return;
    }
    try {
      await initRNNoise();

      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextClass) {
        console.warn("[Drishti/frame] Web Audio API not supported in this frame");
        return;
      }

      audioStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          sampleRate: 48000,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });

      audioCtx = new AudioContextClass({ sampleRate: 48000 });
      audioSource = audioCtx.createMediaStreamSource(audioStream);

      // Buffer size 512 samples (~10.6ms at 48kHz), 1 input, 1 output
      scriptNode = audioCtx.createScriptProcessor(512, 1, 1);

      const sampleQueue = [];
      const tempFloat32 = new Float32Array(480);
      const DB_GATE_THRESHOLD = -44; // dB: normal speech is -30 to -15 dB; ambient room noise is < -50 dB
      const HANGOVER_MS = 350;       // ms: speech continuity hold time to bridge word pauses
      let lastGateOpenTime = 0;
      let lastPostTime = 0;
      let lastReportedSpeech = false;
      let smoothedVad = 0;

      scriptNode.onaudioprocess = (e) => {
        if (!isAudioRunning) return;
        const aT0 = performance.now();
        try { audioProcess(e); } finally { PERF.audioMs += performance.now() - aT0; }
      };
      const audioProcess = (e) => {
        const input = e.inputBuffer.getChannelData(0);

        // 1. Stage 1: Fast Decibel / RMS Energy Gate
        let sumSq = 0;
        for (let i = 0; i < input.length; i++) {
          sumSq += input[i] * input[i];
        }
        const rms = Math.sqrt(sumSq / input.length);
        const dB = rms > 1e-5 ? 20 * Math.log10(rms) : -100;

        const now = performance.now();
        if (dB >= DB_GATE_THRESHOLD) {
          lastGateOpenTime = now;
        }
        const gateOpen = (now - lastGateOpenTime) < HANGOVER_MS;

        // 2. Queue samples for RNNoise (480-sample blocks at 48kHz = 10ms frames)
        for (let i = 0; i < input.length; i++) {
          sampleQueue.push(input[i]);
        }

        let latestVad = smoothedVad;
        if (rnnModule && rnnState && gateOpen) {
          while (sampleQueue.length >= 480) {
            const frame = sampleQueue.splice(0, 480);
            for (let i = 0; i < 480; i++) {
              // Scale browser Float32 [-1.0, 1.0] to 16-bit PCM scale [-32768, 32767]
              tempFloat32[i] = frame[i] * 32767;
            }
            rnnModule.HEAPF32.set(tempFloat32, rnnInPtr / 4);
            const prob = rnnModule._rnnoise_process_frame(rnnState, rnnOutPtr, rnnInPtr);
            // Exponential moving average for smooth, chatter-free speech presence
            smoothedVad = (smoothedVad * 0.35) + (prob * 0.65);
            latestVad = smoothedVad;
          }
        } else {
          // Discard sample backlog when gate is closed to prevent latency buildup
          if (sampleQueue.length > 960) {
            sampleQueue.splice(0, sampleQueue.length - 480);
          }
          smoothedVad = smoothedVad * 0.6; // decay toward zero
          latestVad = smoothedVad;
        }

        // Stage 2: Neural VAD threshold (>= 0.65 confidence)
        const isSpeech = gateOpen && (latestVad >= 0.65);

        // State dispatch: immediate on transition, throttled to ~120ms during continuous speech/silence
        const stateChanged = (isSpeech !== lastReportedSpeech);
        if (stateChanged || (now - lastPostTime > 120)) {
          lastReportedSpeech = isSpeech;
          lastPostTime = now;
          post({
            evt: "audioState",
            gateOpen,
            isSpeech,
            vadProb: Math.round(latestVad * 100) / 100,
            dB: Math.round(dB),
          });
        }
      };

      audioSource.connect(scriptNode);

      // Connect scriptNode to destination via zero-gain node to keep the Web Audio clock active
      silentGain = audioCtx.createGain();
      silentGain.gain.value = 0;
      scriptNode.connect(silentGain);
      silentGain.connect(audioCtx.destination);

      isAudioRunning = true;
      console.info("[Drishti/frame] Audio processor active with RNNoise neural VAD + Decibel gate");
      post({ evt: "audioReady" });
    } catch (err) {
      console.error("[Drishti/frame] Audio processor start error:", err);
      post({ evt: "audioError", error: String(err?.message || err) });
    }
  }

  function stopAudioProcessor() {
    isAudioRunning = false;
    if (scriptNode) {
      try { scriptNode.disconnect(); } catch (_) {}
      scriptNode = null;
    }
    if (silentGain) {
      try { silentGain.disconnect(); } catch (_) {}
      silentGain = null;
    }
    if (audioSource) {
      try { audioSource.disconnect(); } catch (_) {}
      audioSource = null;
    }
    if (audioStream) {
      try {
        audioStream.getTracks().forEach((t) => t.stop());
      } catch (_) {}
      audioStream = null;
    }
    if (audioCtx) {
      try { audioCtx.close(); } catch (_) {}
      audioCtx = null;
    }
    if (rnnModule && rnnState) {
      try {
        rnnModule._rnnoise_destroy(rnnState);
        rnnState = rnnModule._rnnoise_create(null);
      } catch (_) {}
    }
    console.info("[Drishti/frame] Audio processor stopped");
    post({ evt: "audioStopped" });
  }

  function stop() {
    stopQualityLoop();
    calibGen++;
    calibPt = null;
    isCalibrating = false;
    FACE.freshAt = 0;
    FACE.lostPosted = false;
    VID.el = null;
    if (!wg) return;
    try {
      wg.clearGazeListener();
      wg.pause();
      // WebGazer's end() only pauses and removes its elements; it never stops the
      // camera. Stop the tracks ourselves so the camera light really goes off
      // (and a later start() doesn't stack a second stream on top).
      const video = document.getElementById("webgazerVideoFeed");
      video?.srcObject?.getTracks?.().forEach((t) => t.stop());
      if (video) video.srcObject = null;
      wg.end();
    } catch (_) {}
    running = false;
    document.documentElement.classList.remove("show");
    post({ evt: "stopped" });
  }

  // Commands from the content script — ONLY via the authenticated runtime port.
  // There is deliberately no window "message" listener: the host page can post to
  // this frame, and it must not be able to start the camera or microphone.
  // --- Speech recognition (voice commands) ------------------------------------------
  // Runs HERE, in the extension origin, not in the web page: the microphone is then
  // allowed once for Tara instead of once per website. One recognizer session; the
  // content script (voice.js) owns restarts, noise gating and parsing. Events mirror
  // the Web Speech API: start / result / error / end.
  let speechRec = null;
  function speechStart(lang) {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) { post({ evt: "speech", type: "error", error: "unsupported" }); post({ evt: "speech", type: "end" }); return; }
    // A site's Permissions-Policy can forbid the microphone in embedded frames. Say so,
    // so the content script listens in the page instead (that asks on that site).
    const policyBlocked = !!(document.featurePolicy && !document.featurePolicy.allowsFeature("microphone"));
    if (policyBlocked) { post({ evt: "speech", type: "error", error: "not-allowed", policyBlocked: true }); post({ evt: "speech", type: "end" }); return; }
    if (!speechRec) {
      const r = new SR();
      r.continuous = true;
      r.interimResults = false;
      r.maxAlternatives = 1;
      r.onstart = () => post({ evt: "speech", type: "start" });
      r.onresult = (e) => {
        const res = e.results?.[e.results.length - 1];
        if (res?.[0]) post({ evt: "speech", type: "result", transcript: res[0].transcript, isFinal: !!res.isFinal });
      };
      r.onerror = async (e) => {
        // not-allowed: did the USER refuse Tara, or is the mic just unavailable here?
        let permission = null;
        if (e.error === "not-allowed") {
          permission = await navigator.permissions?.query({ name: "microphone" }).then((p) => p.state).catch(() => null);
        }
        post({ evt: "speech", type: "error", error: e.error, permission });
      };
      r.onend = () => post({ evt: "speech", type: "end" });
      speechRec = r;
    }
    speechRec.lang = lang || navigator.language || "en-US";
    try { speechRec.start(); } catch (_) { /* already running */ }
  }
  function speechStop() {
    try { speechRec?.stop(); } catch (_) {}
  }

  function onPortMessage(d) {
    if (!d || typeof d !== "object") return;
    if (d.evt === "rejected") {
      rejected = true; // not our session (or a duplicate frame): stay idle, don't retry
      console.warn("[Drishti/frame] connection rejected by content script");
      return;
    }
    if (d.evt === "welcome") {
      reconnects = 0;
      return;
    }
    if (!d.cmd) return;
    switch (d.cmd) {
      case "start":         start(d.opts || {}); break;
      case "calibStart":    onCalibStart(); break;
      case "calibPoint":    startCalibPoint(d.x, d.y, d.target); break;
      case "calibRelax":    if (calibPt) calibPt.relaxed = true; break;
      case "calibPointStop": calibPt = null; break;
      case "calibEnd":      onCalibEnd(); break;
      case "calibSave":     saveCalibration(d.validation, d.id); break;
      case "calibRestore":  restoreCalibration(d.reqId); break;
      case "calibPeek":     peekCalibration(d.reqId); break;
      case "calibForget":   forgetCalibration(); break;
      case "calibOffset":   saveCalibOffset(d.dx, d.dy, d.id, d.afterPx); break;
      case "speechStart":   speechStart(d.lang); break;
      case "speechStop":    speechStop(); break;
      case "startAudio":    startAudioProcessor(); break;
      case "stopAudio":     stopAudioProcessor(); break;
      case "setTrackingMode":
        trackingMode = d.mode === "head" ? "head" : "gaze";
        resetQualityBaseline();
        applyHeadNeutral();
        console.info(`[Drishti/frame] Tracking mode switched to: ${trackingMode}`);
        break;
      case "setHeadSensitivity":
        headSensitivity = CAL ? CAL.headSensitivityLevel(d.level) : "normal";
        // Asked for in this tab (voice): take the current pose as "straight ahead", so a
        // more sensitive level doesn't throw the pointer to the edge of the screen.
        if (d.recenter && trackingMode === "head" && FACE.freshThisFrame
            && Number.isFinite(lastRawHeadYaw) && Number.isFinite(lastRawHeadPitch)) {
          neutralYaw = lastRawHeadYaw;
          neutralPitch = lastRawHeadPitch;
          saveHeadNeutral();
        }
        console.info(`[Drishti/frame] Head sensitivity: ${headSensitivity}`);
        break;
      case "setSmoothing":
        smoothing = CAL ? CAL.smoothingLevel(d.level) : "off";
        console.info(`[Drishti/frame] Smoothing: ${smoothing}`);
        break;
      case "recenter":
        recenterHeadPose();
        // Head mode: the new neutral pose is also the HUD's new reference. (Gaze mode
        // keeps the calibration pose: a recenter offset doesn't restore accuracy.)
        if (trackingMode === "head") resetQualityBaseline();
        break;
      case "preview":       preview(d.on); break;
      case "stop":          stop(); break;
    }
  }

  // Open the private channel. The content script treats our authenticated "hello"
  // as "loaded" and then sends "start".
  connect();
})();
