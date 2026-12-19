# Tara

*Formerly **Project Drishti** (working name). Tara (তারা) means both the pupil of the eye and a star.*

**Gaze + Voice Multimodal Browser Companion** — an accessible, hands-free browser extension designed for motor-impaired users (ALS, quadriplegia, cerebral palsy, or temporary motor injury). See [`Drishti_2.0_Plan.md`](./Drishti_2.0_Plan.md) for the original specification.

Vanilla JavaScript, Manifest V3, zero external runtime CDNs, zero build step. Face and eye tracking (WebGazer + MediaPipe FaceMesh) and the RNNoise voice filter run locally from bundled files. **Voice recognition is not offline:** it uses the browser's Web Speech API, which sends audio to the browser vendor's speech service (Google in Chrome, Microsoft in Edge).

---

## Architecture & System Flow

The diagram below maps the runtime multimodal flow and currently implemented components:

```mermaid
flowchart TD
    subgraph Inputs ["Input Layer"]
        Mouse["🖱️ Mouse Fallback<br/>(Pointer move)"]
        Gaze["👁️ Gaze Tracking<br/>WebGazer + FaceMesh iframe<br/>(150-sample window · fixation filter; Accela for head mode)"]
        Voice["🎙️ Voice Commands<br/>Web Speech API<br/>(Phonetic Parser · Multi-tab Sync)"]
        AudioFilter["🧠 Neural Noise Filter<br/>RNNoise WASM + Decibel Gate<br/>(Local 48kHz VAD · Hum & Chatter Block)"]
    end

    subgraph Interactive ["Interactive Engines"]
        Dwell["Dwell State Machine<br/>IDLE → HOVER → fire → COOLDOWN<br/>(35% screen acquisition · 1D Voronoi)"]
        Sidebar["Shadow-DOM Sidebar<br/>Toggles + Utility Buttons<br/>Up · Links · Quick Talk · More · Down"]
        Hints["Numbered Link Hints<br/>Vimium-style high-contrast badges<br/>([1], [2], [3]... overlay)"]
        AAC["AAC Quick Talk Dock<br/>6 dwellable emergency/social tiles<br/>(Yes · No · Water · Help · Thanks)"]
        Dictation["Dictation Engine & Guardrail<br/>Auto-detects inputs & contenteditable<br/>(1.5s SVG Dwell Confirm & Send)"]
    end

    subgraph Actions ["Action Handlers & Outputs"]
        ScrollUp["Scroll Up (▲)"]
        ScrollDown["Scroll Down (▼)"]
        Read["Read Aloud TTS (🔊)"]
        Like["Like Current Item (voice)"]
        Screenshot["Screenshot Download (voice)"]
        SiteSearch["Context-Aware Site Search<br/>(YouTube · Wikipedia · Amazon · Reddit · GitHub · X · Google…)"]
        WebNav["Tab Navigation<br/>(Go to URL · Back · Forward)"]
        ClickHint["Simulate Click on Badge #"]
        SpeakAAC["Laptop Speaker Voice Announcement<br/>+ Active Chat Box Injection"]
        SendPost["Safe Confirm & Send to Social Form"]
    end

    Mouse -->|"x, y"| Dwell
    Gaze -->|"x, y"| Dwell
    Gaze -->|"x, y"| Dictation
    Mouse -->|"x, y"| Dictation

    AudioFilter -.->|"VAD Guard (P ≥ 0.65)"| Voice
    Voice -->|"Search [query]"| SiteSearch
    Voice -->|"Go to [site] / Back / Forward"| WebNav
    Voice -->|"Show links / hints"| Hints
    Voice -->|"Click [number]"| ClickHint
    Voice -->|"Dictate text"| Dictation
    Voice -->|"Read aloud / Stop reading"| Read
    Voice -->|"Like"| Like
    Voice -->|"Screenshot"| Screenshot

    Dwell --> Sidebar
    Sidebar --> ScrollUp
    Sidebar --> ScrollDown
    Sidebar -->|"Quick Talk (dwell)"| AAC
    Sidebar -->|"Links (dwell)"| LinkPick["Links by Gaze<br/>Area A–D → numbered link"]
    LinkPick --> ClickHint

    AAC --> SpeakAAC
    Hints --> ClickHint
    Dictation --> SendPost

    classDef done fill:#1f7a3d,stroke:#2ecc71,color:#ffffff;
    class Mouse,Gaze,Voice,AudioFilter,Dwell,Sidebar,Hints,LinkPick,AAC,Dictation,ScrollUp,ScrollDown,Read,Like,Screenshot,SiteSearch,WebNav,ClickHint,SpeakAAC,SendPost done;
```

---

## Features Implemented

### 1. Multimodal Voice Navigation & Context-Aware Search ([`voice.js`](src/content/voice.js))
- **Hands-Free Navigation:** Speak natural commands such as:
  - *"Go to YouTube"*, *"Open Wikipedia"*, *"Go to Reddit"*: known sites open directly; a name Tara doesn't know is searched on Google instead.
  - *"New tab"* opens Tara's start page (where the sidebar and voice work).
  - *"Go back"*, *"Go forward"*, *"Scroll down"*, *"Scroll up"*, *"Scroll to top"*, *"Scroll to bottom"*.
