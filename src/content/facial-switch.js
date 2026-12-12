// Drishti 2.0 — Facial switch (plan item B): a long blink or a held open mouth
// means "select now", as an alternative to waiting for the dwell ring.
//
// Pure and DOM-free. The gaze frame (src/gaze/frame.js) feeds it the eye and mouth
// openness of every camera frame and forwards its events to the content script,
// which aims at the pointer position from just before the gesture and fires the
// button through the dwell engine (dwell.js fireAt).
//
// Safety rules (every one is a unit test in tests/facial-switch.test.js):
//   • natural blinks (0.1–0.4 s) and resting the eyes (> 2 s) never fire;
//   • one eye closed (a wink, a droopy lid) is not a blink;
//   • talking never fires the mouth switch: a brief opening is too short, and any
//     opening during which the voice detector heard speech is ignored;
//   • a gesture must be seen in at least 2 camera frames (slow trackers, ~5 Hz);
//   • after a fire, nothing fires again for 1 s;
//   • "switch only" (dwell never fires) needs at least one switch to be on.

(() => {
  "use strict";
  const root = typeof window !== "undefined" ? window : globalThis;
  const NS = (root.Drishti = root.Drishti || {});

  const DEFAULTS = {
    blinkMinMs: 600,    // natural blinks last ~100–400 ms
    blinkMaxMs: 2000,   // longer = resting the eyes, not a command
    mouthHoldMs: 600,   // speech opens the mouth briefly; a held, wide opening is deliberate
    minFrames: 2,       // seen closed/open in at least this many camera frames
    cooldownMs: 1000,   // no second fire within this time of the first
    earFallback: 0.15,  // "closed" below this until the user's open-eye level is learned
    earRatio: 0.5,      // then: closed = below half of the user's typical open level
    earMin: 0.08,
    earMax: 0.2,
    marOpenMin: 0.45,   // mouth open = inner-lip gap ≥ 45 % of mouth width…
    marAboveRest: 0.3,  // …and ≥ 0.3 above the user's resting level
    speechHoldMs: 500,  // speech this recently (or during the opening) blocks the mouth switch
    learnN: 90,         // recent frames kept for the personal levels (~3 s at 30 Hz)
    learnMin: 15,       // frames needed before the personal levels replace the defaults
  };

  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

  /**
   * Eye and mouth openness from FaceMesh landmarks (any pixel scale).
   * Eye aspect ratio = lid gap ÷ eye width, the same measure frame.js uses for its
   * blink checks (eye A: 159/145 over 33/133, eye B: 386/374 over 263/362).
   * Mouth ratio = inner-lip gap (13/14) ÷ mouth width (corners 61/291).
   * @returns {{earA:number, earB:number, mar:number}|null}
   */
  function ratios(positions) {
    if (!positions || positions.length < 468) return null;
    const p = (i) => positions[i];
    const need = [33, 133, 159, 145, 263, 362, 386, 374, 61, 291, 13, 14];
    if (need.some((i) => !p(i))) return null;
    return {
      earA: dist(p(159), p(145)) / (dist(p(33), p(133)) || 1),
      earB: dist(p(386), p(374)) / (dist(p(263), p(362)) || 1),
      mar: dist(p(13), p(14)) / (dist(p(61), p(291)) || 1),
    };
  }

  /** Which switches act, and may dwell still fire? From the saved settings. */
  function switchConfig(settings = {}) {
    const blink = settings.switchBlink === true;
    const mouth = settings.switchMouth === true;
    // "Switch only" with every switch off would leave nothing that selects.
    return { blink, mouth, dwellFires: !(settings.switchOnly === true && (blink || mouth)) };
  }

  function percentile(values, p) {
    const s = values.slice().sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.floor(p * s.length))];
  }

  /**
   * One detector per tracking session. update() takes one camera frame and returns
   * the events it caused, in order:
   *   blink-start            both eyes just closed (content freezes the pointer)
   *   blink-armed            held long enough: reopening now will select
   *   blink-cancel           held too long (resting the eyes): reopening won't select
   *   fire {kind, heldMs}    select now ("blink" on reopening, "mouth" when held)
   *   blink-end {fired}      eyes open again (or face lost / switch turned off)
   *   mouth-progress {progress 0–1}   held open mouth building up (ring on the button)
   *   mouth-end              that build-up is over (fired, closed, talking, face lost)
   */
  function createDetector(opts = {}) {
    const o = { ...DEFAULTS, ...opts };
    let enabled = { blink: false, mouth: false };
    const openEars = []; // recent clearly-open eye levels (mean of both eyes)
    const restMars = []; // recent not-open mouth levels
    let lastFireAt = -Infinity;
    let speechAt = -Infinity;
    // blink state
    let closedAt = null, closedFrames = 0, armed = false, cancelled = false;
    // mouth state
    let mouthAt = null, mouthFrames = 0, mouthDone = false, mouthShown = false;

    const learn = (arr, v) => { arr.push(v); if (arr.length > o.learnN) arr.shift(); };
    const earThreshold = () => (openEars.length < o.learnMin ? o.earFallback
      : Math.min(o.earMax, Math.max(o.earMin, o.earRatio * percentile(openEars, 0.75))));
    const marThreshold = () => Math.max(o.marOpenMin,
      (restMars.length < o.learnMin ? 0 : percentile(restMars, 0.3)) + o.marAboveRest);

    function endBlink(ev, fired, t) {
      if (closedAt === null) return;
      ev.push({ type: "blink-end", fired, heldMs: Number.isFinite(t) ? t - closedAt : null });
      closedAt = null;
    }
    function endMouth(ev) {
      if (mouthShown) ev.push({ type: "mouth-end" });
      mouthShown = false;
    }
    function resetMouth(ev) {
      endMouth(ev);
      mouthAt = null;
    }

    return {
      DEFAULTS: o,
      /** Turn switches on/off. Returns events that close out a gesture in progress. */
      setEnabled(next = {}) {
        const ev = [];
        enabled = { blink: next.blink === true, mouth: next.mouth === true };
        if (!enabled.blink) endBlink(ev, false);
        if (!enabled.mouth) resetMouth(ev);
        return ev;
      },
      get enabled() { return { ...enabled }; },
      /** The voice detector heard speech at time t (same clock as update). */
      noteSpeech(t) { speechAt = t; },
      reset() {
        closedAt = null; mouthAt = null; mouthShown = false;
        openEars.length = 0; restMars.length = 0;
        lastFireAt = -Infinity; speechAt = -Infinity;
      },
      update({ t, earA, earB, mar }) {
        const ev = [];
        if (!Number.isFinite(earA) || !Number.isFinite(earB)) {
          // No face in this frame: whatever was in progress is over, without a fire.
          endBlink(ev, false, t);
          resetMouth(ev);
          return ev;
        }

        // --- Long blink: both eyes below the personal threshold ---
        const thr = earThreshold();
        const closed = earA < thr && earB < thr;
        if (!closed && Math.min(earA, earB) >= thr) learn(openEars, (earA + earB) / 2);
        if (enabled.blink) {
          if (closed) {
            if (closedAt === null) {
              closedAt = t; closedFrames = 0; armed = false; cancelled = false;
              ev.push({ type: "blink-start" });
            }
            closedFrames++;
            const held = t - closedAt;
            if (!cancelled && held > o.blinkMaxMs) {
              cancelled = true;
              ev.push({ type: "blink-cancel", heldMs: held });
            } else if (!armed && !cancelled && held >= o.blinkMinMs && closedFrames >= o.minFrames) {
              armed = true;
              ev.push({ type: "blink-armed", heldMs: held });
            }
          } else if (closedAt !== null) {
            const held = t - closedAt;
            const fire = !cancelled && closedFrames >= o.minFrames && held >= o.blinkMinMs
              && held <= o.blinkMaxMs && t - lastFireAt >= o.cooldownMs;
            if (fire) {
              lastFireAt = t;
              ev.push({ type: "fire", kind: "blink", heldMs: held });
            }
            endBlink(ev, fire, t);
          }
        }

        // --- Held open mouth (not while talking) ---
        if (Number.isFinite(mar)) {
          const open = mar >= marThreshold();
          if (!open && mouthAt === null) learn(restMars, mar);
          if (enabled.mouth) {
            if (open) {
              if (mouthAt === null) { mouthAt = t; mouthFrames = 0; mouthDone = false; }
              mouthFrames++;
              if (!mouthDone) {
                const talking = speechAt >= mouthAt || t - speechAt < o.speechHoldMs;
                const held = t - mouthAt;
                if (talking) {
                  mouthDone = true; // this opening is speech: never fires
                  endMouth(ev);
                } else if (held >= o.mouthHoldMs && mouthFrames >= o.minFrames && t - lastFireAt >= o.cooldownMs) {
                  mouthDone = true; // latched until the mouth closes
                  lastFireAt = t;
                  ev.push({ type: "fire", kind: "mouth", heldMs: held });
                  endMouth(ev);
                } else if (mouthFrames >= o.minFrames) {
                  mouthShown = true;
                  ev.push({ type: "mouth-progress", progress: Math.min(1, held / o.mouthHoldMs) });
                }
              }
            } else if (mouthAt !== null) {
              resetMouth(ev);
            }
          }
        }
        return ev;
      },
    };
  }

  const api = { DEFAULTS, ratios, switchConfig, createDetector };
  NS.facialSwitch = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})();
