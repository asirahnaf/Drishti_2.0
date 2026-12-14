// Tests for src/content/voice-parser.js
// Run from the repo root:  node --test tests/
//
// Each row: [spoken text, expected fields]. Only the listed fields are checked,
// so toasts can change wording without breaking tests.

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { parseCommand } = require("../src/content/voice-parser.js");

function check(rows, opts) {
  for (const [said, expected] of rows) {
    test(`"${said}" → ${expected === null ? "null" : expected.action}`, () => {
      const got = parseCommand(said, opts);
      if (expected === null) return assert.equal(got, null);
      assert.ok(got, `no command parsed for "${said}"`);
      for (const [k, v] of Object.entries(expected)) {
        assert.deepEqual(got[k], v, `"${said}": field "${k}" was ${JSON.stringify(got[k])}`);
      }
    });
  }
}

// --- Bugs from the review: these were all misrouted by the old parser ----------
check([
  ["search how to open youtube on tv", { action: "search", query: "how to open youtube on tv" }], // old: opened YouTube
  ["search how to open doors", { action: "search", query: "how to open doors", forceWeb: false }],
  ["search for helpful tips", { action: "search", query: "helpful tips" }],
  ["search scroll down tutorials", { action: "search", query: "scroll down tutorials" }],
  ["search top 10 movies", { action: "search", query: "top 10 movies" }],
  ["stop reading", { action: "stop-audio" }],              // old: scroll-top ("s-top")
  ["open netflix", { action: "navigate", url: "https://www.netflix.com" }], // old: x.com
  ["open link 4", { action: "click-link", number: 4 }],    // old: show-links
  ["give me feedback", { action: "unrecognized" }],        // old: history-back ("feed-back")
  ["i would likely go", { action: "unrecognized" }],       // old: like
  ["go to bbc.co.uk", { action: "navigate", url: "https://bbc.co.uk" }], // old: dots stripped
  ["open wikipedia dot org", { action: "navigate", url: "https://wikipedia.org" }],
  ["open my settings", { action: "search", query: "my settings", forceWeb: true }], // old: https://my
  ["the top 10 movies", { action: "unrecognized" }],       // old: scroll-top / click 10
]);

// --- Help ---------------------------------------------------------------------
check([
  ["help", { action: "help" }],
  ["what can i say", { action: "help" }],
  ["Help!", { action: "help" }],
  ["commands", { action: "help" }],
]);

// --- Search -------------------------------------------------------------------
check([
  ["Search interstellar", { action: "search", query: "interstellar", forceWeb: false }],
  ["search for cats", { action: "search", query: "cats" }],
  ["find cheap flights", { action: "search", query: "cheap flights" }],
  ["look up the weather", { action: "search", query: "the weather" }],
  ["google climate change", { action: "search", query: "climate change", forceWeb: true }],
  ["web search ai ethics", { action: "search", query: "ai ethics", forceWeb: true }],
  ["please search for dogs", { action: "search", query: "dogs" }],
  ["can you search astronomy", { action: "search", query: "astronomy" }],
]);

// --- Navigation ---------------------------------------------------------------
check([
  ["Go to YouTube", { action: "navigate", url: "https://www.youtube.com" }],
  ["open wikipedia", { action: "navigate", url: "https://www.wikipedia.org" }],
  ["visit reddit", { action: "navigate", url: "https://www.reddit.com" }],
  ["go to you tube", { action: "navigate", url: "https://www.youtube.com" }],
  ["open linked in", { action: "navigate", url: "https://www.linkedin.com" }],
  ["open the youtube website", { action: "navigate", url: "https://www.youtube.com" }],
  ["youtube", { action: "navigate", url: "https://www.youtube.com" }],
  ["go to github.com", { action: "navigate", url: "https://github.com" }],
]);

