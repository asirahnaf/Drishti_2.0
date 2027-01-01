# Tara — Progress & Resume Notes

> **Renamed (2026-12-13):** the project is now **Tara** (formerly the working name *Project Drishti*). Users see "Tara" (extension name, settings page, toasts, saved files `tara-*.csv` / `tara-screenshot-*.png`, wake word "Hey Tara"). Internal identifiers keep `drishti` on purpose — `window.Drishti`, the `drishti:settings` storage key, `drishti:*` message types, the `drishti-gaze` port and the `drishti` IndexedDB — so saved settings and calibrations survive the rename. Older notes below still say Drishti.

**Last worked:** 2026-12-08
**Resume at:** item 7 (measurement phase / user study) in the review-fix plan below. Gaze, calibration with validation, head mode, voice, link hints, dictation, Quick Talk and the tracking-quality HUD are all built and merged to `main`.

This tracks the §9 build order from `Drishti_2.0_Plan.md`. Open that plan for the
"why"; open this file for the "where we are".

---

## Review-fix plan (branch `fix/review-issues`, started 2026-11-29)

Safety tag before any fix: `v2.0-pre-fixes`. Code fixes come first; thesis numbers are
updated last so they describe the final code. (The rest of this file below is older
history and is refreshed in step 9.)

| # | Item | Status |
|---|------|--------|
| 1 | Gate verbose logging behind a debug flag (`drishtiDebug(true)` in the SW console) | ✅ `1b5567e` |
| 2 | Voice parser extracted to `voice-parser.js` + 109 tests (`npm test`); misrouted commands fixed | ✅ `4ff1885` |
| 3 | Private gaze-frame channel: extension port instead of `window.postMessage`; frame hidden from the page (+ white-overlay fix on dark-mode pages) | ✅ `ea66f4d` |
| 3b | Voice follow-ups found in testing: dictation hijack, URL search, tab control, visible-tab-only listening | ✅ `fee6c8f` |
| 4 | **Tracking-quality HUD, part 1** — live head angle vs calibration pose (camera-style level line), distance as a zoom badge (`1.0×` = calibration distance), lighting, precision (RMS sample-to-sample), overall quality light. `quality.js` (tested) + `hud.js`; Alt+H / "show tracking" pins it | ✅ `72c5f65` |
| 4b | HUD extras — tracker sampling rate (Hz), per-eye visibility (blinks ignored), ≈cm distance from iris size (assumes 11.7 mm iris + 62° webcam FOV), CSV tracking log saved on request ("save tracking log") | 🔄 Built, awaiting Edge test |
| 5 | **Calibration fix (problem 6)** — cursor hidden and no magnetic pull during calibration; one dot at a time, samples recorded by time (450 ms settle, then 12 per dot) only while the eyes are steady (face-based fixation check, relaxed after 3 s or with Space; Esc cancels); 5 validation dots at unseen spots report accuracy + jitter in px and ≈degrees, and any weak area is redone once; regression window 150 (9×12 + one redo). Calibration saved in the extension's IndexedDB (eye images shrunk to 10×6 px, expires after 6 h, "forget calibration" deletes) and reused on new pages when the window hasn't moved (page zoom is rescaled), with a 3 s posture check. Gaze runs only in the visible tab and auto-resumes. Head mode: neutral pose saved and reused across pages. Sticky sidebar buttons (25% margin, 150 ms) for gaze + head. Voice: "calibrate", "check accuracy" (both modes), "forget calibration". Accuracy rows saved with "save tracking log". `calibration.js` + `dwell.js` tested | 🔄 Built, awaiting Edge test |
| 5b | **Liveness & provenance (audit, 17-agent review)** — fresh-face detection (WebGazer keeps stale landmarks: a changed landmark array = face seen this frame; HUD shows "no face", pointer stops, nothing dwells); calibration counts a sample only if WebGazer stored it; "incomplete" instead of a grade when < 4/5 dots measured; distance averaged over the validation frames; validation dots shuffled + nudged per run; results card plots every raw sample, error lines, k/5 dots, before→after redo, fresh vs reused calibration (with ID/time) and the assumptions; HUD shows where its reference pose came from; logs: accuracy CSV with provenance columns, raw-samples CSV, tracking CSV with raw values + frame counter; `tools/recompute-accuracy.js` re-derives every accuracy figure independently (tested, incl. tamper detection). Viva demo: cover camera, look away on a dot, run the recompute tool | 🔄 Built, awaiting Edge test |
| 5c | **Review fixes (8-agent adversarial review: 35 confirmed, 3 refuted)** — camera tracks really stopped on disable (WebGazer end() never did; hidden tabs kept the camera on); duplicate video frames skipped (requestVideoFrameCallback); pre-restart landmarks never count as a face; stale pointer cleared when tracking stops / an overlay opens / face lost (mouse dwell untouched); dwell step capped and frozen while another button challenges; one shared enable(); camera-free calibration peek before auto-resume (no camera flash, preference turned off with reason); hidden tab no longer saves Gaze off; mode switch ends a running calibration/check; calibrate resets recenter offset (offset logged); incomplete calibrations not saved/reused; recompute tool checks px_per_cm/distance/precision_deg/bad_dots and passes honest empty runs; samples trimmed by whole runs; voice recenter/mode ReferenceError fixed (pre-existing); gestures restart after restore and in head mode; trackingMode synced across tabs. **Deferred (low):** head-mode HUD reference vs saved neutral pose; inner-window-size check on restore (would also reject harmless devtools docking) | 🔄 Built, awaiting Edge test |
| 5d | **First real Edge run → reliability + timing** — the 2 Dec run showed the tracker at ~5 Hz (switching abruptly between ~5 and ~25 Hz, in head mode too; not light, distance or the gaze model, which costs ~5 ms/frame). Accuracy card/log now: per-dot spread, standard error and sample rate; ± (≈95 %) on the average; validation dots keep recording until 15 samples (1–3 s); grade "unreliable" when < 4 dots have 8+ samples or a ± over 2° spans two grade bands (the real run read "fair" from 4–5 samples/dot at ± 4.9°); recompute tool re-derives ±, reliable dots and Hz (older logs still checked). Tracking log + HUD: camera fps, loop rate, FaceMesh ms, predict ms, gesture/audio/long-task ms per s, longest gap — to find the 5 Hz cause on the next run | 🔄 Built, awaiting Edge run |
| 6 | **Tracking-quality HUD, part 2** — uncertainty bubble around the gaze cursor, accuracy-drift estimate from button fires, quick 3-dot recalibration | ✅ `16df0c2` |
| 6b | **Simplification after the first Edge runs** — hostile-page tests for the private gaze-frame channel (`ba842b8`); hand gestures and their 31 MB model removed (`ec3d3be`); Share button removed (`c8c4ac7`); honest pointer-noise warning instead of "keep your head still" (`388c67a`); larger header controls (`fe47fbc`); big **Quick Talk** dwell button replaces Audio (`a1df81a`) — read-aloud stays on voice | ✅ |
| 6c | **Voice tracking on/off + share to caregiver** (branch `feature/voice-tracking-share`) — voice *"eye / head tracking on"*, *"turn on camera"*, *"stop tracking"* (same path as the Gaze toggle); *"copy link"* copies only; *"share"* / `Alt + S` share window then copy; *"send to caregiver"* opens WhatsApp Web with title + link typed (user presses Send); settings page for the caregiver's name and number (*"caregiver settings"*) | 🔄 Built, awaiting Edge test |
| 6d | **G: gaze smoothing setting** (branch `feature/smoothing-setting`) — voice *"smoothing off / low / medium / high"* sets WebGazer's ridge λ to α × mean diagonal of XᵀX (α = 0 / 0.001 / 0.01 / 0.1; a fixed λ like 10⁻³ would be ~10⁹× too small to matter); level shown on the accuracy card and logged (accuracy CSV `smoothing`, tracking log `smoothing`, `ridge_lambda`). Synthetic check: low/medium halve jitter, high adds a steady offset. **Edge, 9 Dec:** jitter off 686–985 px → low 487–683 → medium 381 → high 301; error unchanged within ± (197–239 px); medium/high pull points toward the centre; off/low runs "unreliable" (scatter), medium/high graded. **Speed:** tracker 5 Hz, camera 17–30 fps; each ~200 ms loop = FaceMesh 110–125 ms + ridge solve 40–48 ms. WebGazer re-solved the ridge system twice per frame; now solved once per data change (`ridgeWeights`, WebGazer's arithmetic, test-verified bit-identical). **Next:** re-run after GPU/power checks, then pick the default (medium likely) | 🔄 Built, Edge runs in progress |
| 6e | **Adjustable dwell time** — slider on the Tara settings page (0.5–2.0 s, default 0.75 s) and voice "dwell slower" / "dwell faster" (±0.25 s); open tabs update live; tests in `dwell.test.js` and `voice-parser.test.js` | ✅ |
| 6f | **One keyboard-shortcut table** — `shortcuts.js` + a single listener replace 8; physical-key matching (works on Bengali/any layout), AltGr/Shift/Meta and key-repeat ignored; test keeps the README table in sync with the code | ✅ |
| 6g | **Head sensitivity setting** — five levels (about ±22° to ±6° of head turn across the screen; Normal = the original tuning) on the settings page and by voice ("head more/less sensitive", "head sensitivity high"); open tabs update live; voice change re-centres; tests in `calibration.test.js` and `voice-parser.test.js` | ✅ |
| 6h | **Results card closes hands-free** — the card after calibration / accuracy check / touch-up only said "Space or Esc: close". Now: dwellable Close button (and Not now for the touch-up → calibration offer), voice "close" / "not now", a countdown bar for the 8 s auto-close; the "not now" window is 8 s instead of 4 s | ✅ |
| 6i | **Microphone allowed once, not per website** — speech recognition moved from the web page into Tara's extension frame (frame.js), whose mic permission belongs to Tara: tested in a fresh Edge profile, one Allow in the frame on example.com made the frame allowed on Wikipedia and a never-visited site. Falls back to in-page listening where a site's Permissions-Policy blocks the mic in frames or the frame doesn't load (not when the user refused Tara); tests in `voice-engine.test.js` | ✅ |
| 6j | **Links by gaze** — 4th big sidebar button "Links": pick a screen area (A–D, shaded on the page), then one of up to 5 numbered link tiles matching badges on the page; main-content links first, duplicates removed, More / Areas / Next screen / Close; highlight before firing; voice "links menu"; page text set as text only; tests in `link-picker.test.js` | ✅ |
| 6k | **Tara start page** — replaces the new-tab page (also the startup page), so gaze-only users have Tara from the first window: same scripts as websites (sidebar, gaze, voice); big dwell tiles for Search (dictation → Google), six favourite sites (carer-editable on the settings page, http(s) only, browser favicons or a letter), Quick Talk and Calibrate; clock, greeting, status chips, rotating voice tip, first-time hint, reduced-motion support; tests in `start-page.test.js` (incl. script list in step with the manifest). Needs one *Keep changes* click by a carer | ✅ |
| 6l | **Hands-free gaps closed** — 5th sidebar button **More** (Back, Next tab, Close tab, Pause → one Resume tile, Voice on/off, Eye/Head mode, Exit full screen); Up / Down and voice scrolling move the panel last looked at (web-app chat lists, inboxes), else the page, else the biggest panel; full screen keeps the sidebar inside the full-screen element (bare video / iframe: leave full screen while gaze is on); tests in `more-menu.test.js`, `scroll.test.js` | ✅ |
| 6m | **Steady gaze pointer** — eye gaze now goes through an adaptive fixation filter (`gaze-filter.js`): average while the eyes rest, jump after 3 agreeing points, follow short hops, ignore single wild points; radius 2.8 σ of measured noise (90–240 px). Simulated shake at σ 50 px: 67 → 3.5 px, settle 1.7 → 0.07 s; Edge synthetic test 63 → 4 px. Head mode keeps Accela. HUD shows shake before → after; log adds `steady_px`, `fix_radius_px`, `noise_sigma_px`. Not yet measured with a real webcam | ✅ |
| 6n | **Gaze pointer glides** — the eye-gaze pointer no longer teleports to each new fixation: `Glide` (gaze-filter.js) eases it there on the screen refresh (τ 45 ms, ~90% in 0.1 s, lands in ~0.25 s); drawn pointer and dwell point both follow it; clock restarts after a rest so the first frame can't jump; Edge: a 680 px jump now takes ~12 frames, largest step 139 px | ✅ |
| 6o | **Slower, from tester feedback** — start page tiles: 1.5 s grace after the page appears, 2× dwell time (max 3 s), ring starts only after 0.35 s rest (`zone.dwellScale` / `startDelayMs` in the dwell engine); default dwell 0.75 → 1 s (one-time move for people who never chose one; `dwellChosen` kept); **More → Caregiver** tile = voice "send to caregiver" | ✅ |
| 6p | **Tracking panel out of the way** — eye mode grades "pointer is noisy" on the filtered pointer (`steadyPx`, warn > 15 px) instead of the raw webcam signal (always > 70 px, which kept the card open after every calibration); automatic note is one line, full card only when pinned (Alt+H / "show tracking" / Details); "hide tracking" keeps it closed, saved as `hudHidden` | ✅ |
| 6q | **Scroll steps that can't trap a target** — Up/Down move 80% of the box; reversing halves the step (min 10%, reset after 5 s or on another panel). Found in the study dry run: with fixed 742 px steps, a 120 px target under the 132 px task bar swapped between just-hidden positions forever (scroll trial 3 always timed out) | ✅ |
| 6r | **Whole-project review fixes (17 Dec)** — start tiles count only inside the tile for gaze and beat the sidebar band; sidebar edges measured live (Down reachable after resize/F11); camera switched off after a 30 s start timeout and when the tab is hidden during start; precision_px / steady_px use one statistic (1.2 × median, jumps ≥ 250 px out); dictation send only from the text box's own form/container (never X's Repost); Resume only on its button, slower; links / quick talk wait while paused; "close" on the calibrate-now card = not now; link picker rescans only on page scroll and drops a filling ring; hide tracking works with tracking off; HUD timers reset; stale calibration reply ignored after a fast mode switch; voice "new tab" opens the start page; README Accela numbers corrected | ✅ |
| 6s | **Pointer couldn't go below the middle (18 Dec)** — calibration's fixed "eyes open" line (EAR 0.125) refused every frame on the bottom dots when looking down made the eyes look closed (camera above the screen, glasses), so the model never learned the lower half. Blink line now set from the person's own open eyes (centre dot), relaxed after 3 s; dots with < 6 samples retried once, then the card names the missed area and the calibration isn't saved; log gains `calib_dot_n`, `calib_low_dots`, `open_eye_ratio` | ✅ |
| 7a | **Measurement kit** — `study/tasks.html` (timed scroll, reading, links by dwell / voice / mouse, dictation; one CSV row per trial), `study/questionnaires.html` (background, SUS, raw NASA-TLX, final ranking; long-format CSV), `tools/study-analysis.js` (per-participant folders → `participants.csv` + `report.md`: mean (SD), median, exact Wilcoxon signed-rank with r), `study/PROTOCOL.md` (setup, consent, counterbalanced order, steps); `study-data/` git-ignored; tests in `study-stats`, `study-tasks`, `study-analysis` | ✅ |
| 7b | **Kit review fixes (17 Dec)** — analysis: own participant only, latest task session / form save per condition (+ "Data notes"), dictation time from completed trials, Wilcoxon n shown; WER spells digits 0–99; tasks: `session` column, trial-1 scroll steps from the start, backup download per participant, F5 hint; PROTOCOL: reload the tasks tab and do calibration / checks / save log there, "hide tracking" during trials, fixed-order limitation, re-run instructions | ✅ |
| 7 | Measurement phase — run the study (pilot P00 first) | ⬜ |
| 8 | Update thesis + viva cheat sheet numbers to match the final code | ⬜ |
| 9 | Docs cleanup (README duplicates and broken links, this file) | ✅ README/manifest/PROGRESS realigned with the code (Dec 2026) |