- **Intelligent Context-Aware Site Search:**
  - On YouTube, Wikipedia, Google, Amazon, Reddit, GitHub, Bing, DuckDuckGo and X, saying *"Search interstellar"* opens that website's own search results page (e.g. YouTube's results for "interstellar").
  - On other sites Tara types the query into the page's own search box if it has one; otherwise it searches Google.
- **Accent & Phonetic Tolerance:**
  - Robust regex pattern matching with phonetic aliasing to reliably recognize speech variations and non-native accents (e.g., handles Edge transcribing *"show links"* as *"show lyncx"*, *"hints"*, *"numbers"*, or spoken digits *"one"* through *"fifty"*).
- **Microphone Allowed Once, Not Per Website:** Speech recognition runs in Tara's own extension frame (the same one as the camera), so Edge asks for the microphone **once, for Tara**, and every website after that works without a prompt. On the rare site whose policy blocks microphones in embedded frames, Tara listens through the page instead (that site asks once) and says so. If the microphone was refused for Tara, a message explains where to allow it (Edge: Settings → Cookies and site permissions → Microphone).
- **Multi-Tab State Persistence & Silence Auto-Recovery:**
  - Synchronizes user activation state via `chrome.storage.local` across all open tabs.
  - Automatically recovers from routine Chromium speech recognition WebSocket disconnections (`network` error) without turning off the toggle or prompting for permissions.

### 2. Two-Stage Audio Noise Suppression & RNNoise Neural VAD ([`frame.js`](src/gaze/frame.js), [`voice.js`](src/content/voice.js))
- **Stage 1: Adaptive Decibel / Energy Gate (RMS):**
  - Instantaneous root-mean-square audio energy analysis in Web Audio API at 48kHz.
  - Automatically suppresses constant background fan hum, air conditioning, and room noise below $-44\text{ dB}$.
  - $350\text{ms}$ hangover hold prevents phrase truncation between syllables and natural vocal pauses.
- **Stage 2: Offline Bundled Mozilla RNNoise Neural Network (WASM):**
  - Zero external network dependencies, zero cloud latency (bundled in `src/vendor/rnnoise/`).
  - Processes 480-sample blocks ($10\text{ms}$ audio frames scaled to 16-bit PCM) through a recurrent neural network to compute Voice Activity Detection ($P_{\text{VAD}} \in [0.0, 1.0]$).
  - Rejects false speech triggers caused by keyboard clicking, desk taps, TV background audio, coughing, or throat clearing ($P_{\text{VAD}} < 0.65$).
- **Dual Visual Voice Feedback:**
  - When Voice is active but silent: the sidebar toggle displays a calm blue dot.
  - When the user actively speaks: the button dot immediately illuminates **vibrant emerald green** (`#2ecc71`) with an energetic pulse, confirming verified human speech in real-time.

### 3. Vimium-Style Numbered Link Hints ([`hints.js`](src/content/hints.js))
- **Hands-Free Deep-Page Navigation:**
  - Triggered by saying *"Show links"*, *"Show hints"*, or pressing `Alt + L`.
  - Scans the visible viewport and overlays high-contrast yellow numbered badges (`[1]`, `[2]`, `[3]`, ...) over all visible links, buttons, and form inputs.
- **Direct Speech or Shortcut Selection:**
  - Speak *"Click 4"* or simply *"4"* to simulate an authentic user click and automatically dismiss all active badges.
  - Auto-hides after 16 seconds, or when you say *"hide links"*.

### 4. AAC Quick-Reply Speech Dock ([`aac.js`](src/content/aac.js), [`sidebar.js`](src/content/sidebar.js))
- **Immediate Communication for Non-Verbal Users:**
  - Dwell on the big sidebar **`Quick Talk`** button, press `Alt + A`, or say *"Quick talk"* to open an Augmentative and Alternative Communication (AAC) speech drawer.
  - Provides 6 ultra-large, high-contrast dwellable phrase buttons:
    - **`Yes` (✓)**
    - **`No` (✕)**
    - **`Water` (💧)**
    - **`Help!` (🚨)**
    - **`Thanks` (🙏)**
    - **`Back` (🔙)**
- **Dual Output Action:**
  1. Immediately announces the phrase aloud at 100% volume through device speakers using browser-native `SpeechSynthesis`.
  2. Automatically inserts the phrase into any active chat input or message composer (e.g., Discord, WhatsApp Web, Slack, Messenger).

### 5. Social Media Voice Dictation & Gaze Guardrail ([`dictation.js`](src/content/dictation.js))
- **Smart Input Detection:**
  - Automatically binds to focused `input[type="text"]`, `textarea`, or modern `[contenteditable]` rich text editors (Twitter/X, Facebook, YouTube comment threads).
  - Compatible with React and Vue virtual DOMs using prototype value descriptor dispatchers.
- **Accidental Send Prevention (Gaze Guardrail):**
  - Displays a floating docked preview bar showing the transcribed message.
  - Features a **1.5-second SVG Circular Dwell Ring** on `[Confirm & Send]`.
  - Fixating gaze or hovering on the button fills the green dwell progress ring before submitting the form or pressing `Enter`, protecting motor-impaired users from premature accidental sends.
  - **Sends from the right box:** the send button is looked for only in the text box's own form or the container around it, never anywhere on the page (a page-wide search could press X's *Repost* on a tweet above the reply box). *Repost*, *Share*, *Like* never count. If no send button is found it presses Enter, and the message says which it did.
  - Clicking a search box while dictating stops dictation, so your next words don't go into the old box.

