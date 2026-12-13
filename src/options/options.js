// Tara — Options page: dwell time, and caregiver name + WhatsApp number for "send to caregiver".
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
      await send("drishti:set-settings", { patch: { dwellMs: ms } });
      dwellStatusEl.textContent = `Saved: ${secs(ms)}.`;
    } catch (e) {
      dwellStatusEl.textContent = "Couldn't save: " + (e?.message || e);
    }
  });

  async function load() {
    try {
      const r = await send("drishti:get-settings");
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

  load();
})();