**HUD design rules (items 4 and 6):**
- Never present a live *accuracy* number. Accuracy needs a known target, so it is only
  measured at validation and estimated from button fires. Live signals are precision and
  positioning.
- Default to "show only when something is wrong" (small green dot otherwise); can be pinned.
- The HUD is never a dwell target. Colour is always paired with a shape or word.
  Honour `prefers-reduced-motion`.
- HUD data travels over the private channel from item 3, never `window.postMessage`.
- Thesis claim to test: with the HUD, gaze error stays lower over a 10-minute session than without it.

---

## Locked decisions

- **Stack:** Vanilla JS, Manifest V3, **no build step** (load unpacked directly).
- **Browsers:** Chrome **+ Edge** both supported (same folder/code — see
  `src/content/platform.js` for the normalized `chrome`/`browser` handle).
- **MVP target sites:** YouTube (Tier 1) + **Mastodon** (Tier 2).
- **Dwell defaults:** 1 s dwell (was 750 ms until Dec 2026; testers found it too fast), 400 ms cooldown (seeded in the service worker). Start page tiles take twice the dwell time.
- **Gaze engine:** WebGazer 1.7.3 (vendored) + MediaPipe FaceMesh (bundled locally),
  runs in an **extension-origin iframe**, NOT in the page/content-script context.

