// Tests for src/content/share.js (pure helpers: phone number + WhatsApp link).
// Run with: npm test

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { normalizePhone, shareMessage, whatsappUrl } = require("../src/content/share.js");

test("normalizePhone: international forms become digits only", () => {
  assert.deepEqual(normalizePhone("+880 1712-345678"), { ok: true, digits: "8801712345678" });
  assert.deepEqual(normalizePhone("00880 (1712) 345678"), { ok: true, digits: "8801712345678" });
  assert.deepEqual(normalizePhone("8801712345678"), { ok: true, digits: "8801712345678" });
  assert.deepEqual(normalizePhone("+1 415.555.0100"), { ok: true, digits: "14155550100" });
});

test("normalizePhone: rejects missing country code, letters, wrong length, empty", () => {
  assert.equal(normalizePhone("01712345678").ok, false); // local BD number, no 880
  assert.equal(normalizePhone("+880 17x2").ok, false);
  assert.equal(normalizePhone("+12345").ok, false);
  assert.equal(normalizePhone("+1234567890123456").ok, false);
  assert.equal(normalizePhone("").ok, false);
  assert.equal(normalizePhone(undefined).ok, false);
});

test("shareMessage: title line + link, or just the link", () => {
  assert.equal(shareMessage("Cute cat", "https://x.test/a"), "Cute cat\nhttps://x.test/a");
  assert.equal(shareMessage("  ", "https://x.test/a"), "https://x.test/a");
  assert.equal(shareMessage("t".repeat(500), "u").split("\n")[0].length, 200);
});

test("whatsappUrl: saved number opens that chat in WhatsApp Web, text encoded", () => {
  const url = whatsappUrl("+880 1712 345678", "Look\nhttps://x.test/?a=1&b=2");
  assert.equal(url, "https://web.whatsapp.com/send?phone=8801712345678&text=Look%0Ahttps%3A%2F%2Fx.test%2F%3Fa%3D1%26b%3D2");
});

test("whatsappUrl: no or invalid number falls back to the contact picker", () => {
  assert.equal(whatsappUrl("", "hi"), "https://wa.me/?text=hi");
  assert.equal(whatsappUrl("01712345678", "hi"), "https://wa.me/?text=hi");
});
