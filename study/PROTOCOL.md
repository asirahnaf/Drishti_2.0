# Tara user study — session protocol

One session per participant, about 45 minutes. Everything runs on one laptop in
Edge (or Chrome) with Tara loaded. The experimenter sits beside the participant
and keeps this sheet open on a second screen or on paper.

## What gets measured

| Measure | Where it comes from |
|---|---|
| Pointing accuracy and precision (px, degrees) | "check accuracy" → `tara-accuracy-*.csv` |
| Tracker speed (Hz, % of time ≥ 10 Hz) | tracking log → `tara-tracking-*.csv` |
| Scrolling: time to a target, scroll steps, overshoots | `study/tasks.html` → `study-tasks-*.csv` |
| Reading: unwanted scrolls while only reading for 30 s | `study/tasks.html` |
| Opening links: time and wrong clicks, Links button (dwell) vs voice | `study/tasks.html` |
| Dictation: word error rate and time | `study/tasks.html` |
| Usability (SUS) and workload (raw NASA-TLX) per condition | `study/questionnaires.html` → `study-forms-*.csv` |

`node tools/study-analysis.js study-data` turns the files into `participants.csv`
and `report.md` (mean (SD), median, Wilcoxon signed-rank tests).

## Before the participant arrives

- [ ] Laptop **on the charger**, power mode "Best performance"; close other apps and tabs.
- [ ] Room light in front of the participant, not behind; no window behind them.
- [ ] Chair and screen so the face is **50–70 cm** from the camera.
- [ ] `edge://extensions` → Tara → **Allow access to file URLs** on (the task pages are local files).
      Press **Reload** on Tara after changing it.
- [ ] Tara settings at the study defaults (dwell time, head sensitivity Normal, camera and smoothing
      as chosen after the speed test). Write them down; keep them the same for everyone.
- [ ] Open `study/tasks.html` and `study/questionnaires.html` in two tabs.
- [ ] Make the folder `study-data/P01/` (one per participant). `study-data/` is git-ignored:
      **participant files never go into the repository**.
- [ ] Downloads go to the Downloads folder; after the session, move that participant's files
      into their folder.

## Consent and ethics

- Read the information sheet aloud; get the signed consent form before anything else.
- Say clearly: the camera image is processed on the laptop; no video is saved or sent anywhere.
  The study files hold head angles, timings, answers and the dictated sentences, under a
  participant number, not a name.
- Also say: to reuse a calibration, Tara keeps very small grey pictures of the eyes (10×6 pixels)
  inside the browser on this laptop. They are not study data. After the session, say
  "forget calibration" to delete them, and tell the participant it is done.
- The participant can stop at any time without giving a reason. Offer a break after each condition.
- Keep the consent forms (with names) apart from the data (with participant numbers only).
- Use whatever approval your department requires before running real participants.

## Order of conditions

Every participant does: background form → **mouse** (practice and baseline) → **gaze** and **head**
(order counterbalanced) → **dictation** → final form.

| Participant number | First | Second |
|---|---|---|
| odd (P01, P03, …) | gaze | head |
| even (P02, P04, …) | head | gaze |

The pilot run is **P00** (the experimenter themself); leave P00 out of the analysis folder.

Only gaze vs head is counterbalanced: mouse always comes first (it is the practice and baseline)
and dictation always last. The analysis only compares gaze with head, but report the fixed order
as a limitation (learning and tiredness can favour later conditions).

## One rule for every condition: reload the tasks tab, then do everything in it

Tara keeps the tracking log and the accuracy checks **in the tab where they happen**, and loses
them when that tab reloads. The task page also needs a reload before each new condition (its
setup fields stay locked after a session). So at the start of **every** condition:

1. Click the **tasks tab** and press **F5**.
2. Do everything for that condition **in this tab**: calibrate / recenter, "check accuracy",
   the tasks, "check accuracy" again, "save log".

Never calibrate or check accuracy in the questionnaires tab: those results would not be saved
with the condition. (The calibration itself survives the reload; it is reused for up to 6 hours.)

## Session steps

