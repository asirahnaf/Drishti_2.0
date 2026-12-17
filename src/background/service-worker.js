// Drishti 2.0 — Background service worker (extension core)
//
// Role (per plan §3):
//   • Routes messages between content scripts and the extension core
//   • Holds settings / profiles (persisted in chrome.storage)
//   • Later: calls official APIs (YouTube, Mastodon) via OAuth; WebRTC signaling
//
// This is the Step 1 skeleton: message routing + settings plumbing only.
//
// Cross-browser: Chrome/Edge expose `chrome`, Firefox exposes `browser`. They share
// the same MV3 surface, so one shim lets the rest of the file stay namespace-free.
const ext = typeof browser !== "undefined" && browser.runtime ? browser : chrome;

const MSG = {
  PING: "drishti:ping",
  GET_SETTINGS: "drishti:get-settings",
  SET_SETTINGS: "drishti:set-settings",
  CAPTURE_SCREENSHOT: "drishti:capture-screenshot",
  NAVIGATE: "drishti:navigate",
  WHOAMI: "drishti:whoami", // gaze frame asks which tab it is in, to open its private port
  TAB: "drishti:tab", // voice tab control: next / prev / goto / new / close
  SAVE_FILE: "drishti:save-file", // save a text file (tracking-log CSV) to Downloads
  OPEN_OPTIONS: "drishti:open-options", // voice "caregiver settings" → options page
};

const MAX_DATA_URL = 2_000_000; // Chrome's URL length limit is 2 MB

// New tabs open Tara's start page (src/start), where the sidebar and voice work. Opened
// by its own address, so it works even if the browser kept its own new-tab page
// (Edge asks "Keep changes?" for the manifest's newtab override).
const NEW_TAB_URL = ext.runtime.getURL("src/start/start.html");

/** Voice tab control. index is 1-based; -1 = last tab. */
async function tabCommand({ op, index, url, query }, senderTab) {
  const windowId = senderTab?.windowId;
  if (op === "new") {
    const t = await ext.tabs.create({ windowId, url: url || NEW_TAB_URL, active: true, index: (senderTab?.index ?? -1) + 1 });
    return { ok: true, tabId: t.id };
  }
  if (op === "close") {
    if (senderTab?.id == null) return { ok: false, error: "no tab" };
    await ext.tabs.remove(senderTab.id);
    return { ok: true };
  }
  const tabs = (await ext.tabs.query({ windowId })).sort((a, b) => a.index - b.index);
  if (!tabs.length) return { ok: false, error: "no tabs" };
  const cur = tabs.findIndex((t) => t.id === senderTab?.id);
  let target;
  if (op === "next") target = tabs[(cur + 1) % tabs.length];
  else if (op === "prev") target = tabs[(cur - 1 + tabs.length) % tabs.length];
  else if (op === "find") {
    // "go to the youtube tab": first OTHER tab whose title or address mentions it.
    const needle = String(query || "").toLowerCase().replace(/\s+/g, "");
    if (!needle) return { ok: false, error: "which tab?" };
    target = tabs.find((t) => t.id !== senderTab?.id &&
      `${t.title || ""} ${t.url || ""}`.toLowerCase().replace(/\s+/g, "").includes(needle));
    if (!target) return { ok: false, error: `no tab matching "${needle}"` };
  } else if (op === "goto") {
    if (index === -1) target = tabs[tabs.length - 1];
    else if (index >= 1 && index <= tabs.length) target = tabs[index - 1];
    else return { ok: false, error: `only ${tabs.length} tabs open` };
  } else return { ok: false, error: `unknown tab op: ${op}` };
  await ext.tabs.update(target.id, { active: true });
  // Pages such as edge:// settings or the new-tab page can't run Drishti.
  const reachable = /^https?:|^file:/.test(target.url || target.pendingUrl || "");
  return { ok: true, tabId: target.id, reachable };
}

// Defaults locked from the plan (§10 open questions): dwell 750ms, cooldown 400ms.
const DEFAULT_SETTINGS = {
  dwellMs: 1000, // see DWELL_RANGE in dwell.js (was 750; dwellDefaultPatch moves old defaults once)
  cooldownMs: 400,
  sidebarEnabled: true,
  gazeEnabled: false, // mouse-driven until Step 3 wires WebGazer
  voiceEnabled: false,
  trackingMode: "gaze", // "gaze" (iris eye tracking) or "head" (3D head pose)
  smoothing: "off", // gaze smoothing (WebGazer ridge λ): off / low / medium / high (plan item G)
  headSensitivity: "normal", // Head Motion: very-low / low / normal / high / very-high (settings page or voice)
  caregiverName: "", // "send to caregiver" (set on the options page)
  caregiverPhone: "", // international digits only, e.g. 8801712345678; "" = pick a contact
  hudHidden: false, // "hide tracking": the tracking panel never opens on its own (dot only)
  debug: false, // verbose console logging in content scripts (see drishtiDebug below)
};

const SETTINGS_KEY = "drishti:settings";