### 6. Big-Button Sidebar ([`sidebar.js`](src/content/sidebar.js))
- Isolated in a shadow root on the right viewport edge.
- Header row with independent **Gaze** and **Voice** toggles. While the camera starts and calibrates, the Gaze toggle shows an amber **"Gaze on"**; it turns green when tracking is ready, or back to **"Gaze off"** if calibration is cancelled (`Esc`).
- Larger header control: the **Eye Gaze ↔ Head Motion** switcher (38 px) sits under the toggles. Header controls are clicked, or reached by shortcut / voice; they are not gaze-dwell targets (too small for webcam gaze accuracy).
- 5 primary utility targets (each occupying a fifth of the sidebar's button area):
  - **`Up` (▲) / `Down` (▼):** Smooth scroll by 80% of a screen (**reversing halves the step**, e.g. Down then Up moves 40%, then 20%…, never below 10%, back to 80% after a 5 s pause, so something one full step jumps over can always be brought into view), of **the part of the page you last looked at** ([`scroll.js`](src/content/scroll.js)). In WhatsApp Web, Gmail, Facebook chats and most web apps the window itself doesn't scroll, a panel inside it does (the chat list, the messages): Tara scrolls the panel under the last point you looked at before your eyes went to the sidebar, else the page, else the biggest panel on screen that can still move. Voice *"scroll down"* / *"scroll up"* works the same way.
  - **`Links` (🔗):** Click links by gaze alone (see below).
  - **`Quick Talk` (🗣️):** Opens the AAC phrase drawer (see §4); its **Back** tile brings these buttons back.
  - **`More` (☰):** A drawer for things that used to need voice or a hand ([`more-menu.js`](src/content/more-menu.js)): **Back**, **Next tab**, **Close tab**, **Caregiver** (send this page to your caregiver on WhatsApp, same as the voice command), **Pause**, **Voice on/off**, **Eye mode / Head mode**, and **Exit full screen** (shown first, only while something is full screen). **Close** brings the big buttons back.
    - **Pause** is for resting your eyes on the screen (a video, a long read): every tile stops reacting except one big **Resume** tile. Look at it to carry on. Resume is deliberately hard to hit by accident (it sits where your eyes were): only the button itself counts, not the right third of the screen, its ring starts after 0.5 s of rest and takes twice the dwell time. Voice *"links"* / *"quick talk"* wait until you resume.
- **Full screen keeps the sidebar:** a full-screen video or page used to hide Tara completely, and leaving full screen needs Esc. Now the sidebar moves inside the full-screen part (YouTube's player, for example) and moves back afterwards; **More → Exit full screen** leaves it. A bare video or embedded frame can't hold the sidebar, so while gaze is on, Tara leaves that kind of full screen at once rather than strand you in it.
- **Links by gaze** ([`link-picker.js`](src/content/link-picker.js)): links are too small to dwell on directly with a webcam, so the **Links** button opens a drawer in two steps.
  1. **Area:** the screen is split into 4 bands, shaded on the page and labelled **A–D**; the sidebar shows one big tile per band that has links (e.g. *"A Top · 12"*). Dwell the band your link is in. With 5 or fewer links on screen this step is skipped.
  2. **Link:** up to 5 tiles numbered **1–5**, matching big numbered badges on the page; **More** shows the next 5 in that band, **Areas** goes back. Dwelling a tile clicks its link (text fields get focus, for dictation).
  - Links in the main content come first; menus, headers, footers and side panels last. Duplicate addresses are shown once.
  - While a tile fills, its band or link is highlighted on the page, so you see what will open. **Next screen** scrolls down and rescans.
  - A 48-link screen takes at most about 5 dwells. Voice users can still say *"show links"* / *"click 34"*; *"links menu"* opens this drawer.
- **Adjustable dwell time** (default **1 s**, range 0.5–2.0 s; it was 0.75 s, which testers found too fast. People who never chose a dwell time move to 1 s once; a time someone chose is kept): a slider on the Tara settings page ([`options.html`](src/options/options.html)), or by voice *"dwell slower"* / *"dwell faster"* (±0.25 s). Shorter is quicker but misfires more easily; longer suits tremor or a shaky pointer. Every open tab picks up a change at once.
- Sharing the page link is available by voice and keyboard (no sidebar button), via [`share.js`](src/content/share.js):
  - *"Copy link"* copies the page link to the clipboard.
  - *"Share"* or `Alt + S` opens the browser's share window, else copies the link. Browsers open the share window only after a real key press or click, so by voice it usually copies.
  - *"Send to caregiver"* opens WhatsApp Web in a new tab with the page title and link already typed in a chat to the caregiver's saved number; someone still presses **Send**. Without voice: **More → Caregiver** in the sidebar does the same. *"Share on WhatsApp"* lets you pick the contact instead.
  - *"Caregiver settings"* opens the Tara settings page ([`options.html`](src/options/options.html)), where a helper saves the caregiver's name and WhatsApp number (with country code).
- Read-aloud is available by voice (*"read aloud"* / *"stop reading"*); it reads the page title and opening headings/paragraphs (up to ~1,200 characters).
- **Wide Fitts' Law Hitboxes:** 35% horizontal screen acquisition zone (`0.65 * innerWidth` to right edge, never further left, so the left 65% stays a safe reading area in any window size) with zero-gap 1D Voronoi partitioning.

### 7. Calibration & Accuracy Check ([`gaze.js`](src/content/gaze.js), [`calibration.js`](src/content/calibration.js))
- **9 dots, one at a time, centre first:** the centre, then the four edges, then the corners (at 18 % / 82 % of the screen). **No pointer is shown while the dots run**: eyes chase a visible cursor, and a cursor pulled onto the dot would hide the real error.
- **Recorded only while the eyes are steady:** each dot glides to its spot, shrinks to draw the eye to its centre, waits 0.45 s, then records about 12 camera samples, but only from frames where the eyes are open and the head and iris are still. The ring fills as samples are recorded. After 3 s a dot accepts any open-eyed frame (for tremor or nystagmus); Space accepts it at once; with no face for 8 s it moves on.
- **"Eyes open" is judged against your own eyes:** the camera sits above the screen, so when you look at the bottom of it your upper lids drop and your eyes look half closed (more so with glasses). A fixed "eyes open" line used to refuse every frame on the bottom dots for some people; those dots got no samples and **the pointer could never go below the middle of the screen**. Now your open-eye ratio (lid gap ÷ eye width) is measured on the centre dot, a blink means dropping well below that (never a stricter line than before), and after 3 s only nearly closed eyes are refused.
- **Every dot must get its samples:** a dot that ends with fewer than 6 is tried once more. If it is still short, the result card says which area was missed (e.g. *"⚠️ Calibration missed the bottom of the screen"*) with what to do (tilt the screen back a little or sit a bit higher), and the calibration is not saved for other pages. The tracking log (`tara-accuracy-*.csv`) records each dot's sample count (`calib_dot_n`), the short dots (`calib_low_dots`) and the measured `open_eye_ratio`.
- **Honest accuracy check:** 5 more dots at spots the model never trained on (the centre plus four in between, slightly moved each run) measure how far the gaze lands from where you were asked to look, in pixels and degrees. Grades: *good* up to 3°, *fair* up to 5° (typical for webcams), *rough* beyond, and no grade at all with too few samples. One weak area → its nearest calibration dots (at most 3) are redone once and checked again. Say *"check accuracy"* to measure again later.
- **Head Motion needs no calibration:** it starts at once; its accuracy check shows the pointer so you can steer it onto each dot.
- **Quick touch-up** (say *"touch up"* or *"fix drift"*): 3 dots measure drift (for example after you sat lower). If all are off the same way, a shift fixes it, judged on held-out dots; if not, it offers the full calibration.
- **Reused on the next page:** a calibration is saved in this browser and reused for up to 6 hours, as long as the browser window hasn't moved or changed size.
- **Camera:** asks for 1280 × 720 (at least 640 × 480) for more pixels on the iris. If it hasn't started after 30 s (a slow permission prompt), Tara switches it off rather than leave it running unused; if you switch tabs while it starts, it stops and resumes when you come back.
- Every run can be saved with *"save tracking log"* (`tara-accuracy-*.csv`, `tara-samples-*.csv`).
- **Results Card Closes Hands-Free:** After calibration, an accuracy check or a touch-up, the results card has a big **Close** button that fires by dwelling on it (gaze or mouse, same dwell time as the sidebar), by click, by voice (*"close"*, *"OK"*, *"done"*), or with Space / Esc. On the card that offers a full calibration, *"continue"* / *"yes"* start it and *"close"* / *"not now"* skip it. A shrinking bar shows that it also closes by itself after 8 seconds. One card is different: when a touch-up can't fix the drift, the card offering a full calibration has **Not now** and **Continue** buttons instead, and when its 8-second bar runs out the **calibration starts by itself**. *"Not now"* / *"cancel"* / *"close"*, the Not now button or Esc skip it.

### 8. Steady Pointer: Fixation Filter for Eye Gaze ([`gaze-filter.js`](src/content/gaze-filter.js)) and Accela Filter for Head Motion ([`content.js`](src/content/content.js))
- **Why:** webcam gaze points jump 40–130 px from frame to frame even while the eyes are still (WebGazer's own Kalman filter is off). The Accela filter below treated any jump over 65 px as a real eye movement and followed it, so most of that noise reached the pointer.
- **Fixation filter (eye gaze):** eyes rest on a spot, then jump. While the points stay within a radius of the current fixation, the pointer is the **average** of its recent points (up to 20, ≤ 0.9 s), so noise cancels and the pointer holds still. When **3 points in a row** agree on a place outside the radius, it is a real eye movement: a new fixation starts there at once. A single wild point (a blink, a glint) is ignored. A shorter hop inside the radius, like moving to the next sidebar button, is followed once the latest 6 points clearly agree on the new place.
- **Adapts to the camera:** the radius is 2.8 × the noise it measures continuously (σ from the median frame-to-frame step), kept between 90 and 240 px: steady in poor light, quick in good light. After 0.4 s without gaze points it starts afresh.
- **Simulation** (5 min of looking at targets with Gaussian noise plus 3% outliers at 30 fps): at σ = 50 px the pointer's shake (median frame-to-frame step while looking at one spot) fell from **67 px to 3.5 px**, and the time to settle on a new target from 1.7 s to 0.07 s (median). At σ = 110 px: 145 px → 7 px. Real webcam noise may also drift slowly, which a filter can't remove; that is calibration's job.
- **In Edge:** 2 s of synthetic σ = 50 px gaze aimed at the Down button gave a pointer shake of 4 px with the fixation filter vs 63 px with the old one, and 44/50 vs 34/50 points inside the button.
- **Glides, doesn't teleport:** the filter decides *where* the pointer is; a glide ([`gaze-filter.js`](src/content/gaze-filter.js) `Glide`) animates it there on every screen refresh (not the ~30 fps camera), easing in with a 45 ms time constant: about 90% of the way in 0.1 s, landed within 2 px in about a quarter second. The drawn pointer and the dwell point both follow the glide, so what you see is what fills; passing over a button on the way can't fire it (a dwell takes 1 s). The first point, and the first after a pause, appear at once. In Edge, a 680 px jump now plays out over ~12 frames (largest single-frame step 139 px, shrinking each frame) instead of one.
- **Shown and logged:** the tracking panel shows *"shake 78 → 4 px"* (before and after the filter); the tracking log adds `steady_px`, `fix_radius_px` and `noise_sigma_px` at the end of each row.
- **Head Motion mode keeps the Accela filter** (head tracking is far less noisy):
- **Continuous Linear Gain:** instead of stepped damping, the smoothing factor rises in a straight line with the distance the head pointer moved (constants in [`content.js`](src/content/content.js)):
  $$\alpha = 0.38 + (0.92 - 0.38) \cdot \min\left(1, \frac{\text{dist} - 3}{65 - 3}\right)$$
  - **Stationary / Button Dwell ($\le 3\text{px}$):** the deadband freezes sensor noise and micro-tremors, preventing jitter and accidental dwell drops.
  - **Large moves ($\ge 65\text{px}$):** $\alpha = 0.92$, with a $240\text{px}/\text{frame}$ slew cap, so the pointer reaches the target with almost no lag.
- **Strict Mouse Bounds:** Mouse pointer input enforces strict physical element boundaries, completely preventing accidental sidebar dwell fires during ordinary mouse use.
- **Gaze Smoothing Setting (WebGazer ridge λ):** WebGazer maps 120 eye-image pixel values to screen x/y by ridge regression, and its built-in λ = 10⁻⁵ is effectively none. Say *"smoothing off / low / medium / high"*: λ becomes α × the mean diagonal of XᵀX (α = 0, 0.001, 0.01, 0.1), so the strength is the same whatever the calibration data's scale (a fixed λ such as 10⁻³ would do nothing against a diagonal of ~3·10⁶). Higher = steadier pointer, but too high pulls predictions off target. Default **off** until measured; takes effect at once on the same calibration; each accuracy result, the result card and both logs record the level ([`calibration.js`](src/content/calibration.js) `ridgeLambda`, [`frame.js`](src/gaze/frame.js)).
- **Gaze Model Solved Once, Not Every Frame:** WebGazer re-solves its ridge regression (a 120 × 120 system, twice: x and y) on every camera frame, although the calibration samples change only when one is added; on the test laptop that was 40–48 ms of each ~200 ms tracker loop. Tara solves it once per change of the samples or smoothing level and reuses the weights ([`calibration.js`](src/content/calibration.js) `ridgeWeights`: WebGazer's own arithmetic in the same order, so predictions are bit-identical, checked by a unit test against the vendored solver).

### 9. Head Motion Tracking Mode ([`frame.js`](src/gaze/frame.js), [`sidebar.js`](src/content/sidebar.js))
- **3D Head Pose Kinematics (Pitch & Yaw):** Derives scale-invariant head rotation from MediaPipe FaceMesh rigid facial landmarks (nose tip `#1`, nose bridge `#168`, chin `#152`, and outer eye corners `#33`/`#263`):
  $$\text{Yaw} = \frac{x_1 - x_{\text{mid}}}{W_{\text{face}}}, \quad \text{Pitch} = \frac{y_1 - y_{168}}{H_{\text{face}}}$$
- **Instant Start Without 9-Point Calibration:** Users with head mobility (e.g. quadriplegia, cerebral palsy) can bypass the 9-dot eye calibration routine entirely. Tracking starts instantly from the current neutral head angle.
- **Head Sensitivity Setting:** How far the head must turn to cross the screen, in five levels: *Very low* (about ±22°), *Low* (±16°), *Normal* (±12°, the default), *High* (±9°) and *Very high* (±6°). Higher is less tiring for limited neck movement but magnifies small shakes; lower is steadier for tremor. Set it on the Tara settings page ([`options.html`](src/options/options.html)) or by voice: *"head more sensitive"* / *"head less sensitive"* (one step), or *"head sensitivity high"* (a level). Open tabs pick it up at once; a change by voice also takes the current head pose as straight ahead, so the pointer doesn't jump. The levels live in [`calibration.js`](src/content/calibration.js) (`HEAD_SENSITIVITY`).
- **One-Click Mode Switcher:** Toggle between **`👁️ Eye Gaze`** and **`👤 Head Motion`** via the sidebar mode pill, keyboard shortcut (`Alt + M`), or voice (*"Switch to head mode"*, *"Switch to gaze mode"*).
- **Voice On / Off:** *"Eye tracking on"* / *"Head tracking on"* start the camera in that mode (switching mode if needed), *"Turn on camera"* starts it in the current mode, and *"Stop tracking"* / *"Camera off"* stops it. Same path as the Gaze toggle (amber "starting" state, saved choice).

### 10. Instant Posture Re-Centering (Opentrack Zero) ([`voice.js`](src/content/voice.js), [`gaze.js`](src/content/gaze.js))
- **1-Second Drift Reset:** When adjusting chair position, slumping, or turning, saying **"Center"** or **"Recenter"** (or pressing `Alt + C`) instantly re-zeros the baseline origin:
  $$\Delta x = \frac{\text{innerWidth}}{2} - x_{\text{current}}, \quad \Delta y = \frac{\text{innerHeight}}{2} - y_{\text{current}}$$
- In Head Motion Mode, automatically re-anchors neutral head yaw and pitch without requiring a recalibration.

### 11. Tracking-Quality HUD ([`hud.js`](src/content/hud.js), [`quality.js`](src/content/quality.js))
- **Small by default:** a coloured dot in the bottom-left corner (● Good / ▲ Fair / ■ Poor). When a problem lasts 1.5 s, a **one-line note** slides in with what's wrong and what to do (*"Too dark — add light in front of you"*), and it leaves after 3 s of good tracking.
- **Full card** only when you ask: **Alt + H**, voice *"show tracking"*, or the note's **Details** button. It shows head pose, distance (iris-based), sampling rate, light and **Smoothness**, plus the last *measured* error (never a live accuracy claim).
- **Off:** voice *"hide tracking"* keeps even the note closed (only the dot stays), in every tab, until *"show tracking"*. Alt + H only opens and closes the full card.
- **Smoothness / pointer noise:** the typical frame-to-frame step of the pointer, computed as 1.2 × the median step (steps of 250 px or more are eye movements and left out; this was 120 px, which hid part of a noisy webcam's jitter). The raw figure (`precision_px`) and the filtered one (`steady_px`) use exactly this same statistic, so *"shake 78 → 4 px"* compares like with like. In eye mode, nothing is graded until the filtered figure exists (about 10 filtered steps; not while the mouse is in use). In **head mode** the warning *"Pointer is noisy"* appears above 70 px. In **eye mode** it's graded on the pointer you actually see, **after** the steady-pointer filter (warning above 15 px, poor above 35 px; normally ≈ 4 px): the raw webcam eye signal is nearly always above 70 px, so grading the raw figure used to keep the card open all the time after calibration. This noise comes from the webcam tracker (a few iris pixels per screen pixel), not from head movement, so the advice is about **light** (face dimly lit) or **distance** (further than ~65 cm), never "keep your head still".
- The tracking log's `precision_px` column uses the same median-based figure (earlier logs used an RMS step, which reads slightly higher when the eyes move).

### 12. User-Study Measurement Kit ([`study/`](study/), [`tools/study-analysis.js`](tools/study-analysis.js))
- **Task page** ([`study/tasks.html`](study/tasks.html)): timed scrolling to a marked section, 30 s of reading (unwanted scrolls counted), opening named links with the Links button (dwell), by voice and with the mouse, and dictating two sentences (word error rate). One CSV row per trial; the experimenter steps through with Ctrl+Enter.
- **Questionnaires** ([`study/questionnaires.html`](study/questionnaires.html)): background, SUS and raw NASA-TLX after each condition, and a final ranking.
- **Analysis**: `node tools/study-analysis.js study-data` reads one folder per participant (task, form, tracking and accuracy CSVs) and writes `participants.csv` and `report.md` with mean (SD), median per condition and exact Wilcoxon signed-rank tests (gaze vs head, dwell vs voice).
- **Protocol**: [`study/PROTOCOL.md`](study/PROTOCOL.md) — setup checklist, consent, counterbalanced order, step-by-step session. Participant data goes in `study-data/`, which git ignores.
- **Data rules** (so the numbers can be trusted): the analysis keeps only the folder's own participant (a "saved results" backup can hold everyone's), only the **latest** run of each condition and the latest save of each questionnaire (dropped ones are listed under *Data notes* in `report.md`), and times only from completed trials. Dictation scoring treats "9" and "nine" as the same word. Every condition starts with a reload of the task tab, and calibration, accuracy checks and *"save log"* happen in that tab (Tara keeps those logs per tab).

### 13. Tara Start Page ([`start.html`](src/start/start.html), [`start.js`](src/start/start.js))
The browser's own new-tab page can't run extensions, so a gaze-only user who opened the browser or a new tab had no sidebar. Tara replaces the new-tab page with its own (the browser opens it at startup too, unless set to reopen old tabs).
- **The whole of Tara runs there:** the page loads the same scripts the extension adds to websites, so the sidebar, gaze, voice, dwell time and head sensitivity work as on any site. A test keeps its script list in step with `manifest.json`.
- **Big tiles, opened by dwell** (gaze, head or mouse) or a click. For gaze only the tile itself counts (plus a small margin), and it wins over the sidebar's wide catch band, so looking at the clock or the tip line never fills a tile: **Search the web**, six favourite sites, **Quick Talk** and **Calibrate**. A green ring fills around a tile as you look at it; looking away cancels.
- **Slower than the sidebar, on purpose:** the tiles sit right in the path the eyes take to the sidebar, and a new tab opens with the eyes in the middle of the screen. Testers found tiles opening before they could look away, so (`TILE_DWELL` in [`start.js`](src/start/start.js)):
  - for **1.5 s** after the page appears (opened, or switched back to) the tiles don't react at all;
  - a tile takes **twice your dwell time** (2 s at the default, at most 3 s); sidebar buttons keep the normal time;
  - its ring only starts filling once the pointer has **rested** on it for 0.35 s, so sweeping across tiles on the way to the sidebar doesn't count.
  - **Search:** look at it, then say what to find and *"send"*. Saying *"search for cricket scores"* works from anywhere on the page. Results come from Google.
  - **Sites:** YouTube, Google, Wikipedia, WhatsApp, Facebook and BBC News by default. A carer can change them under **Start page tiles** on the Tara settings page ([`options.html`](src/options/options.html)): up to six, web addresses only (never `javascript:` or `file:`). Icons are the browser's own saved icon for the site (the `favicon` permission), or a big letter for a site not yet visited.
- **Calm and readable:** a large clock and greeting, Gaze / Voice status chips, a rotating voice tip, dark high-contrast colours; animation stops for people whose system asks for reduced motion.
- **First-time hint:** *"Look at a tile for a moment to open it"*, with a small tile that fills to show how. It goes away once a tile has been opened.

## Keyboard Shortcuts

| Shortcut | Description |
| :--- | :--- |
| `Alt + C` | Instant 1-second pointer / head posture re-center (Opentrack zero) |
| `Alt + M` | Toggle Tracking Mode between `👁️ Eye Gaze` and `👤 Head Motion` |
| `Alt + V` | Toggle Voice Engine (speech commands & navigation) |
| `Alt + L` | Toggle Vimium-style Numbered Link Hints overlay |
| `Alt + A` | Toggle AAC Quick Talk Speech Drawer |
| `Alt + D` | Toggle Voice Dictation on currently focused text field |
| `Alt + H` | Open / close the full tracking-quality card |
| `Alt + S` | Share the page link (share window, else copy to clipboard) |

Shortcuts use the physical key, so they work on any keyboard layout (including Bengali). They need Alt alone: Ctrl+Alt (AltGr, used to type letters on many European layouts), Shift and the Windows key don't trigger them, and holding a shortcut down doesn't repeat it. The list lives in [`shortcuts.js`](src/content/shortcuts.js); a test fails if this table and the code ever disagree.

---

## Load & Test the Extension

Tara runs on Chromium-based browsers: Chrome, Edge, and Brave.

### Installation
1. Open your browser's extensions page:
   - Chrome / Brave: `chrome://extensions` or `brave://extensions`
   - Edge: `edge://extensions`
2. Enable **Developer mode** (top-right or left sidebar).
3. Click **Load unpacked** and select this directory (the root folder containing `manifest.json`).
4. **Tara — Gaze + Voice Browser Companion** will appear in your extensions list.
5. **Open a new tab once (needs a hand, one time only).** Tara replaces the new-tab page, and the browser asks whether to keep that: in Edge choose **Keep changes**; in Chrome, keep it when the *"Change back to Google?"* bar appears. After that, the browser and every new tab open on Tara's start page.

### Usage
1. Open a new tab for Tara's start page and dwell on a tile, or open any standard website (e.g. [YouTube](https://www.youtube.com), [Wikipedia](https://www.wikipedia.org), or [Reddit](https://www.reddit.com)).
2. **Gaze Control:** Click **"Gaze off"** to start the camera and calibrate (with voice on, say *"calibrate"* to redo it later), then glance at the right 35% of the screen to dwell-activate `Up`, `Links`, `Quick Talk`, `More`, or `Down`. Use **Links** to click a link by gaze: pick the area (A–D), then the number. Use **More** to go Back, switch or close tabs, pause, switch voice or Eye/Head mode, or leave full screen.
3. **Voice Control:** Click **"Voice off"** (or press `Alt + V`). The first time, Edge asks for the microphone: click **Allow** once and voice works on every site. Speak commands like the ones below; you can optionally start with *"Hey Tara"* (the old *"Hey Drishti"* still works):
   - *"Show links"* → then *"Click 4"* to follow a link.
   - *"Search astronomy"* → searches inside YouTube or Google.
   - *"Go to Wikipedia"* → opens Wikipedia.
   - *"Head tracking on"* / *"Stop tracking"* → starts / stops the camera.
   - *"Copy link"* or *"Send to caregiver"* → copies the link, or opens WhatsApp with it.
4. **AAC Quick Talk:** Dwell on the big **"Quick Talk"** button (gaze or mouse pointer), press `Alt + A`, or say *"Quick talk"* to open the phrase drawer and dwell on any phrase to speak it aloud.

### Glasses and lighting
Eye Gaze reads your pupils from the webcam image, so light reflected in glasses (a white page shows up as a bright patch on the lens) makes the pointer shakier, and it changes from page to page: a calibration made on a dark page can drift on a white one. Tara warns when one eye can't be seen (*"check glasses glare or hair"*), but it can't remove a reflection. What helps:

1. **Use Head Motion** (`Alt + M`, or **More → Head mode**): it follows your face, not your pupils, so reflections barely matter. With glasses this is usually the steadier choice.
2. **Tilt the screen back a little**, or let the glasses sit slightly lower: the reflection moves off the pupil in the camera's view. This also helps the camera see your eyes when you look at the bottom of the screen.
3. **Screen dimmer, room brighter:** lower the screen brightness and turn on the room light, placed in front of you or to the side, never behind you or right above the screen.
4. **Calibrate on the kind of page you'll use** (say *"calibrate"* there), and say *"touch up"* if the pointer drifts after switching between dark and white pages.
5. Anti-reflective lenses remove most of it.
6. If the calibration card says it **missed part of the screen** (often the bottom), tilt the screen back a little or sit a bit higher and calibrate again.

---

## Project Structure

```
manifest.json                     MV3 extension manifest & permissions
package.json                      Dev scripts only (`npm test`); the extension has no build step
src/
├── background/
│   └── service-worker.js         Message router, storage, tab navigation & screenshot capture
├── content/
│   ├── platform.js               Cross-browser `chrome`/`browser` handle & shared settings
│   ├── dwell.js                  Dwell state machine (IDLE → HOVER → CONFIRM → FIRE)
│   ├── aac.js                    AAC Quick-Reply Speech dock & laptop audio announcements
│   ├── sidebar.js                Shadow-DOM sidebar UI, wide hitboxes, Gaze/Voice toggles
│   ├── calibration.js            Calibration & validation maths (shared with the gaze frame)
│   ├── drift.js                  Accuracy-drift estimate from button fires & clicks
│   ├── gaze.js                   Content-side gaze controller, calibration & validation UI
│   ├── gaze-filter.js            Steady pointer: fixation filter for eye gaze (unit-tested)
│   ├── voice-parser.js           Phonetic voice-command parser (pure, unit-tested)
│   ├── voice.js                  Web Speech engine & silence auto-recovery
│   ├── hints.js                  Vimium-style numbered link hint badges & speech click dispatcher
│   ├── dictation.js              Social voice dictation engine & 1.5s SVG dwell guardrail
│   ├── quality.js                Tracking-quality assessment & CSV log format (pure, unit-tested)
│   ├── hud.js                    Tracking-quality HUD card
│   ├── shortcuts.js              The one list of Alt shortcuts & their key matching (unit-tested)
│   ├── link-picker.js            Links by gaze: screen areas → numbered link tiles (unit-tested helpers)
│   ├── scroll.js                 Up / Down scroll the panel you last looked at (choice logic unit-tested)
│   ├── more-menu.js              The More drawer: Back, tabs, Pause / Resume, Voice, Eye/Head, Exit full screen
│   ├── like-match.js             Recognises "like" buttons (never Dislike/Unlike) for voice "like"
│   ├── share.js                  Share / copy link, WhatsApp "send to caregiver" link builder (pure parts unit-tested)
│   └── content.js                Content script orchestrator, voice router, pointer filter
├── start/
│   ├── start.html                Tara start page (new tab): loads Tara's scripts + big site / Search / Quick Talk tiles
│   ├── start.css
│   └── start.js                  Start page tiles, clock, hint; pure helpers unit-tested
├── options/
│   ├── options.html              Tara settings page: dwell time, head sensitivity, start page tiles, caregiver name & WhatsApp number
│   └── options.js
├── gaze/
│   ├── frame.html                Extension-origin iframe hosting the camera & trackers
│   ├── preload.js                Shims loaded before WebGazer
│   └── frame.js                  WebGazer + FaceMesh, head mode, RNNoise audio, quality metrics
└── vendor/
    ├── mediapipe/face_mesh/      Bundled FaceMesh solution assets & WASM
    ├── rnnoise/                  Bundled RNNoise WASM noise suppressor
    └── webgazer.js               Bundled WebGazer library (its sample window, 300 by default, is set to 150 by Tara: DATA_WINDOW in calibration.js)
study/
├── tasks.html / tasks.js         Timed study tasks (scroll, reading, links, dictation) → CSV
├── questionnaires.html / .js     Background, SUS, NASA-TLX, final ranking → CSV
└── PROTOCOL.md                   How to run one study session
tests/                            Node unit & security tests (`npm test`)
tools/
├── recompute-accuracy.js         Re-derives accuracy figures from a saved validation log
├── study-stats.js                CSV, SUS, NASA-TLX, word error rate, Wilcoxon signed-rank (shared by study pages & analysis)
└── study-analysis.js             Study CSVs → participants.csv + report.md
```

---

## License

GPLv3 / LGPLv3 (aligned with WebGazer.js and MediaPipe open-source licenses).