---

## Build-order status (§9)

| Step | Item | Status |
|------|------|--------|
| 1 | Extension skeleton (MV3, service worker, content script) | ✅ Done |
| 2 | Shadow-DOM sidebar + dwell state machine (mouse-driven) | ✅ Done |
| 3 | **WebGazer integration + calibration** | ✅ Done (720p, temporal sampling, snapping) |
| 4 | DOM-independent actions (scroll, copy-link, read-aloud) | ✅ Done |
| 5 | Audio layer (SpeechRecognition voice input + Bengali) | ✅ Voice input done (browser language, RNNoise filter); Bengali-specific commands ⬜ |
| 6 | Tier 1 + Tier 2 APIs (YouTube + Mastodon, OAuth) | ⬜ To do |
| 7 | Site adapters + graceful degradation + earcons + a11y fallback | ⬜ To do |
| 8 | Live Share (WebRTC): view-only → guided → assist | ⬜ To do |
| 9 | Python helper + first Tier 3 scrape adapter | ⬜ To do |
| 10 | Firefox port (Web Speech / getDisplayMedia / MV3 parity) | ⬜ To do |

---

## What works right now

Sidebar (right edge): **Gaze / Voice** toggles, the **Eye Gaze ↔ Head Motion** switcher, and three big
dwell buttons — **Up, Links, Quick Talk, More, Down**. Dwell ring fills on gaze or mouse; green flash on fire.

