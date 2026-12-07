// Security tests for the private channel between the content script (src/content/gaze.js)
// and the gaze frame (src/gaze/frame.js) — run with: npm test
//
// Threat model: a hostile web page. It cannot open chrome.runtime ports itself, but
// frame.html is web-accessible, so the page CAN embed its own copy of the frame. That
// copy runs real extension code and connects to our content script with a guessed
// nonce. The page can also postMessage any frame it embeds. Neither may ever let the
// page start the camera/microphone or receive gaze/audio data.
//
// Both real source files run in vm sandboxes against a fake chrome.runtime that wires
// ports between them like the browser does (sender.id, sender.url, name).

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "..");
const GAZE_SRC = fs.readFileSync(path.join(root, "src/content/gaze.js"), "utf8");
const FRAME_SRC = fs.readFileSync(path.join(root, "src/gaze/frame.js"), "utf8");

const EXT_ID = "drishtitestid";
const EXT_BASE = `chrome-extension://${EXT_ID}/`;
const FRAME_URL = `${EXT_BASE}src/gaze/frame.html`;
const PORT_NAME = "drishti-gaze";
const TAB_ID = 7;
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const quiet = { log() {}, info() {}, warn() {}, error() {}, debug() {} };

// --- fake runtime ports -------------------------------------------------------------

function makeEvent() {
  const fns = [];
  return { addListener: (f) => fns.push(f), removeListener: (f) => fns.splice(fns.indexOf(f), 1), fns };
}

/** Two connected ports; `sender` is what the receiving (content-script) side sees. */
function portPair(name, sender) {
  const a = { name, sender: undefined, onMessage: makeEvent(), onDisconnect: makeEvent(), received: [] };
  const b = { name, sender, onMessage: makeEvent(), onDisconnect: makeEvent(), received: [] };
  const wire = (from, to) => {
    let open = true;
    from.postMessage = (msg) => {
      if (!open) throw new Error("port closed");
      const copy = JSON.parse(JSON.stringify(msg));
      setTimeout(() => { to.received.push(copy); to.onMessage.fns.slice().forEach((f) => f(copy, to)); }, 0);
    };
    from.disconnect = () => {
      if (!open) return;
      open = false;
      setTimeout(() => to.onDisconnect.fns.slice().forEach((f) => f(to)), 0);
    };
  };
  wire(a, b);
  wire(b, a);
  return [a, b]; // a = frame side, b = content-script side
}

// --- content script (gaze.js) -------------------------------------------------------

function loadContentScript() {
  const onConnect = makeEvent();
  const chrome = {
    runtime: { id: EXT_ID, getURL: (p = "") => EXT_BASE + p, onConnect, lastError: undefined },
    storage: { local: { get: async () => ({}), set: async () => {}, remove: async () => {} } },
  };
  const el = () => ({
    style: { setProperty() {} },
    appendChild() {},
    attachShadow() { return { appendChild: (child) => { mounted.push(child); } }; },
  });
  const mounted = [];
  const window = { innerWidth: 1280, innerHeight: 720, addEventListener() {}, removeEventListener() {} };
  window.Drishti = { platform: { ext: chrome } };
  const ctx = vm.createContext({
    window, chrome, console: quiet, crypto: globalThis.crypto, URL,
    setTimeout, clearTimeout, setInterval, clearInterval, performance,
    document: { createElement: el, body: el(), documentElement: el(), addEventListener() {} },
  });
  vm.runInContext(GAZE_SRC, ctx);
  const events = { gaze: [], toasts: [] };
  const gaze = new window.Drishti.GazeController({
    onGaze: (x, y) => events.gaze.push([x, y]),
    toast: (m) => events.toasts.push(m),
  });
  return { gaze, onConnect, mounted, events };
}

/** Open a port to the content script as a frame with the given sender would. */
function connectAs(cs, { url, id = EXT_ID, name = PORT_NAME }) {
  const [frameSide, csSide] = portPair(name, { id, url, tab: { id: TAB_ID }, frameId: 3 });
  cs.onConnect.fns.forEach((f) => f(csSide));
  return frameSide;
}

// --- gaze frame (frame.js) ----------------------------------------------------------

