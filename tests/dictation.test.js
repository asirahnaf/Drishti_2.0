// Tests for which button dictation's "send" presses (src/content/dictation.js) — npm test
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { isSendLabel } = require("../src/content/dictation.js");

test("send buttons are recognised by their label; Repost / Share / Like never are", () => {
  for (const s of ["Send", "Post", "Reply", "Comment", "Post your reply", "Send message", "Submit"]) assert.equal(isSendLabel(s), true, s);
  for (const s of ["Repost", "Retweet", "Share", "Like this post", "More options", "Add emoji", "", "Send feedback about this very long label text here"]) {
    assert.equal(isSendLabel(s), false, s);
  }
});