- **Up / Down** — scroll the panel you last looked at (80% steps, halved on each reversal).
- **Links** — click links by gaze alone (screen area → numbered tiles).
- **Quick Talk** — opens the AAC phrase drawer (Yes, No, Water, Help!, Thanks, Back).
- **More** — Back, Next tab, Close tab, Caregiver, Pause / Resume, Voice on/off, Eye / Head mode, Exit full screen.
- **Start page** — Tara replaces the new tab page (search, six sites, Quick Talk, Calibrate).
- **Voice** — navigation, site search, link hints ("show links" → "click 4"), dictation, tab control,
  read aloud, share / copy link, send to caregiver (WhatsApp), tracking on / off, like, screenshot,
  calibrate, recenter, HUD.
- **Tracking-quality HUD** (`Alt + H`) — pose, distance, light, smoothness, last measured error.

Earlier history of the 8-button prototype (Like/Comment/Share/Audio/Reply/React) is in git.

---

## STEP 3 — what we built this session (the gaze rebuild)

The first gaze attempt loaded WebGazer as a content script; it failed because it
inherited the **host page's** origin + CSP. We rebuilt it to run in an
**extension-origin iframe** instead. Architecture now:

```
content.js ──(new GazeController)──> gaze.js
   gaze.js injects an invisible, click-through, FULL-VIEWPORT iframe:
      chrome-extension://<id>/src/gaze/frame.html
   frame.html loads:  preload.js → vendor/webgazer.js → frame.js
   frame.js runs WebGazer, gets gaze (x,y), postMessage → gaze.js → dwell.update(x,y)
   gaze.js also draws the on-page 9-dot calibration overlay; each click forwards the
      dot's viewport coords to the frame via recordScreenPosition().
```