/** Run the real frame.js as if loaded at `href`, wired to content script `cs`. */
function loadFrame(href, cs) {
  const windowListeners = [];
  const connects = [];
  const chrome = {
    runtime: {
      id: EXT_ID, getURL: (p = "") => EXT_BASE + p, lastError: undefined,
      sendMessage: async (m) => (m?.type === "drishti:whoami" ? { ok: true, tabId: TAB_ID } : { ok: false }),
    },
    tabs: {
      getCurrent: async () => ({ id: TAB_ID }),
      connect: (tabId, opts) => {
        connects.push({ tabId, opts });
        const [frameSide, csSide] = portPair(opts?.name, { id: EXT_ID, url: href, tab: { id: tabId }, frameId: 3 });
        if (cs) setTimeout(() => cs.onConnect.fns.forEach((f) => f(csSide)), 0);
        return frameSide;
      },
    },
    storage: { local: { get: async () => ({}), set: async () => {}, remove: async () => {} } },
  };
  const url = new URL(href);
  const window = {
    innerWidth: 1280, innerHeight: 720, outerWidth: 1280, outerHeight: 800, screenX: 0, screenY: 0,
    devicePixelRatio: 1,
    addEventListener: (type, fn) => windowListeners.push(type),
    removeEventListener() {},
  };
  window.parent = window;
  const ctx = vm.createContext({
    window, chrome, console: quiet, URL, performance, navigator: {},
    location: { href, hash: url.hash, protocol: url.protocol },
    setTimeout, clearTimeout, setInterval, clearInterval,
    document: {
      documentElement: { classList: { toggle() {}, add() {}, remove() {} } },
      getElementById: () => null, createElement: () => ({ getContext: () => null, style: {} }),
      addEventListener() {},
    },
    localStorage: { clear() {}, getItem: () => null, setItem() {} },
    indexedDB: undefined,
    requestAnimationFrame: () => 0,
  });
  vm.runInContext(FRAME_SRC, ctx);
  return { windowListeners, connects };
}

// --- content-script side --------------------------------------------------------------

test("the real frame (right nonce) is accepted and resolves the load", async () => {
  const cs = loadContentScript();
  const ready = cs.gaze._ensureFrame();
  const nonce = cs.gaze._nonce;
  assert.match(nonce, /^[0-9a-f]{32}$/);
  assert.equal(cs.mounted[0]?.src, `${FRAME_URL}#${nonce}`, "iframe carries the nonce in its #hash");
  const frame = connectAs(cs, { url: `${FRAME_URL}#${nonce}` });
  frame.postMessage({ evt: "hello", nonce });
  await ready; // would time out (10 s) if the hello were refused
  await tick();
  assert.ok(frame.received.some((m) => m.evt === "welcome"));
  assert.ok(cs.gaze._port, "authenticated port stored");
  clearTimeout(cs.gaze._loadTimer);
});

test("a page-embedded frame.html with a guessed nonce is rejected and gets nothing", async () => {
  const cs = loadContentScript();
  cs.gaze._ensureFrame().catch(() => {});
  const evil = connectAs(cs, { url: `${FRAME_URL}#${"0".repeat(32)}` });
  evil.postMessage({ evt: "hello", nonce: "0".repeat(32) });
  await tick();
  assert.equal(cs.gaze._port, null, "attacker port must not become the frame port");
  assert.deepEqual(evil.received.map((m) => m.evt), ["rejected"]);
  // Commands the content script sends now must not reach the attacker.
  cs.gaze._post("start", { opts: {} });
  cs.gaze._post("startAudio");
  await tick(150);
  assert.deepEqual(evil.received.map((m) => m.evt ?? m.cmd), ["rejected"]);
  clearTimeout(cs.gaze._loadTimer);
});

test("events from an unauthenticated port never reach the page logic", async () => {
  const cs = loadContentScript();
  cs.gaze._ensureFrame().catch(() => {});
  cs.gaze.running = true;
  const evil = connectAs(cs, { url: `${FRAME_URL}#bad` });
  evil.postMessage({ evt: "gaze", x: 10, y: 10, mode: "gaze" }); // skip the hello
  evil.postMessage({ evt: "toast", msg: "pwned" });
  await tick();
  assert.deepEqual(cs.events.gaze, []);
  assert.ok(!cs.events.toasts.includes("pwned"));
  assert.equal(cs.gaze._port, null);
  clearTimeout(cs.gaze._loadTimer);
});