// --- Scrolling ----------------------------------------------------------------
check([
  ["scroll down", { action: "scroll-down" }],
  ["Scroll down please", { action: "scroll-down" }],
  ["page down", { action: "scroll-down" }],
  ["down", { action: "scroll-down" }],
  ["scroll up", { action: "scroll-up" }],
  ["up", { action: "scroll-up" }],
  ["scroll to top", { action: "scroll-top" }],
  ["go to the top", { action: "scroll-top" }],
  ["top", { action: "scroll-top" }],
  ["scroll to bottom", { action: "scroll-bottom" }],
  ["go to bottom", { action: "scroll-bottom" }],
]);

// --- Tracking -----------------------------------------------------------------
check([
  ["center", { action: "recenter" }],
  ["recenter", { action: "recenter" }],
  ["re center", { action: "recenter" }],
  ["recenter the pointer", { action: "recenter" }],
  ["switch to head mode", { action: "set-tracking-mode", mode: "head" }],
  ["head tracking", { action: "set-tracking-mode", mode: "head" }],
  ["switch to gaze mode", { action: "set-tracking-mode", mode: "gaze" }],
  ["eye tracking", { action: "set-tracking-mode", mode: "gaze" }],
  ["use eye", { action: "set-tracking-mode", mode: "gaze" }],
]);

// --- Tracking on / off by voice (plan item D) ---------------------------------
check([
  ["gaze on", { action: "tracking", op: "on", mode: "gaze" }],
  ["turn on gaze", { action: "tracking", op: "on", mode: "gaze" }],
  ["start eye tracking", { action: "tracking", op: "on", mode: "gaze" }],
  ["eye tracking on", { action: "tracking", op: "on", mode: "gaze" }],
  ["head on", { action: "tracking", op: "on", mode: "head" }],
  ["head tracking on", { action: "tracking", op: "on", mode: "head" }], // not just a mode switch
  ["start head tracking", { action: "tracking", op: "on", mode: "head" }],
  ["switch on head motion", { action: "tracking", op: "on", mode: "head" }],
  ["tracking on", { action: "tracking", op: "on", mode: undefined }],
  ["start tracking", { action: "tracking", op: "on", mode: undefined }],
  ["camera on", { action: "tracking", op: "on", mode: undefined }],
  ["tracking off", { action: "tracking", op: "off" }],
  ["gaze off", { action: "tracking", op: "off" }],
  ["stop tracking", { action: "tracking", op: "off" }],
  ["camera off", { action: "tracking", op: "off" }],
  ["turn off the camera", { action: "tracking", op: "off" }],
  ["head tracking off", { action: "tracking", op: "off" }],
  ["stop eye tracking", { action: "tracking", op: "off" }],
  ["stop", { action: "stop-audio" }],                       // unchanged
  ["stop reading", { action: "stop-audio" }],               // unchanged
  ["head mode", { action: "set-tracking-mode", mode: "head" }], // mode switch only, unchanged
  ["show tracking", { action: "hud" }],                     // unchanged
]);

// --- History / page -----------------------------------------------------------
check([
  ["go back", { action: "history-back" }],
  ["back", { action: "history-back" }],
  ["go forward", { action: "history-forward" }],
  ["reload", { action: "reload" }],
  ["refresh the page", { action: "reload" }],
]);

// --- Audio --------------------------------------------------------------------
check([
  ["read aloud", { action: "read-aloud" }],
  ["read this page", { action: "read-aloud" }],
  ["start reading", { action: "read-aloud" }],
  ["stop audio", { action: "stop-audio" }],
  ["quiet", { action: "stop-audio" }],
  ["stop", { action: "stop-audio" }],
]);

