// Drishti 2.0 — Tracking-quality assessment (src/content/quality.js)
//
// Pure function: raw face/tracking measurements from the gaze frame in →
// { level, issues, deltas, meters } out. No DOM, so it is unit-tested in Node
// (tests/quality.test.js) and its thresholds are documented in one place.
//
// What it does NOT do: claim live ACCURACY. Accuracy needs a known target
// (validation dots, or a button fire) — see the HUD part 2 plan. Live signals here
// are positioning (pose, distance, light) and PRECISION (how jittery the pointer is).
//
// Inputs (from frame.js "quality" event):
//   faceFound   boolean
//   yaw, pitch  head-pose ratios (nose offset ÷ face width / height), camera image space
//   roll        degrees, line through the outer eye corners
//   scale       inter-ocular distance ÷ video width (bigger = closer to the camera)
//   luma        mean brightness of the face region, 0–255 (null if not measured yet)
//   precisionPx typical sample-to-sample distance of the raw pointer, CSS px: 1.2 × the
//               median step, which equals the RMS step for pure tracker noise but is not
//               pushed up by occasional small eye movements (null if too few samples)
//   steadyPx    eye mode: the same step measure (1.2 × median step, jumps ≥ 250 px left
//               out) AFTER the fixation filter (gaze-filter.js),
//               i.e. how much the pointer the user sees actually shakes. When present it
//               is what "pointer is noisy" is graded on: raw webcam eye signals are nearly
//               always > 70 px, but the filter takes that down to a few px, so grading the
//               raw figure kept the warning card open all the time after calibration.
//   baseline    { yaw, pitch, roll, scale } captured during calibration, or null
//   hz          tracker sampling rate (updates per second), null until measured
//   eyeClosedMs [a, b] how long each eye has been continuously closed (0 = open)
//   distanceCm  ≈ distance from iris size (assumes 11.7 mm iris, 62° webcam FOV), or null
//
// Thresholds are first estimates, to be tuned in the measurement phase (PROGRESS.md #7).

