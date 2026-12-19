// Tests for where voice listens (src/content/voice.js) — run with: npm test
//
// Voice listens in Tara's extension frame, so the microphone is allowed ONCE for
// Tara instead of once per website. Where the frame can't listen (a site's policy
// blocks the mic in frames, or the frame never loaded) it falls back to the page —
// but not when the user refused the mic for Tara (the page would just ask again).

const { test } = require("node:test");
const assert = require("node:assert/strict");

// A fake in-page recognizer, so the fallback has something to switch to.
class FakeSR {
  constructor() { FakeSR.last = this; this.started = 0; }
  start() { this.started++; }
  stop() {}
}
globalThis.webkitSpeechRecognition = FakeSR;
require("../src/content/voice-parser.js"); // sets Drishti.parseVoiceCommand, as the manifest loads it first
const { shouldFallBack, micHelp, VoiceEngine } = require("../src/content/voice.js");

/** A fake gaze controller: records commands, lets the test send frame events. */
function fakeFrame({ failLoad = false } = {}) {
  const f = {
    cmds: [],
    onSpeech: null,
    speechStart(lang) { f.cmds.push(["start", lang]); return failLoad ? Promise.reject(new Error("no frame")) : Promise.resolve(); },
    speechStop() { f.cmds.push(["stop"]); },
    emit(d) { f.onSpeech(d); },
  };
  return f;
}
const tick = () => new Promise((r) => setTimeout(r, 0));

test("shouldFallBack: only when the frame can't listen here and the user hasn't refused Tara", () => {
  assert.equal(shouldFallBack("frame-unavailable"), true);
  assert.equal(shouldFallBack("not-allowed", { policyBlocked: true }), true);
  assert.equal(shouldFallBack("not-allowed", { permission: "prompt" }), true);
  assert.equal(shouldFallBack("not-allowed", { permission: "denied" }), false, "user refused Tara: don't ask again per site");
  assert.equal(shouldFallBack("not-allowed", {}), false, "unknown state: don't guess");
  for (const e of ["audio-capture", "network", "no-speech", "aborted", "unsupported"]) assert.equal(shouldFallBack(e, { permission: "prompt" }), false, e);
});

test("micHelp explains a refused Tara mic differently from a per-site prompt", () => {
  assert.match(micHelp("not-allowed", "frame", { permission: "denied" }), /blocked for Tara/);
  assert.match(micHelp("not-allowed", "page", {}), /address bar/);
  assert.match(micHelp("audio-capture", "frame", {}), /No microphone/);
});

test("voice listens through the frame and passes transcripts to the parser", async () => {
  const frame = fakeFrame();
  const heard = [];
  const v = new VoiceEngine({ frame, onCommand: (c) => heard.push(c.action), toast: () => {} });
  assert.equal(v.backend, "frame");
  await v.start(false);
  await tick();
  assert.deepEqual(frame.cmds[0][0], "start");
  frame.emit({ type: "start" });
  assert.equal(v.isListening, true);
  frame.emit({ type: "result", transcript: " scroll down ", isFinal: true });
  assert.deepEqual(heard, ["scroll-down"]);
  v.stop();
  assert.deepEqual(frame.cmds.at(-1), ["stop"]);
});

test("a site that blocks the mic in frames: falls back to the page once, with a message", async () => {
  const frame = fakeFrame();
  const toasts = [];
  const v = new VoiceEngine({ frame, onCommand: () => {}, toast: (m) => toasts.push(m) });
  await v.start(false);
  frame.emit({ type: "error", error: "not-allowed", policyBlocked: true });
  frame.emit({ type: "end" });
  assert.equal(v.backend, "page");
  assert.equal(FakeSR.last.started, 1, "page recognizer started");
  assert.equal(v.active, true);
  assert.ok(toasts.some((m) => /blocks Tara's microphone/.test(m)));
});

test("the frame never loads: falls back to the page", async () => {
  const frame = fakeFrame({ failLoad: true });
  const v = new VoiceEngine({ frame, onCommand: () => {}, toast: () => {} });
  await v.start(false);
  await tick(); await tick();
  assert.equal(v.backend, "page");
});

test("the user refused the mic for Tara: no per-site fallback, voice stops with help", async () => {
  const frame = fakeFrame();
  const toasts = [];
  const v = new VoiceEngine({ frame, onCommand: () => {}, toast: (m) => toasts.push(m) });
  await v.start(false);
  frame.emit({ type: "error", error: "not-allowed", permission: "denied" });
  assert.equal(v.backend, "frame");
  assert.equal(v.active, false);
  assert.ok(toasts.some((m) => /blocked for Tara/.test(m)));
});

test("routine pauses (no-speech, network, aborted) keep voice on", async () => {
  const frame = fakeFrame();
  const v = new VoiceEngine({ frame, onCommand: () => {}, toast: () => {} });
  await v.start(false);
  for (const e of ["no-speech", "network", "aborted"]) frame.emit({ type: "error", error: e });
  assert.equal(v.active, true);
  assert.equal(v.hasFatalError, false);
  v.stop();
});