// --- Capture / share / like -----------------------------------------------------
check([
  ["take a screenshot", { action: "screenshot" }],
  ["screen shot", { action: "screenshot" }],
  ["capture", { action: "screenshot" }],
  ["share", { action: "share" }],
  ["share this page", { action: "share" }],
  ["share the link", { action: "share" }],
  ["copy link", { action: "copy-link" }],
  ["copy the link", { action: "copy-link" }],
  ["please copy this link", { action: "copy-link" }],
  ["copy the page url", { action: "copy-link" }],
  ["send to caregiver", { action: "caregiver", pick: undefined }],
  ["send this to my caregiver", { action: "caregiver", pick: undefined }],
  ["share with care giver", { action: "caregiver", pick: undefined }],
  ["whatsapp my carer", { action: "caregiver", pick: undefined }],
  ["message the caretaker", { action: "caregiver", pick: undefined }],
  ["share on whatsapp", { action: "caregiver", pick: true }],
  ["send this via whats app", { action: "caregiver", pick: true }],
  ["whatsapp this", { action: "caregiver", pick: true }],
  ["caregiver settings", { action: "open-settings" }],
  ["open caregiver number", { action: "open-settings" }],
  ["open drishti settings", { action: "open-settings" }],
  ["open tara settings", { action: "open-settings" }],
  ["tara settings", { action: "open-settings" }],
  ["settings", { action: "open-settings" }],
  // what speech recognition actually returns (singular, possessive, "options")
  ["caregiver setting", { action: "open-settings" }],
  ["open caregiver's settings", { action: "open-settings" }],
  ["care giver setting", { action: "open-settings" }],
  ["caregiver options", { action: "open-settings" }],
  ["show caregiver number", { action: "open-settings" }],
  ["caregiver phone number", { action: "open-settings" }],
  ["open drishti options", { action: "open-settings" }],
  ["open settings page", { action: "open-settings" }],
  ["setting", { action: "open-settings" }],
  ["like", { action: "like" }],
  ["like this video", { action: "like" }],
  ["thumbs up", { action: "like" }],
]);

// --- Quick Talk (AAC) -----------------------------------------------------------
check([
  ["open talk", { action: "open-aac" }],
  ["quick talk", { action: "open-aac" }],
  ["talk", { action: "open-aac" }],
  ["close talk", { action: "close-aac" }],
  ["close menu", { action: "close-aac" }],
]);

// --- Link hints & clicking --------------------------------------------------------
check([
  ["show links", { action: "show-links" }],
  ["show lyncx", { action: "show-links" }],
  ["show me the links", { action: "show-links" }],
  ["show link numbers", { action: "show-links" }],
  ["open links", { action: "show-links" }],
  ["hints", { action: "show-links" }],
  ["numbers", { action: "show-links" }],
  ["hide links", { action: "hide-links" }],
  ["close", { action: "hide-links" }],
  ["cancel", { action: "hide-links" }],
  ["click 4", { action: "click-link", number: 4 }],
  ["4", { action: "click-link", number: 4 }],
  ["four", { action: "click-link", number: 4 }],
  ["click four", { action: "click-link", number: 4 }],
  ["clique 7", { action: "click-link", number: 7 }],
  ["number twelve", { action: "click-link", number: 12 }],
  ["link twenty one", { action: "click-link", number: 21 }],
  ["click on 3", { action: "click-link", number: 3 }],
  ["click for", { action: "click-link", number: 4 }],     // mis-heard "four" after a verb
  ["for", { action: "unrecognized" }],                    // ...but never on its own
]);

// --- Search on a named site -----------------------------------------------------
check([
  ["search youtube for lofi music", { action: "search", query: "lofi music", site: "youtube" }],
  ["search cats on wikipedia", { action: "search", query: "cats", site: "wikipedia" }],
  ["search for dogs on you tube", { action: "search", query: "dogs", site: "youtube" }],
  ["search how to cook rice on a budget", { action: "search", query: "how to cook rice on a budget" }], // "a budget" is not a site
  ["search for something to look for", { action: "search", query: "something to look for" }],
]);