test("ports from other extension pages, other extensions or other names are refused", async () => {
  const cs = loadContentScript();
  cs.gaze._ensureFrame().catch(() => {});
  const nonce = cs.gaze._nonce;
  const cases = [
    { url: `${EXT_BASE}src/other.html#${nonce}` },                       // not frame.html
    { url: `chrome-extension://someoneelse/src/gaze/frame.html#${nonce}`, id: "someoneelse" },
    { url: `https://evil.example/src/gaze/frame.html#${nonce}`, id: undefined },
  ];
  const ports = cases.map((c) => connectAs(cs, c));
  ports.forEach((p) => p.postMessage({ evt: "hello", nonce }));
  // Wrong port name: ignored entirely (not ours to answer).
  const other = connectAs(cs, { url: `${FRAME_URL}#${nonce}`, name: "something-else" });
  other.postMessage({ evt: "hello", nonce });
  await tick();
  assert.equal(cs.gaze._port, null, "even with the right nonce, a wrong sender is refused");
  ports.forEach((p) => assert.deepEqual(p.received.map((m) => m.evt), ["rejected"]));
  assert.deepEqual(other.received, []);
  clearTimeout(cs.gaze._loadTimer);
});

test("once connected, a second frame — even with the right nonce — is refused", async () => {
  const cs = loadContentScript();
  const ready = cs.gaze._ensureFrame();
  const nonce = cs.gaze._nonce;
  const real = connectAs(cs, { url: `${FRAME_URL}#${nonce}` });
  real.postMessage({ evt: "hello", nonce });
  await ready;
  const realPort = cs.gaze._port;
  const dup = connectAs(cs, { url: `${FRAME_URL}#${nonce}` });
  dup.postMessage({ evt: "hello", nonce });
  await tick();
  assert.equal(cs.gaze._port, realPort, "the first authenticated port keeps the channel");
  assert.deepEqual(dup.received.map((m) => m.evt), ["rejected"]);
  clearTimeout(cs.gaze._loadTimer);
});

test("a rejected attacker does not lock out the real frame", async () => {
  const cs = loadContentScript();
  const ready = cs.gaze._ensureFrame();
  const nonce = cs.gaze._nonce;
  const evil = connectAs(cs, { url: `${FRAME_URL}#${"f".repeat(32)}` });
  evil.postMessage({ evt: "hello", nonce: "f".repeat(32) });
  await tick();
  const real = connectAs(cs, { url: `${FRAME_URL}#${nonce}` });
  real.postMessage({ evt: "hello", nonce });
  await ready;
  await tick(); // "welcome" is delivered one turn after the load resolves
  assert.ok(real.received.some((m) => m.evt === "welcome"));
  clearTimeout(cs.gaze._loadTimer);
});

// --- frame side -----------------------------------------------------------------------

test("frame.js listens to no window messages, so the embedding page cannot command it", () => {
  const f = loadFrame(`${FRAME_URL}#${"a".repeat(32)}`, null);
  assert.ok(!f.windowListeners.includes("message"), "frame.js must not add a window 'message' listener");
});

test("frame.html loaded without a nonce stays idle and never connects", async () => {
  const f = loadFrame(FRAME_URL, null);
  await tick(50);
  assert.deepEqual(f.connects, []);
});

test("end to end: the real frame.js authenticates with the real gaze.js", async () => {
  const cs = loadContentScript();
  const ready = cs.gaze._ensureFrame();
  loadFrame(`${FRAME_URL}#${cs.gaze._nonce}`, cs);
  await ready;
  assert.ok(cs.gaze._port);
  clearTimeout(cs.gaze._loadTimer);
});

test("end to end: a page-embedded real frame.js with a wrong nonce is refused and stops retrying", async () => {
  const cs = loadContentScript();
  cs.gaze._ensureFrame().catch(() => {});
  const f = loadFrame(`${FRAME_URL}#${"b".repeat(32)}`, cs);
  await tick(1500); // longer than the first reconnect delay (400 ms)
  assert.equal(cs.gaze._port, null);
  assert.equal(f.connects.length, 1, "after 'rejected' the frame must not reconnect");
  clearTimeout(cs.gaze._loadTimer);
});