Full viewport matters: WebGazer clamps predictions to its window's inner size, so a
full-viewport frame keeps gaze coords in viewport space (no rescaling).

### Bugs found & fixed this session (each was a separate layer):

1. **404 on face_mesh.binarypb + host-page CSP blocked injected scripts** →
   FIXED by moving WebGazer into the extension-origin iframe AND bundling the
   MediaPipe FaceMesh assets locally (7 files in `src/vendor/mediapipe/face_mesh/`).
   WebGazer's `faceMeshSolutionPath` is set to the bundled path via `getURL(...)`.
2. **WebGazer false alert "works only over https"** → its legacy guard doesn't
   recognize `chrome-extension:` as a secure context. FIXED by `src/gaze/preload.js`,
   which suppresses ONLY that specific alert (loads before webgazer.js).
3. **"Permission denied" / no camera prompt** → NOT the code. **Edge's global camera
   setting was set to Block** (`edge://settings/content/camera`). User switched it to
   "Ask before accessing" → camera now opens (white light comes on). Windows privacy,
   drivers ("HD Webcam" OK), and desktop-app consent were all already fine.
   (See memory note `edge-camera-blocked-globally`.)

### ✅ RESOLVED (2026-08-15) — was: THE LAST BLOCKER

**Fix applied (NOT the sandbox route):** the only real JS-eval site was MediaPipe's
emscripten `createNamedFunction`, which used `new Function(...)` purely to name a function
for stack traces. Patched both glue files (`face_mesh_solution_simd_wasm_bin.js` +
`face_mesh_solution_wasm_bin.js`) to emscripten's eval-free variant:
`return {[name]:function(){return body.apply(this,arguments)}}[name]`. No `unsafe-eval`
needed, so the manifest CSP is unchanged and the frame stays a normal extension-origin
page — **camera + `chrome.*` keep working** (sandboxing would have broken the camera via
an opaque origin). The other apparent eval sites are safe: `new WebAssembly.Function` is
covered by `wasm-unsafe-eval`, and WebGazer's lone `new Function("return this")` is dead
code on Chrome/Edge 116+ (guarded by a `globalThis` check + wrapped in try/catch).

