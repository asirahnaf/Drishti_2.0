// Drishti 2.0 — Options page: caregiver name + WhatsApp number for "send to caregiver".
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

  async function load() {
    try {
      const r = await send("drishti:get-settings");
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
    window.open(whatsappUrl(v.phone, "Test message from Drishti 2.0"), "_blank", "noopener");
    status("WhatsApp opened in a new tab. Close it without sending if this was just a test.", "ok");
  });

  // --- Facial switch (plan item B): saved on every change ---
  const sw = { switchBlink: $("switchBlink"), switchMouth: $("switchMouth"), switchOnly: $("switchOnly") };
  const swStatus = $("switchStatus");
  function syncSwitchUi() {
    const any = sw.switchBlink.checked || sw.switchMouth.checked;
    sw.switchOnly.disabled = !any;
    if (!any) sw.switchOnly.checked = false; // nothing would select
  }
  async function loadSwitch() {
    try {
      const s = (await send("drishti:get-settings"))?.settings || {};
      for (const [k, el] of Object.entries(sw)) el.checked = s[k] === true;
      syncSwitchUi();
    } catch (_) { /* the caregiver section shows the error */ }
  }
  for (const el of Object.values(sw)) {
    el.addEventListener("change", async () => {
      syncSwitchUi();
      const patch = Object.fromEntries(Object.entries(sw).map(([k, e]) => [k, e.checked]));
      try {
        await send("drishti:set-settings", { patch });
        const on = [patch.switchBlink && "long blink", patch.switchMouth && "open mouth"].filter(Boolean);
        swStatus.textContent = on.length
          ? `Saved: ${on.join(" and ")} select${patch.switchOnly ? "; dwell never selects" : ", and dwell still works"}.`
          : "Saved: dwell only.";
      } catch (e) {
        swStatus.textContent = "Couldn't save: " + (e?.message || e);
      }
    });
  }

  load();
  loadSwitch();
})();
