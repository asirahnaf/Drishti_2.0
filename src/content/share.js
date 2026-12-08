// Drishti 2.0 — Share helpers (content script + options page + node tests)
//
//   • shareLink   — "share" / Alt+S: native share sheet first, then clipboard.
//   • copyLink    — "copy link": clipboard only (no share sheet).
//   • caregiver   — "send to caregiver": WhatsApp with the page link already typed.
//
// Browsers only open the share sheet after a real click or key press. A voice
// command is not one, so by voice "share" usually ends up copying the link;
// Alt+S (a real key press) opens the sheet.

(() => {
  "use strict";

  const root = typeof window !== "undefined" ? window : globalThis;
  const NS = (root.Drishti = root.Drishti || {});

  /**
   * Turn what the user typed into WhatsApp's international digits-only form.
   * "+880 1712-345678" / "00880…" → "8801712345678". A leading single 0 means the
   * country code is missing (WhatsApp would message the wrong number), so reject it.
   * @returns {{ok: true, digits: string} | {ok: false, error: string}}
   */
  function normalizePhone(raw) {
    const s = String(raw ?? "").trim();
    if (!s) return { ok: false, error: "empty" };
    if (/[^\d\s()+.-]/.test(s)) return { ok: false, error: "Only digits, spaces, +, - and brackets are allowed." };
    let d = s.replace(/\D/g, "");
    if (d.startsWith("00")) d = d.slice(2);
    else if (d.startsWith("0")) {
      return { ok: false, error: "Add the country code, without the leading 0 (Bangladesh: 8801712345678)." };
    }
    if (d.length < 8 || d.length > 15) return { ok: false, error: "A full international number has 8–15 digits." };
    return { ok: true, digits: d };
  }

  /** The text that arrives in WhatsApp: page title (if any) on one line, link on the next. */
  function shareMessage(title, url) {
    const t = String(title || "").trim().slice(0, 200);
    return t ? `${t}\n${url}` : String(url);
  }

  /**
   * WhatsApp link with the message already typed in. With a saved number it opens
   * that chat in WhatsApp Web; without one, WhatsApp asks which contact to send to.
   * The user still confirms the send. Nothing is sent automatically.
   */
  function whatsappUrl(phone, text) {
    const msg = encodeURIComponent(text);
    const p = phone ? normalizePhone(phone) : null;
    if (p && p.ok) return `https://web.whatsapp.com/send?phone=${p.digits}&text=${msg}`;
    return `https://wa.me/?text=${msg}`;
  }

  async function copyText(text) {
    await navigator.clipboard.writeText(text);
  }

  /** "copy link": clipboard only. If the page blocks it, show the link to copy by hand. */
  async function copyLink(toast) {
    const url = location.href;
    try {
      await copyText(url);
      toast("🔗 Link copied — paste it with Ctrl+V");
    } catch (e) {
      toast("Copy this link: " + url, 6000);
    }
  }

  /** "share" / Alt+S: native share sheet, else copy (e.g. no key press, or sheet closed). */
  async function shareLink(toast) {
    const url = location.href;
    if (navigator.share) {
      try {
        await navigator.share({ title: document.title, url });
        toast("↗ Shared");
        return;
      } catch (e) {
        // AbortError = the user closed the sheet; NotAllowedError = no key press /
        // click (voice). Either way the link still ends up on the clipboard.
      }
    }
    await copyLink(toast);
  }

  NS.share = { normalizePhone, shareMessage, whatsappUrl, copyLink, shareLink };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = { normalizePhone, shareMessage, whatsappUrl };
  }
})();