Verify: reload the card → open frame DevTools (edge://extensions → Drishti → Inspect
views: frame.html) → enable gaze → the `EvalError … createNamedFunction` should be gone
and the 9-dot calibration should appear. If a *different* error shows, capture it.

Original error + the abandoned sandbox plan are kept below for history.

---

### (history) THE LAST BLOCKER (the sandbox plan we did NOT need):

Console error from the **frame's** DevTools (edge://extensions → Drishti → Inspect
views → frame.html):

```
EvalError: Evaluating a string as JavaScript violates the following CSP directive
because 'unsafe-eval' is not an allowed source of script: script-src 'self'
'wasm-unsafe-eval'
   at new Function (<anonymous>)
   at createNamedFunction (face_mesh_solution_simd_wasm_bin.js)
```

Meaning: MediaPipe's WASM glue uses `new Function(...)`, which needs `'unsafe-eval'`.
Our current CSP only grants `'wasm-unsafe-eval'`. **MV3 forbids `'unsafe-eval'` in
`content_security_policy.extension_pages`** (adding it there = the yellow-icon
manifest error). Camera works; model init dies at this eval → brief video flash,
then "camera/gaze unavailable".

**THE FIX (planned, not yet applied): make the gaze frame a SANDBOXED page.**
Sandboxed extension pages get a separate CSP where `'unsafe-eval'` IS allowed.
Steps:
1. In `manifest.json`, add:
   ```json
   "sandbox": {
     "pages": ["src/gaze/frame.html"]
   },
   "content_security_policy": {
     "extension_pages": "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'",
     "sandbox": "sandbox allow-scripts; script-src 'self' 'unsafe-eval' 'wasm-unsafe-eval'; object-src 'self'"
   }
   ```
   (Keep `frame.html` in `web_accessible_resources` too — it must be loadable as an
   iframe src.)
2. **Sandbox caveat:** a sandboxed page has a `null`/opaque origin and CANNOT call
   privileged `chrome.*` APIs. The frame currently uses `chrome.runtime.getURL(...)`
   in TWO places (frame.js lines ~24 and ~71) to build the extension origin and the
   `faceMeshSolutionPath`. In a sandbox these will fail. Fix options:
   - Have `gaze.js` pass the extension base URL + solution path INTO the frame via
     the initial `postMessage` (`start` command already carries `opts` — add
     `extBase` / `solutionPath` there), and delete the `getURL` calls in frame.js.
     This is the clean approach.
   - Verify camera still works in a sandboxed frame (needs `allow-scripts`; the
     iframe already has `allow="camera; microphone"`). getUserMedia from a null-origin
     sandboxed frame CAN be blocked — if so, fall back to: keep frame non-sandboxed
     but load MediaPipe's **non-SIMD** or a build that avoids `new Function`, OR host
     the eval-needing part differently. TEST sandbox+camera FIRST before deep work.
3. Reload, open frame DevTools, confirm the EvalError is gone and calibration shows.

**Alternate fix if sandbox blocks the camera:** the real issue is only the SIMD WASM
glue using `new Function`. Try forcing WebGazer/MediaPipe to the **non-SIMD** asset
(`face_mesh_solution_wasm_bin.*`, also bundled) — if that build avoids `new Function`,
no `unsafe-eval` is needed and we keep the current CSP. Worth a quick test.