// --- Tabs -------------------------------------------------------------------------
check([
  ["next tab", { action: "tab", op: "next" }],
  ["switch to next tab", { action: "tab", op: "next" }],
  ["previous tab", { action: "tab", op: "prev" }],
  ["close tab", { action: "tab", op: "close" }],
  ["close this tab", { action: "tab", op: "close" }],
  ["new tab", { action: "tab", op: "new" }],
  ["open a new tab", { action: "tab", op: "new" }],
  ["open youtube in a new tab", { action: "tab", op: "new", url: "https://www.youtube.com" }],
  ["go to tab 3", { action: "tab", op: "goto", index: 3 }],
  ["switch to tab two", { action: "tab", op: "goto", index: 2 }],
  ["tab 5", { action: "tab", op: "goto", index: 5 }],
  ["first tab", { action: "tab", op: "goto", index: 1 }],
  ["last tab", { action: "tab", op: "goto", index: -1 }],
  ["search new tab shortcuts", { action: "search", query: "new tab shortcuts" }], // search still wins
  ["go to 3rd tab", { action: "tab", op: "goto", index: 3 }],   // was a Google search for "3rd tab"
  ["go to the third tab", { action: "tab", op: "goto", index: 3 }],
  ["second tab", { action: "tab", op: "goto", index: 2 }],
  ["switch to tab number 4", { action: "tab", op: "goto", index: 4 }],
  ["go to the youtube tab", { action: "tab", op: "find", query: "youtube" }],
  ["switch to github tab", { action: "tab", op: "find", query: "github" }],
]);

// --- Tracking-quality panel (HUD) -------------------------------------------------
check([
  ["show tracking", { action: "hud", op: "show" }],
  ["tracking status", { action: "hud", op: "show" }],
  ["show the tracking panel", { action: "hud", op: "show" }],
  ["pin hud", { action: "hud", op: "show" }],
  ["hide tracking", { action: "hud", op: "hide" }],
  ["close the tracking panel", { action: "hud", op: "hide" }],
  ["eye tracking", { action: "set-tracking-mode", mode: "gaze" }], // unchanged
  ["head tracking", { action: "set-tracking-mode", mode: "head" }],
  ["status", { action: "unrecognized" }],                         // too vague on its own
  ["save tracking log", { action: "hud-log" }],
  ["export the tracking data", { action: "hud-log" }],
  ["download log", { action: "hud-log" }],
]);

// --- Calibration ------------------------------------------------------------------
check([
  ["calibrate", { action: "calibrate" }],
  ["recalibrate", { action: "calibrate" }],
  ["re calibrate", { action: "calibrate" }],
  ["calibrate again", { action: "calibrate" }],
  ["start calibration", { action: "calibrate" }],
  ["check accuracy", { action: "validate" }],
  ["smoothing medium", { action: "smoothing", level: "medium" }],
  ["set smoothing to high", { action: "smoothing", level: "high" }],
  ["gaze smoothing low", { action: "smoothing", level: "low" }],
  ["smoothing level off", { action: "smoothing", level: "off" }],
  ["turn smoothing off", { action: "smoothing", level: "off" }],
  ["camera low", { action: "camera", level: "low" }],
  ["set camera resolution to high", { action: "camera", level: "high" }],
  ["camera quality normal", { action: "camera", level: "high" }],
  ["camera off", { action: "tracking", op: "off" }],
  ["touch up", { action: "touch-up" }],
  ["touchup", { action: "touch-up" }],
  ["quick calibration", { action: "touch-up" }],
  ["fix drift", { action: "touch-up" }],
  ["correct the drift", { action: "touch-up" }],
  ["test my accuracy", { action: "validate" }],
  ["check tracking accuracy", { action: "validate" }],
  ["forget calibration", { action: "calib-forget" }],
  ["clear my calibration", { action: "calib-forget" }],
  ["recenter", { action: "recenter" }],                                     // unchanged
  ["search calibration tips", { action: "search", query: "calibration tips" }], // search still wins
]);

