// Tara — Options page: dwell time, head sensitivity, and caregiver name + WhatsApp number for "send to caregiver".
// Settings go through the service worker (same store as everything else).

(() => {
  "use strict";

  const ext = typeof browser !== "undefined" && browser.runtime ? browser : chrome;
  const { normalizePhone, whatsappUrl } = window.Drishti.share;
  const $ = (id) => document.getElementById(id);
  const nameEl = $("name");
  const phoneEl = $("phone");
  const statusEl = $("status");

  const send = (type, extra = {}) => ext.runtime.sendMessage({ type, ...extra });

  function status(msg, kind) {
    statusEl.textContent = msg;
    statusEl.className = kind || "";
  }

  /** Validated values, or null (and an error shown) when the number is wrong. */
  function readForm() {
    const name = nameEl.value.trim().slice(0, 40);
    const raw = phoneEl.value.trim();
    if (!raw) return { name, phone: "" };
    const p = normalizePhone(raw);
    if (!p.ok) {
      status(p.error, "err");
      phoneEl.focus();
      return null;
    }
    return { name, phone: p.digits };
  }

  // --- Dwell time: saved as soon as the slider changes -------------------------
  const { clampDwellMs } = window.Drishti;
  const dwellEl = $("dwell");
  const dwellValueEl = $("dwellValue");
  const dwellStatusEl = $("dwellStatus");
  const secs = (ms) => `${(ms / 1000).toFixed(2).replace(/0$/, "")} s`;
  const showDwell = (ms) => {
    dwellValueEl.textContent = secs(ms);
    dwellEl.setAttribute("aria-valuetext", secs(ms));
  };
  dwellEl.addEventListener("input", () => showDwell(clampDwellMs(dwellEl.value)));
  dwellEl.addEventListener("change", async () => {
    const ms = clampDwellMs(dwellEl.value);
    try {
      await send("drishti:set-settings", { patch: { dwellMs: ms, dwellChosen: true } });
      dwellStatusEl.textContent = `Saved: ${secs(ms)}.`;
    } catch (e) {
      dwellStatusEl.textContent = "Couldn't save: " + (e?.message || e);
    }
  });

  // --- Head sensitivity: five choices, saved at once ----------------------------
  const C = window.Drishti.calibration;
  const headEl = $("headChoices");
  const headStatusEl = $("headStatus");
  const headButtons = C.HEAD_SENSITIVITY.map((h) => {
    const b = document.createElement("button");
    b.type = "button";
    b.setAttribute("role", "radio");
    b.dataset.level = h.level;
    b.innerHTML = `${h.label}<small>about ±${h.deg}°</small>`;
    b.addEventListener("click", () => saveHead(h.level));
    headEl.appendChild(b);
    return b;
  });
  function showHead(level) {
    for (const b of headButtons) {
      const on = b.dataset.level === level;
      b.setAttribute("aria-checked", String(on));
      b.tabIndex = on ? 0 : -1; // radio group: one tab stop, arrows move
    }
  }
  async function saveHead(level) {
    showHead(level);
    try {
      await send("drishti:set-settings", { patch: { headSensitivity: level } });
      headStatusEl.textContent = `Saved: ${C.headSensitivityLabel(level)}.`;
    } catch (e) {
      headStatusEl.textContent = "Couldn't save: " + (e?.message || e);
    }
  }
  headEl.addEventListener("keydown", (e) => {
    const dir = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!dir) return;
    e.preventDefault();
    const cur = headButtons.find((b) => b.getAttribute("aria-checked") === "true")?.dataset.level;
    const next = C.stepHeadSensitivity(cur, dir);
    saveHead(next);
    headButtons.find((b) => b.dataset.level === next).focus();
  });
  showHead(C.DEFAULT_HEAD_SENSITIVITY);

  async function load() {
    try {
      const r = await send("drishti:get-settings");
      showHead(C.headSensitivityLevel(r?.settings?.headSensitivity));
      const ms = clampDwellMs(r?.settings?.dwellMs);
      dwellEl.value = String(ms);
      showDwell(ms);
      nameEl.value = r?.settings?.caregiverName || "";
      phoneEl.value = r?.settings?.caregiverPhone ? "+" + r.settings.caregiverPhone : "";
    } catch (e) {
      status("Couldn't load settings: " + (e?.message || e), "err");
    }
  }

  $("save").addEventListener("click", async () => {
    const v = readForm();
    if (!v) return;
    try {
      await send("drishti:set-settings", { patch: { caregiverName: v.name, caregiverPhone: v.phone } });
      if (v.phone) phoneEl.value = "+" + v.phone;
      status(v.phone ? `Saved. "Send to caregiver" will open a chat with +${v.phone}.`
                     : "Saved. No number: WhatsApp will ask for a contact each time.", "ok");
    } catch (e) {
      status("Couldn't save: " + (e?.message || e), "err");
    }
  });

  // Opens the same link the voice command would, with a short test message.
  $("test").addEventListener("click", () => {
    const v = readForm();
    if (!v) return;
    window.open(whatsappUrl(v.phone, "Test message from Tara"), "_blank", "noopener");
    status("WhatsApp opened in a new tab. Close it without sending if this was just a test.", "ok");
  });

  // --- Start page tiles: up to six sites (name + web address) --------------------
  const St = window.Drishti.start;
  const sitesStatusEl = $("sitesStatus");
  const siteRows = [];
  for (let i = 0; i < St.MAX_SITES; i++) {
    const name = document.createElement("input");
    name.type = "text"; name.maxLength = 24; name.autocomplete = "off";
    name.setAttribute("aria-label", `Tile ${i + 1} name`);
    const url = document.createElement("input");
    url.type = "url"; url.maxLength = 300; url.autocomplete = "off"; url.placeholder = "https://";
    url.setAttribute("aria-label", `Tile ${i + 1} web address`);
    $("sitesGrid").append(name, url);
    siteRows.push({ name, url });
  }
  function showSites(sites) {
    siteRows.forEach((r, i) => { r.name.value = sites[i]?.name || ""; r.url.value = sites[i]?.url || ""; });
  }
  async function saveSites(list) {
    try {
      await ext.storage.local.set({ [St.SITES_KEY]: list });
      showSites(St.normalizeSites(list));
      sitesStatusEl.textContent = list ? "Saved. Open a new tab to see the tiles." : "Back to the usual six tiles.";
    } catch (e) {
      sitesStatusEl.textContent = "Couldn't save: " + (e?.message || e);
    }
  }
  $("saveSites").addEventListener("click", () => {
    const list = [];
    for (const [i, r] of siteRows.entries()) {
      if (!r.url.value.trim()) continue;
      const url = St.cleanUrl(r.url.value);
      if (!url) {
        sitesStatusEl.textContent = `Tile ${i + 1}: "${r.url.value.trim()}" isn't a web address. Try something like youtube.com.`;
        r.url.focus();
        return;
      }
      list.push({ name: St.siteName(r.name.value, url), url });
    }
    saveSites(list.length ? list : null);
  });
  $("resetSites").addEventListener("click", () => saveSites(null));
  ext.storage.local.get(St.SITES_KEY).then((got) => showSites(St.normalizeSites(got[St.SITES_KEY])));

  load();
})();