(() => {
  "use strict";

  const root = typeof window !== "undefined" ? window : globalThis;
  const NS = (root.Drishti = root.Drishti || {});

  const T = {
    yaw: { fair: 0.08, poor: 0.16 },      // ratio units (~ a few degrees per 0.04)
    pitch: { fair: 0.06, poor: 0.12 },
    roll: { fair: 8, poor: 15 },          // degrees
    zoomNear: { fair: 1.2, poor: 1.4 },   // current scale ÷ baseline scale
    zoomFar: { fair: 0.82, poor: 0.65 },
    absScaleFar: { fair: 0.06, poor: 0.045 }, // used only when there is no baseline yet
    lumaDark: { fair: 80, poor: 50 },
    lumaBright: { fair: 225, poor: 245 },
    precision: { fair: 70, poor: 140 },   // px, typical step of the raw (unsmoothed) pointer
    steady: { fair: 15, poor: 35 },       // px, typical step of the FILTERED eye pointer (good ≈ 4)
    noisyLuma: 110,                       // below this, light is the first advice for a noisy pointer
    noisyFarCm: 65,                       // beyond this, sitting closer is the first advice
    hz: { fair: 15, poor: 8 },            // tracker updates per second (webcams give ~30)
    oneEyeMs: 1000,                       // one eye hidden this long → glare / hair / squint
    bothEyesMs: 1500,                     // both closed this long → not a blink
  };

  // The camera image is NOT mirrored: when the user turns to THEIR right, the nose
  // moves to the image's left, so yaw decreases. Hints speak in the user's terms.
  // If a live test shows hints pointing the wrong way, flip this.
  const MIRROR_YAW = 1;

  const RANK = { good: 0, fair: 1, poor: 2 };

  function grade(value, { fair, poor }) {
    if (value >= poor) return "poor";
    if (value >= fair) return "fair";
    return "good";
  }

  /** Map |x| on [0, limit] to 1 → 0 (1 = perfect). */
  const closeness = (x, limit) => Math.max(0, 1 - Math.abs(x) / limit);

  function assessQuality(m = {}) {
    const issues = [];
    const add = (code, severity, text) => {
      if (severity !== "good") issues.push({ code, severity, text });
    };

    if (!m.faceFound) {
      return {
        level: "poor",
        issues: [{ code: "no-face", severity: "poor", text: "Face not visible — look at the screen" }],
        deltas: null,
        meters: { light: null, steady: null, pose: null, distance: null },
        top: "Face not visible — look at the screen",
      };
    }

    const b = m.baseline;
    let deltas = null;

    if (b) {
      const dYaw = (m.yaw - b.yaw) * MIRROR_YAW;
      const dPitch = m.pitch - b.pitch;
      const dRoll = m.roll - b.roll;
      const zoom = b.scale > 0 ? m.scale / b.scale : 1;
      deltas = { yaw: dYaw, pitch: dPitch, roll: dRoll, zoom };

      // dYaw > 0 → user turned to their LEFT (nose moved image-right) → ask to turn right.
      add("yaw", grade(Math.abs(dYaw), T.yaw), dYaw > 0 ? "Turn your head slightly right" : "Turn your head slightly left");
      // dPitch > 0 → head tipped down → ask to lift the chin.
      add("pitch", grade(Math.abs(dPitch), T.pitch), dPitch > 0 ? "Lift your chin slightly" : "Lower your chin slightly");
      add("roll", grade(Math.abs(dRoll), T.roll), "Straighten your head");

      if (zoom >= T.zoomNear.fair) add("near", grade(zoom, T.zoomNear), "Move back a little");
      if (zoom <= T.zoomFar.fair) {
        add("far", zoom <= T.zoomFar.poor ? "poor" : "fair", "Move closer to the camera");
      }
    } else if (Number.isFinite(m.scale) && m.scale > 0 && m.scale <= T.absScaleFar.fair) {
      add("far", m.scale <= T.absScaleFar.poor ? "poor" : "fair", "Move closer to the camera");
    }

    if (Number.isFinite(m.luma)) {
      if (m.luma <= T.lumaDark.fair) add("dark", m.luma <= T.lumaDark.poor ? "poor" : "fair", "Too dark — add light in front of you");
      else if (m.luma >= T.lumaBright.fair) add("bright", m.luma >= T.lumaBright.poor ? "poor" : "fair", "Too bright — avoid light behind or on the camera");
    }

    if (Number.isFinite(m.hz)) {
      if (m.hz < T.hz.fair) add("slow", m.hz < T.hz.poor ? "poor" : "fair", `Tracker slow (${m.hz} Hz) — close other tabs or apps`);
    }

    if (Array.isArray(m.eyeClosedMs)) {
      const [a, b] = m.eyeClosedMs;
      if (a >= T.bothEyesMs && b >= T.bothEyesMs) add("eyes-closed", "poor", "Eyes closed — tracking paused");
      else if (a >= T.oneEyeMs || b >= T.oneEyeMs) add("one-eye", "fair", "One eye isn't visible — check glasses glare or hair");
    }

    // Eye mode before the filtered figure exists (fewer than 10 filtered steps, e.g. the
    // mouse is in use): don't grade the raw signal, it is always "noisy" on a webcam.
    const eyeWaiting = m.mode === "gaze" && !Number.isFinite(m.steadyPx);
    const steadyOnly = Number.isFinite(m.steadyPx);
    const shake = steadyOnly ? m.steadyPx : m.precisionPx;
    const shakeT = steadyOnly ? T.steady : T.precision;
    if (Number.isFinite(shake) && !eyeWaiting) {
      // Pointer noise comes from the tracker (few iris pixels per screen pixel), not from
      // the user's head, so the advice is about light and distance, never "keep still".
      const dim = Number.isFinite(m.luma) && m.luma < T.noisyLuma;
      const far = Number.isFinite(m.distanceCm) && m.distanceCm > T.noisyFarCm;
      const tip = dim ? "add light on your face" : far ? "sit a little closer" : "more light or sitting closer usually helps";
      if (shake >= shakeT.fair) add("jitter", grade(shake, shakeT), `Pointer is noisy — ${tip}`);
    }

    issues.sort((a, c) => RANK[c.severity] - RANK[a.severity]);
    const level = issues.length ? issues[0].severity : "good";

    const meters = {
      // light: 1 inside the comfortable band, falling off towards too dark / too bright
      light: Number.isFinite(m.luma)
        ? Math.max(0, Math.min(1, m.luma < 140 ? (m.luma - T.lumaDark.poor) / (140 - T.lumaDark.poor) : (T.lumaBright.poor - m.luma) / (T.lumaBright.poor - 140)))
        : null,
      steady: Number.isFinite(shake) && !eyeWaiting ? closeness(shake, shakeT.poor) : null,
      pose: deltas
        ? Math.min(closeness(deltas.yaw, T.yaw.poor), closeness(deltas.pitch, T.pitch.poor), closeness(deltas.roll, T.roll.poor))
        : null,
      distance: deltas ? closeness(Math.log(deltas.zoom), Math.log(T.zoomNear.poor)) : null,
    };

    const eyes = Array.isArray(m.eyeClosedMs) ? m.eyeClosedMs.map((ms) => ms < T.oneEyeMs) : null;
    return {
      level, issues, deltas, meters, top: issues.length ? issues[0].text : "Tracking good",
      info: { hz: Number.isFinite(m.hz) ? m.hz : null, distanceCm: Number.isFinite(m.distanceCm) ? m.distanceCm : null, eyes },
    };
  }

  // ---- CSV log (measurement phase). One row per quality event; local only, saved on request.
  // The first 16 columns are the HUD's derived readings. The rest are the raw values
  // they were computed from (and the reference they were compared against), so a
  // reader can recompute zoom, angles and ≈cm from the log itself. seq / frame_ms
  // tie each row to the tracker's own frame counter and clock.
  const CSV_COLUMNS = [
    "time", "mode", "level", "issues", "face", "yaw", "pitch", "roll", "zoom", "distance_cm",
    "luma", "precision_px", "hz", "eye_a_closed_ms", "eye_b_closed_ms", "calibrating",
    "seq", "frame_ms", "raw_yaw", "raw_pitch", "raw_roll", "raw_scale",
    "baseline_yaw", "baseline_pitch", "baseline_roll", "baseline_scale", "baseline_source", "baseline_at",
    "iris_px", "video_w",
    // where the tracker spends its time (see PERF in src/gaze/frame.js)
    "cam_fps", "loop_hz", "mesh_ms", "predict_ms", "gesture_ms_per_s", "audio_ms_per_s", "longtask_ms_per_s", "max_gap_ms",
    // HUD part 2: offset applied to the gaze (recenter / touch-up), which setup the
    // figures belong to, the last measured error, recent click errors, bubble size
    "offset_dx", "offset_dy", "model_epoch", "measured_px", "measured_source",
    "click_n", "click_err_px", "click_shift_dx", "click_shift_dy", "bubble_px",
    // plan item G: smoothing level and the ridge λ it produced (at the end: old logs still parse)
    "smoothing", "ridge_lambda",
    // steady pointer (gaze-filter.js): the pointer's median frame-to-frame step AFTER the
    // fixation filter (compare precision_px, before it), its radius and the noise σ it measured
    "steady_px", "fix_radius_px", "noise_sigma_px",
  ];
  const num = (v, dp = 3) => (Number.isFinite(v) ? Number(v.toFixed(dp)) : "");

  function csvRow(raw, q, at = new Date()) {
    const d = q?.deltas;
    const b = raw.baseline || {};
    const cells = [
      at.toISOString(), raw.mode || "", q?.level || "", (q?.issues || []).map((i) => i.code).join("|"),
      raw.faceFound ? 1 : 0, num(d?.yaw), num(d?.pitch), num(d?.roll, 1), num(d?.zoom), num(raw.distanceCm, 0),
      num(raw.luma, 0), num(raw.precisionPx, 1), num(raw.hz, 0),
      num(raw.eyeClosedMs?.[0], 0), num(raw.eyeClosedMs?.[1], 0), raw.calibrating ? 1 : 0,
      num(raw.seq, 0), num(raw.frameMs, 1), num(raw.yaw, 4), num(raw.pitch, 4), num(raw.roll, 2), num(raw.scale, 4),
      num(b.yaw, 4), num(b.pitch, 4), num(b.roll, 2), num(b.scale, 4), raw.baselineSource || "", num(raw.baselineAt, 0),
      num(raw.irisPx, 1), num(raw.videoW, 0),
      num(raw.camFps, 0), num(raw.loopHz, 0), num(raw.meshMs, 1), num(raw.predictMs, 1),
      num(raw.gestureMsPerS, 0), num(raw.audioMsPerS, 0), num(raw.longTaskMsPerS, 0), num(raw.maxGapMs, 0),
      num(raw.offsetDx, 1), num(raw.offsetDy, 1), num(raw.modelEpoch, 0), num(raw.measuredPx, 1), raw.measuredSource || "",
      num(raw.clickN, 0), num(raw.clickErrPx, 1), num(raw.clickShiftDx, 1), num(raw.clickShiftDy, 1), num(raw.bubblePx, 0),
      raw.smoothing || "", Number.isFinite(raw.ridgeLambda) ? Number(raw.ridgeLambda.toPrecision(3)) : "",
      num(raw.steadyPx, 1), num(raw.fixRadiusPx, 0), num(raw.noiseSigmaPx, 1),
    ];
    return cells.map((c) => (/[",\n]/.test(String(c)) ? `"${String(c).replace(/"/g, '""')}"` : c)).join(",");
  }

  function csvHeader() {
    return CSV_COLUMNS.join(",");
  }

  NS.assessQuality = assessQuality;
  NS.qualityCsv = { row: csvRow, header: csvHeader };
  NS.QUALITY_THRESHOLDS = T;

  if (typeof module !== "undefined" && module.exports) {
    module.exports = { assessQuality, THRESHOLDS: T, csvRow, csvHeader, CSV_COLUMNS };
  }
})();