// --- Start dictation --------------------------------------------------------------
check([
  ["dictate", { action: "dictation-start" }],
  ["start typing", { action: "dictation-start" }],
]);

// --- Dictation mode -------------------------------------------------------------
const D = { dictationMode: true };
check([
  ["send", { action: "dictation-confirm" }],
  ["confirm and send", { action: "dictation-confirm" }],
  ["clear", { action: "dictation-clear" }],
  ["done", { action: "dictation-exit" }],
  ["scroll down to see more", { action: "dictation-input", text: "scroll down to see more" }],
  ["Hello, how are you?", { action: "dictation-input", text: "Hello, how are you?" }],
  ["Tara is my name", { action: "dictation-input", text: "Tara is my name" }], // wake word never eats dictated text
], D);

// --- Wake word: "Tara" (formerly "Drishti") is ignored in front of a command ----
check([
  ["hey tara scroll down", { action: "scroll-down" }],
  ["tara scroll down", { action: "scroll-down" }],
  ["ok tara show links", { action: "show-links" }],
  ["hey drishti scroll down", { action: "scroll-down" }], // old name still works
]);

// --- Edge cases -----------------------------------------------------------------
check([
  ["", null],
  ["   ", null],
  ["...", null],
  ["banana", { action: "unrecognized" }],
]);

// --- Dwell time ------------------------------------------------------------------
check([
  ["dwell slower", { action: "dwell", op: "slower" }],
  ["make the dwell slower", { action: "dwell", op: "slower" }],
  ["dwell time longer", { action: "dwell", op: "slower" }],
  ["increase dwell time", { action: "dwell", op: "slower" }],
  ["dwell faster", { action: "dwell", op: "faster" }],
  ["make dwell shorter", { action: "dwell", op: "faster" }],
  ["reduce the dwell time", { action: "dwell", op: "faster" }],
  ["please dwell faster", { action: "dwell", op: "faster" }],
  ["hey tara dwell slower", { action: "dwell", op: "slower" }],
]);

// --- Head Motion sensitivity ----------------------------------------------------
check([
  ["head more sensitive", { action: "head-sensitivity", op: "more" }],
  ["make head less sensitive", { action: "head-sensitivity", op: "less" }],
  ["make the head tracking more sensitive", { action: "head-sensitivity", op: "more" }],
  ["head sensitivity high", { action: "head-sensitivity", level: "high" }],
  ["set head sensitivity to very low", { action: "head-sensitivity", level: "very-low" }],
  ["head motion sensitivity normal", { action: "head-sensitivity", level: "normal" }],
  ["hey tara head less sensitive", { action: "head-sensitivity", op: "less" }],
]);

// --- Calibration results card (cardMode) ----------------------------------------
test("results card: short replies close it, 'not now' skips the offered calibration", () => {
  const card = (t) => parseCommand(t, { cardMode: true });
  for (const t of ["close", "Close it", "OK", "okay", "done", "continue", "got it", "yes", "please close", "hey tara close"]) {
    assert.deepEqual(card(t), { action: "card-close" }, t);
  }
  for (const t of ["not now", "later", "skip", "cancel", "no thanks", "not yet"]) {
    assert.deepEqual(card(t), { action: "card-not-now" }, t);
  }
});

test("results card: other commands still work; without a card 'close' keeps its old meaning", () => {
  assert.equal(parseCommand("stop tracking", { cardMode: true }).action, parseCommand("stop tracking").action);
  assert.equal(parseCommand("close").action, "hide-links");
  assert.notEqual(parseCommand("ok").action, "card-close");
});

// --- Links by gaze (Links drawer) -------------------------------------------------
test("links menu phrases open the Links drawer; 'show links' still numbers links", () => {
  for (const t of ["links menu", "open links menu", "open the link menu", "pick a link", "choose link"]) {
    assert.equal(parseCommand(t).action, "links-menu", t);
  }
  assert.equal(parseCommand("show links").action, "show-links");
});
