// Drishti 2.0 — Dwell state machine (plan §4)
//
//   IDLE ──point enters zone──▶ HOVER ──dwell 1 s──▶ CONFIRM(fill ring) ──▶ FIRE
//     ▲                           │                                            │
//     └────────point leaves───────┘◀──────────── cooldown 400ms ──────────────┘
//
// Design goal: input-agnostic. It consumes a stream of (x, y) VIEWPORT points and
// hit-tests them against registered zone rectangles. In Step 2 those points come
// from the mouse; in Step 3 they come from WebGazer — nothing else changes.
//
// It runs its own requestAnimationFrame tick using the LAST known point, so dwell
// keeps progressing even when the pointer is perfectly still (mouse stopped, or a
// steady gaze). Movement events only update the point; the tick drives the timing.

(() => {
  "use strict";
  const root = typeof window !== "undefined" ? window : globalThis;
  const NS = (root.Drishti = root.Drishti || {});
  const log = (...a) => NS.log?.(...a);

  const STATE = { IDLE: "IDLE", HOVER: "HOVER", COOLDOWN: "COOLDOWN" };

  // User-adjustable dwell time (Tara settings page, or voice "dwell slower/faster").
  // Default 1 s (was 0.75 s: testers found things fired too fast); the range covers fast
  // experienced users up to tremor / shaky pointers.
  const DWELL_RANGE = { min: 500, max: 2000, def: 1000, voiceStep: 250 };
  const OLD_DEFAULT_MS = 750;

  /**
   * One-time move to the new 1 s default for people who never chose a dwell time
   * (their saved 750 is just the old default). Returns a settings patch, or null.
   * dwellChosen is set whenever the user changes it (settings slider or voice).
   */
  function dwellDefaultPatch(s) {
    if (!s || s.dwellDefault === DWELL_RANGE.def) return null;
    const patch = { dwellDefault: DWELL_RANGE.def };
    if (!s.dwellChosen && (s.dwellMs === undefined || Number(s.dwellMs) === OLD_DEFAULT_MS)) patch.dwellMs = DWELL_RANGE.def;
    return patch;
  }

  /**
   * How long a zone takes to fire. A zone can ask to be slower than the sidebar:
   * dwellScale (e.g. 2 = twice the user's dwell time, at most maxMs).
   */
  function zoneDwellMs(zone, dwellMs) {
    const scale = Number(zone?.dwellScale);
    if (!(scale > 0) || scale === 1) return dwellMs;
    return Math.min(zone.maxDwellMs || 3000, Math.round(dwellMs * scale));
  }

  /** A dwell time in ms, clamped to DWELL_RANGE and rounded to 10 ms; junk → the default. */
  function clampDwellMs(v) {
    const n = Number(v);
    if (v === null || v === "" || !Number.isFinite(n)) return DWELL_RANGE.def;
    return Math.round(Math.min(DWELL_RANGE.max, Math.max(DWELL_RANGE.min, n)) / 10) * 10;
  }

  // Sticky buttons (review problem 6). Gaze and head pointers jitter; without this,
  // a pointer on the border between two buttons flips between them and the dwell
  // ring restarts from 0 on every flip. The button being dwelled keeps the lock
  // until another one is CLEARLY nearer (by 25% of a button height) for 150 ms.
  const STICKY_MARGIN = 0.25;
  const STICKY_HOLD_MS = 150;

  /**
   * Pure choice of the zone under a gaze/head pointer.
   * @param {{zone:object, distY:number, height:number}[]} cands zones in the trigger band
   * @param {string|null} currentId zone being dwelled now
   * @param {{id:string, since:number}|null} challenger a nearer zone waiting to take over
   * @returns {{zone:object|null, challenger:object|null}}
   */
  function chooseZone(cands, currentId, challenger, now) {
    if (!cands.length) return { zone: null, challenger: null };
    const best = cands.reduce((a, c) => (c.distY < a.distY ? c : a));
    const cur = currentId ? cands.find((c) => c.zone.id === currentId) : null;
    if (!cur || best === cur) return { zone: best.zone, challenger: null };
    const clearlyNearer = best.distY < cur.distY - STICKY_MARGIN * cur.height;
    if (!clearlyNearer) return { zone: cur.zone, challenger: null };
    if (challenger?.id === best.zone.id) {
      if (now - challenger.since >= STICKY_HOLD_MS) return { zone: best.zone, challenger: null };
      return { zone: cur.zone, challenger };
    }
    return { zone: cur.zone, challenger: { id: best.zone.id, since: now } };
  }

  class DwellEngine {
    /**
     * @param {object} opts
     * @param {number} opts.dwellMs     ms of steady dwell before firing
     * @param {number} opts.cooldownMs  ms lockout after a fire
     * @param {(info:object)=>void} opts.onState  called every tick with {state, zoneId, progress}
     * @param {(zone:object)=>void} opts.onFire   called once when a zone fires
     */
    constructor({ dwellMs = DWELL_RANGE.def, cooldownMs = 400, onState, onFire }) {
      this.dwellMs = clampDwellMs(dwellMs);
      this.cooldownMs = cooldownMs;
      this.onState = onState || (() => {});
      this.onFire = onFire || (() => {});

      this.zones = []; // [{ id, action, getRect: () => DOMRect }]
      this.point = null; // { x, y } last known viewport point
      this.state = STATE.IDLE;
      this.zoneId = null; // zone currently being dwelled
      this._challenger = null; // nearer zone waiting to take the lock (sticky buttons)
      this.enterAt = 0; // performance.now() when HOVER began
      this.cooldownUntil = 0;

      this._running = false;
      this._tick = this._tick.bind(this);
    }

    setZones(zones) {
      this.zones = zones;
    }

    /**
     * Change the dwell time live. Progress is a 0–1 fraction, so a dwell already under
     * way simply continues at the new speed. Returns the time actually applied.
     */
    setDwellMs(ms) {
      this.dwellMs = clampDwellMs(ms);
      return this.dwellMs;
    }

    /** Feed a viewport point (mouse now, gaze later). */
    update(x, y, source = "gaze") {
      this.point = { x, y };
      this.source = source;
    }

    /** Point left the tracked surface entirely (e.g. mouse off-window). */
    clearPoint() {
      this.point = null;
    }

    start() {
      if (this._running) return;
      this._running = true;
      this.lastTickTime = performance.now();
      requestAnimationFrame(this._tick);
    }

    stop() {
      this._running = false;
      this._reset(STATE.IDLE);
    }

    /** Drop the ring in progress (e.g. the tiles were rebuilt with the same ids). */
    cancel() {
      if (this.state === STATE.COOLDOWN) return;
      this._reset(STATE.IDLE);
      this._emit(0);
    }

    _reset(state) {
      this.state = state;
      this.zoneId = null;
      this._challenger = null;
      this.progress = 0;
      this.lastTickTime = 0;
    }

    _zoneAt(x, y) {
      // 1. Mouse input: Strict physical hit testing.
      // The mouse cursor MUST be physically hovering over the button element.
      // Prevents the mouse from accidentally triggering dwell when elsewhere on the page.
      if (this.source === "mouse") {
        for (const z of this.zones) {
          const r = z.getRect();
          if (!r) continue;
          const btn = r.rawRect || r;
          if (x >= btn.left && x <= btn.right && y >= btn.top && y <= btn.bottom) {
            return z;
          }
        }
        return null;
      }

      // 2. Gaze input. Zones marked `exact` (the start page's big tiles) count only
      // inside their own box (plus `pad`, or 40 px for the one being dwelled), and win
      // over the sidebar's wide band: without this, looking at the clock above the
      // Search tile filled Search, and the band reached over the right-hand tiles.
      let exactHit = null;
      for (const z of this.zones) {
        if (!z.exact) continue;
        const r0 = z.getRect();
        if (!r0) continue;
        const r = r0.rawRect || r0; // the real button, never the sidebar's wide band
        const pad = z.id === this.zoneId ? 40 : (z.pad ?? 16);
        if (x >= r.left - pad && x <= r.right + pad && y >= r.top - pad && y <= r.bottom + pad) {
          if (z.id === this.zoneId) { exactHit = z; break; }
          exactHit = exactHit || z;
        }
      }
      if (exactHit) {
        this._challenger = null;
        return exactHit;
      }

      // Wide 35% horizontal Voronoi acquisition (sidebar), made sticky
      const cands = [];

      for (const z of this.zones) {
        if (z.exact) continue;
        const r = z.getRect();
        if (!r) continue;

        // Never trigger if gaze is looking at top header controls (Gaze/Voice toggles) or below container
        if (r.containerTop !== undefined && y < r.containerTop - 15) continue;
        if (r.containerBottom !== undefined && y > r.containerBottom + 15) continue;

        // Must be within expanded horizontal trigger band (right 35% of viewport)
        if (x >= r.left && x <= (r.right + 30)) {
          const centerY = (r.top + r.bottom) / 2;
          cands.push({ zone: z, distY: Math.abs(y - centerY), height: Math.max(1, r.bottom - r.top) });
        }
      }
      // Nearest button by vertical center, but the one being dwelled keeps the lock
      // unless another is clearly nearer for a moment (see chooseZone).
      const pick = chooseZone(cands, this.zoneId, this._challenger, performance.now());
      this._challenger = pick.challenger;
      return pick.zone;
    }

    _tick(now) {
      if (!this._running) return;

      // Cap the step: after a stall (hidden tab, busy page) the gap is not dwell time.
      const dt = Math.min(100, this.lastTickTime ? (now - this.lastTickTime) : 16);
      this.lastTickTime = now;

      // Cooldown: ignore all input until it elapses.
      if (this.state === STATE.COOLDOWN) {
        if (now >= this.cooldownUntil) {
          this._reset(STATE.IDLE);
        }
        this._emit(0);
        return requestAnimationFrame(this._tick);
      }

      const p = this.point;
      const zone = p ? this._zoneAt(p.x, p.y) : null;

      if (zone) {
        if (zone.id !== this.zoneId) {
          // Switched to a new zone (logged on transition only, never per frame)
          log(`[Drishti/dwell] enter '${zone.id}' at (${p.x.toFixed(0)}, ${p.y.toFixed(0)}) via ${this.source}`);
          this.zoneId = zone.id;
          this.state = STATE.HOVER;
          this.progress = 0;
          this.zoneSince = now;
        }

        // Accumulate progress, but not while another button is challenging the lock
        // (the user has probably moved on; don't let the old button fire meanwhile).
        // A zone with startDelayMs only starts filling once the pointer has RESTED on it
        // that long, so sweeping across big tiles on the way somewhere doesn't count.
        const resting = now - (this.zoneSince ?? now) >= (zone.startDelayMs || 0);
        if (!this._challenger && resting) {
          this.progress = Math.min(1, this.progress + dt / zoneDwellMs(zone, this.dwellMs));
        }

        if (this.progress >= 1) {
          // FIRE
          log(`[Drishti/dwell] FIRE '${zone.id}'`);
          this.onFire(zone);
          this.state = STATE.COOLDOWN;
          this.cooldownUntil = now + this.cooldownMs;
          this.zoneId = null;
          this.progress = 0;
          this._emit(0);
        } else {
          this._emit(this.progress);
        }
      } else {
        // No zone: slowly decay progress (drain over 500ms)
        if (this.progress > 0) {
          this.progress = Math.max(0, this.progress - dt / 500);
          this._emit(this.progress);
        } else {
          if (this.state !== STATE.IDLE) {
            log(`[Drishti/dwell] leave '${this.zoneId}' → IDLE`);
            this.state = STATE.IDLE;
            this.zoneId = null;
          }
          this._emit(0);
        }
      }

      return requestAnimationFrame(this._tick);
    }

    _emit(progress) {
      this.onState({ state: this.state, zoneId: this.zoneId, progress });
    }
  }

  NS.DwellEngine = DwellEngine;
  NS.DWELL_STATE = STATE;
  NS.DWELL_RANGE = DWELL_RANGE;
  NS.clampDwellMs = clampDwellMs;
  NS.dwellDefaultPatch = dwellDefaultPatch;

  if (typeof module !== "undefined" && module.exports) module.exports = { chooseZone, DwellEngine, DWELL_RANGE, clampDwellMs, dwellDefaultPatch, zoneDwellMs };
})();