async function getSettings() {
  const stored = await ext.storage.local.get(SETTINGS_KEY);
  return { ...DEFAULT_SETTINGS, ...(stored[SETTINGS_KEY] || {}) };
}

async function setSettings(patch) {
  const current = await getSettings();
  const next = { ...current, ...patch };
  await ext.storage.local.set({ [SETTINGS_KEY]: next });
  return next;
}

// Central message router. Returns true to keep the channel open for async replies.
ext.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const tabId = sender.tab?.id;

  switch (message?.type) {
    case MSG.PING:
      sendResponse({ ok: true, type: "drishti:pong", tabId, at: Date.now() });
      return false;

    case MSG.TAB:
      tabCommand(message, sender.tab)
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, error: String(err?.message || err) }));
      return true;

    case MSG.SAVE_FILE: {
      // Only plain-text exports with a safe, "tara-"-prefixed file name.
      const name = String(message.filename || "");
      if (!/^tara-[\w.-]+\.(csv|txt)$/.test(name) || typeof message.text !== "string") {
        sendResponse({ ok: false, error: "invalid export" });
        return false;
      }
      const mime = message.mime === "text/csv" ? "text/csv" : "text/plain";
      // base64 (≈1.33× the text) instead of percent-encoding (≈3× for CSV commas).
      // Chrome rejects URLs over 2 MB; the content script then saves it itself.
      const bytes = new TextEncoder().encode(message.text);
      let bin = "";
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      const url = `data:${mime};base64,${btoa(bin)}`;
      if (url.length > MAX_DATA_URL) {
        sendResponse({ ok: false, error: "too-large" });
        return false;
      }
      ext.downloads.download({ url, filename: name, saveAs: false }, (downloadId) => {
        const err = ext.runtime.lastError;
        sendResponse(err ? { ok: false, error: err.message } : { ok: true, downloadId });
      });
      return true;
    }

    case MSG.OPEN_OPTIONS:
      Promise.resolve(ext.runtime.openOptionsPage())
        .then(() => sendResponse({ ok: true }))
        .catch((err) => sendResponse({ ok: false, error: String(err?.message || err) }));
      return true;

    case MSG.WHOAMI:
      sendResponse({ ok: true, tabId: tabId ?? null, frameId: sender.frameId });
      return false;

    case MSG.GET_SETTINGS:
      getSettings().then((settings) => sendResponse({ ok: true, settings }));
      return true;

    case MSG.SET_SETTINGS:
      setSettings(message.patch || {}).then((settings) =>
        sendResponse({ ok: true, settings })
      );
      return true;

    case MSG.CAPTURE_SCREENSHOT: {
      const winId = sender.tab?.windowId || null;
      ext.tabs.captureVisibleTab(winId, { format: "png" }, (dataUrl) => {
        const lastErr = ext.runtime.lastError;
        if (lastErr || !dataUrl) {
          sendResponse({ ok: false, error: lastErr?.message || "capture failed" });
          return;
        }
        if (ext.downloads) {
          const filename = `tara-screenshot-${Date.now()}.png`;
          ext.downloads.download({ url: dataUrl, filename, saveAs: false }, (downloadId) => {
            const dlErr = ext.runtime.lastError;
            if (dlErr) {
              console.warn("[Drishti] chrome.downloads failed, falling back:", dlErr);
              sendResponse({ ok: true, dataUrl });
            } else {
              sendResponse({ ok: true, downloaded: true, downloadId, filename });
            }
          });
        } else {
          sendResponse({ ok: true, dataUrl });
        }
      });
      return true;
    }

    case MSG.NAVIGATE: {
      const url = message.url;
      if (!url) {
        sendResponse({ ok: false, error: "missing url" });
        return false;
      }
      const targetTabId = tabId || sender.tab?.id;
      if (targetTabId) {
        ext.tabs.update(targetTabId, { url }, (tab) => {
          sendResponse({ ok: true, tabId: tab?.id });
        });
        return true;
      } else {
        ext.tabs.query({ active: true, currentWindow: true }, (tabs) => {
          if (tabs[0]?.id) {
            ext.tabs.update(tabs[0].id, { url }, (tab) => {
              sendResponse({ ok: true, tabId: tab?.id });
            });
          } else {
            sendResponse({ ok: false, error: "no active tab found" });
          }
        });
        return true;
      }
    }

    default:
      sendResponse({ ok: false, error: `unknown message type: ${message?.type}` });
      return false;
  }
});

ext.runtime.onInstalled.addListener(async (details) => {
  // Seed defaults on first install so later steps can rely on them existing.
  const settings = await getSettings();
  await ext.storage.local.set({ [SETTINGS_KEY]: settings });
  console.log("[Drishti] service worker installed:", details.reason, settings);
});

// Console helper: run drishtiDebug(true) / drishtiDebug(false) in this service
// worker's DevTools console to toggle verbose logging in every open tab.
self.drishtiDebug = async (on = true) => {
  const next = await setSettings({ debug: !!on });
  console.log(`[Drishti] debug logging ${next.debug ? "ON" : "OFF"}`);
  return next.debug;
};

console.log("[Drishti] service worker booted");