### Observed behavior at the blocker (for context tomorrow):
- Camera white light comes on and STAYS on (getUserMedia succeeds).
- A video frame flashes for ~1–2 s then vanishes (pipeline aborts at the eval).
- Toast: "Camera/gaze unavailable — mouse still works". No 9-dot overlay.
- Do NOT switch cameras (HD Webcam ↔ DroidCam) mid-session — WebGazer binds the
  device at begin(); switching confuses it. Pick one, then reload the page.

---

## Files (old snapshot, history — see the README for the current file tree)

```
manifest.json                          MV3. content_scripts: platform→dwell→sidebar→gaze→content.
                                        web_accessible_resources: src/gaze/frame.html.
                                        CSP extension_pages: script-src 'self' 'wasm-unsafe-eval'.
                                        (TOMORROW: add "sandbox" + sandbox CSP — see above.)
README.md                              load/verify instructions
Drishti_2.0_Plan.md                    the full plan
PROGRESS.md                            this file
src/background/service-worker.js       message router + settings store
src/content/platform.js                browser detection + normalized ext handle
src/content/dwell.js                   input-agnostic dwell state machine
src/content/content.js                 injection, host mount, fire handler, mouse→dwell,
                                        constructs GazeController({onGaze, toast})
src/content/sidebar.js                 Shadow-DOM sidebar: 8 buttons, ring, toast, gaze toggle
src/content/gaze.js                    GazeController: injects frame iframe, relays gaze→dwell,
                                        draws 9-dot calibration, precise camera-error toasts
src/gaze/frame.html                    extension-origin gaze page (preload→webgazer→frame)
src/gaze/preload.js                    suppresses WebGazer's false "https only" alert
src/gaze/frame.js                      runs WebGazer, camera preflight, gaze→postMessage
src/vendor/webgazer.js                 vendored WebGazer 1.7.3 (~1.9 MB)
src/vendor/mediapipe/face_mesh/        bundled FaceMesh assets (7 files, ~17 MB):
    face_mesh.binarypb
    face_mesh_solution_packed_assets.data
    face_mesh_solution_packed_assets_loader.js
    face_mesh_solution_simd_wasm_bin.js / .wasm      (SIMD — uses new Function → needs unsafe-eval)
    face_mesh_solution_wasm_bin.js / .wasm           (non-SIMD — try this to avoid unsafe-eval)
```

---

## Public API contract (so downstream stays unchanged)

`content.js` does: `new GazeController({ onGaze: (x,y)=>dwell.update(x,y), toast })`
and `await gaze.toggle()`. As long as GazeController keeps `enable/disable/toggle`,
nothing else in the app needs to change when we finish Step 3.

---

## (history) STEP 5 PLAN — superseded (the Audio / Comment / Reply buttons it mentions were removed)

Voice input for Comment/Reply + read-aloud already exists (Audio button).
- SpeechRecognition (Web Speech API) for dictation; wire to Comment/Reply zones.
- Bengali support (`bn-IN`/`bn-BD`) per plan; language toggle in settings.
- Earcons/audio feedback for dwell fire (accessibility).

---

## Environment notes

- **ffmpeg installed** (winget, Gyan.FFmpeg). Drop an `.mp4` here to have frames read.
- Screenshots: save PNG/JPG in this folder, tell me the filename.
- After ANY code change: reload the Drishti card at `edge://extensions`
  (Developer mode on). If the card shows a yellow icon + "Errors", the manifest has
  a problem — click Errors to see it.
- To read the GAZE errors: edge://extensions → Drishti → **Inspect views: frame.html**
  → Console. (The page console won't show frame errors — different context.)
- "api error" popups during our chats = transient Claude Code harness hiccups, NOT
  project problems. Files are unaffected; just continue.

---

## Open questions still pending (§10 of the plan)

- Dwell default: raised to 1 s (Dec 2026, tester feedback); confirm with the study's data.
- Which Tier 3 (no-API) site matters most → first scrape adapter (Step 9).
- Live Share signaling server host (self-host vs managed) → Step 8.
- Privacy stance on cloud speech + telemetry.
- DroidCam vs built-in HD Webcam: HD Webcam works; try DroidCam only if the gaze
  signal is too shaky after Step 3 is finished. Switch camera then RELOAD the page.
