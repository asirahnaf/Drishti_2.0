// Tests for src/content/like-match.js — run with: npm test

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { isLikeLabel } = require("../src/content/like-match.js");

test("like buttons are recognised", () => {
  for (const l of ["Like", "like", "Like this video along with 1,234 other people", "Liked", "Favorite", "Add to favourites"]) {
    assert.equal(isLikeLabel(l), true, l);
  }
});

test("dislike / unlike / remove buttons are never picked", () => {
  for (const l of ["Dislike", "Dislike this video", "I dislike this", "Unlike", "Unfavorite", "Remove from favorites", "Remove like"]) {
    assert.equal(isLikeLabel(l), false, l);
  }
});

test("words that merely contain \"like\" are not like buttons", () => {
  for (const l of ["Likely matches", "Lifelike mode", "", null, undefined]) {
    assert.equal(isLikeLabel(l), false, String(l));
  }
});
