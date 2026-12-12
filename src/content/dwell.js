// Drishti 2.0 — Dwell state machine (plan §4)
//
//   IDLE ──point enters zone──▶ HOVER ──dwell 750ms──▶ CONFIRM(fill ring) ──▶ FIRE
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
    constructor({ dwellMs = 750, cooldownMs = 400, onState, onFire }) {
      this.dwellMs = dwellMs;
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
      // Facial switch (plan item B):
      // false = "switch only": for the camera pointer the ring fills and the facial
      // switch selects. Mouse dwell still fires (sidebar buttons have no click handler).
      this.dwellFires = true;
      this._hold = null; // { progress } while a blink/mouth gesture is in progress

      this._running = false;
      this._tick = this._tick.bind(this);
    }

    setZones(zones) {
      this.zones = zones;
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

    /**
     * Pause dwell timing while a facial-switch gesture is in progress. The button
     * under the pointer stays highlighted; its ring shows `progress` (the gesture's
     * own build-up) or, when null, stays where it was. setHold(false) resumes.
     */
    setHold(on, progress = null) {
      this._hold = on ? { progress: Number.isFinite(progress) ? progress : null } : null;
    }

    /**
     * Select now at (x, y), for a facial switch: the button whose gaze zone contains
     * the point fires at once, with the usual cooldown. Uses the plain nearest-button
     * choice (no sticky challenger): the point is a single deliberate aim.
     * @returns {object|null} the zone that fired, or null (no button there / cooldown)
     */
    fireAt(x, y, { via = "switch", now = performance.now() } = {}) {
      if (this.state === STATE.COOLDOWN && now < this.cooldownUntil) return null;
      if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
      const zone = chooseZone(this._gazeCandidates(x, y), null, null, now).zone;
      if (!zone) return null;
      log(`[Drishti/dwell] FIRE '${zone.id}' via ${via} at (${x.toFixed(0)}, ${y.toFixed(0)})`);
      this.onFire(zone, { via });
      this.state = STATE.COOLDOWN;
      this.cooldownUntil = now + this.cooldownMs;
      this.zoneId = null;
      this._challenger = null;
      this.progress = 0;
      this._emit(0);
      return zone;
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

      // 2. Gaze input: Wide 35% horizontal Voronoi acquisition, made sticky
      // Nearest button by vertical center, but the one being dwelled keeps the lock
      // unless another is clearly nearer for a moment (see chooseZone).
      const pick = chooseZone(this._gazeCandidates(x, y), this.zoneId, this._challenger, performance.now());
      this._challenger = pick.challenger;
      return pick.zone;
    }

    /** Buttons whose gaze trigger band contains (x, y), with their vertical distance. */
    _gazeCandidates(x, y) {
      const cands = [];
      for (const z of this.zones) {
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
      return cands;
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

      // A facial-switch gesture is in progress: no dwell timing, just show the button.
      if (this._hold) {
        if (zone && zone.id !== this.zoneId) {
          this.zoneId = zone.id;
          this.state = STATE.HOVER;
          this.progress = 0;
        }
        if (!zone) this.zoneId = null;
        this._emit(this._hold.progress ?? (zone ? this.progress : 0));
        return requestAnimationFrame(this._tick);
      }

      if (zone) {
        if (zone.id !== this.zoneId) {
          // Switched to a new zone (logged on transition only, never per frame)
          log(`[Drishti/dwell] enter '${zone.id}' at (${p.x.toFixed(0)}, ${p.y.toFixed(0)}) via ${this.source}`);
          this.zoneId = zone.id;
          this.state = STATE.HOVER;
          this.progress = 0;
        }

        // Accumulate progress, but not while another button is challenging the lock
        // (the user has probably moved on; don't let the old button fire meanwhile).
        if (!this._challenger) this.progress = Math.min(1, this.progress + dt / this.dwellMs);

        if (this.progress >= 1 && !this.dwellFires && this.source !== "mouse") {
          // "Switch only": the full ring means "ready"; the facial switch selects.
          this._emit(1);
        } else if (this.progress >= 1) {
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

  if (typeof module !== "undefined" && module.exports) module.exports = { chooseZone, DwellEngine };
})();