### 1. Background (2 min)
Questionnaires tab → Participant ID → "Background" → fill in → **Save**.

### 2. Mouse condition (5 min)
1. Tara tracking off. Participant uses the laptop's mouse or touchpad.
2. Tasks tab → **F5** → Participant ID, condition **mouse** → Start.
3. The bar at the top says what to do. Ctrl+Enter starts each part.
4. At the end the CSV downloads by itself.
5. Questionnaires tab → "After a condition", condition **mouse** → SUS + TLX → Save.

### 3. Gaze condition (12 min)
0. Tasks tab in front → **F5**. Every step below happens in this tab.
1. Tracking on, mode **Eye Gaze** (Alt+M switches mode). Show the HUD (Alt+H) and check distance and
   light are green, then press Alt+H again to close it (it stays open until closed and would cover
   the bottom-left of the task page; a one-line note appears by itself if tracking goes wrong).
2. Say "calibrate" and do the full calibration.
3. Say "check accuracy" once (the measured check that goes into the report).
4. Experimenter's hand **off the mouse**, and the mouse moved off to the side, so it can't move the pointer.
4a. Say **"hide tracking"**, so the one-line tracking note can't pop up during trials (it depends
   on the room's light, so it would distract some participants and not others).
5. Tasks tab → condition **gaze** → Start. Parts: scrolling (sidebar Up/Down by dwell),
   reading (just read, don't scroll), links with the **Links** button (dwell), links by **voice**
   ("show links", then "click" and the number).
6. Say "check accuracy" again at the end (drift over the condition).
7. Say "save log" — this downloads `tara-tracking-*.csv` and `tara-accuracy-*.csv`.
8. Questionnaires → condition **gaze** → SUS + TLX → Save. Offer a break.

### 4. Head condition (12 min)
As gaze (tasks tab → **F5** first, everything in that tab, "hide tracking" before the tasks), but
mode **Head Motion** (Alt+M), say "recenter" while looking at the middle of the screen
instead of the full calibration, then "check accuracy", tasks with condition **head**, "check accuracy"
again, "save log", questionnaire with condition **head**.

### 5. Dictation (4 min)
1. Voice on. Tasks tab → **F5** → condition **dictation** → Start.
2. Look at the text box and say "dictate", read the sentence shown, then say "done".
3. The trial ends by itself when the text matches; otherwise Ctrl+Enter after "done".

### 6. Final form (3 min)
Questionnaires → "Final" → rankings, preferred link method, comments → Save.

### If something goes wrong
- **A condition broke halfway** (tracking lost, browser crashed): run that condition again from
  the start (tasks tab → F5 → Start). The analysis uses only the **latest** run of each condition,
  and lists the dropped run under "Data notes" in `report.md`. Write it on the notes sheet too.
- **A questionnaire was saved with a mistake:** save it again; the latest save is used.
- **The CSV didn't download:** type the participant ID on the task page and click
  **Download saved results** — it downloads only that participant's trials.

## Experimenter controls on the task page

| Key | What it does |
|---|---|
| Ctrl+Enter | Start the next part / skip a stuck trial / finish a dictation trial |

A skipped trial is saved with `skipped = 1` and left out of the averages; a trial that runs past its
time limit is saved with `timed_out = 1` and counted as a timeout. Only skip when the participant
asks or something outside the task went wrong (note it down).

## Notes sheet (fill in by hand)

Participant · date · start time · condition order · glasses (yes/no) · room light · anything unusual
(skipped trial and why, tracking lost, participant comments).

## File naming

| File | Name |
|---|---|
| Tasks | `study-tasks-P01-gaze-<time>.csv` |
| Forms | `study-forms-P01-condition-gaze-<time>.csv`, `…-background-…`, `…-final-…` |
| Tracking | `tara-tracking-<time>.csv`, `tara-accuracy-<time>.csv` |

Saving the same log twice is fine: the analysis drops repeated rows.

## After all sessions

```
node tools/study-analysis.js study-data
```

Then open `study-data/report.md`. With fewer than six participants the tests can't reach p < .05;
report those numbers as descriptive only.
