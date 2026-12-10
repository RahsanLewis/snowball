const assert = require("node:assert/strict");
const { test } = require("node:test");
const { REFRESH_INTERVAL_MS, anyDueForRefresh, isDueForRefresh } = require("./refresh.ts");

const now = new Date("2026-12-09T12:00:00.000Z");
const ago = (ms) => new Date(now.getTime() - ms).toISOString();
const HOUR = 60 * 60 * 1000;

test("the cutoff is 12 hours", () => {
  assert.equal(REFRESH_INTERVAL_MS, 12 * HOUR);
});

test("a connection with no recorded attempt or fetch is due", () => {
  assert.equal(isDueForRefresh({ refreshAttemptedAt: null, fetchedAt: null }, now), true);
});

test("a connection is due only after more than 12 hours", () => {
  assert.equal(isDueForRefresh({ refreshAttemptedAt: ago(12 * HOUR - 1000), fetchedAt: null }, now), false, "just under");
  assert.equal(isDueForRefresh({ refreshAttemptedAt: ago(12 * HOUR), fetchedAt: null }, now), false, "exactly 12 hours");
  assert.equal(isDueForRefresh({ refreshAttemptedAt: ago(12 * HOUR + 1000), fetchedAt: null }, now), true, "just over");
});

test("a recent failed attempt counts, even when the cards were fetched long ago", () => {
  assert.equal(isDueForRefresh({ refreshAttemptedAt: ago(HOUR), fetchedAt: ago(48 * HOUR) }, now), false);
});

test("without a recorded attempt, the last fetch decides", () => {
  assert.equal(isDueForRefresh({ refreshAttemptedAt: null, fetchedAt: ago(HOUR) }, now), false);
  assert.equal(isDueForRefresh({ refreshAttemptedAt: null, fetchedAt: ago(13 * HOUR) }, now), true);
});

test("an unreadable time counts as due, and a future time doesn't", () => {
  assert.equal(isDueForRefresh({ refreshAttemptedAt: "not a date", fetchedAt: null }, now), true);
  assert.equal(isDueForRefresh({ refreshAttemptedAt: new Date(now.getTime() + HOUR).toISOString(), fetchedAt: null }, now), false);
});

test("any one connection being due is enough; none at all is not", () => {
  const fresh = { refreshAttemptedAt: ago(HOUR), fetchedAt: ago(HOUR) };
  const due = { refreshAttemptedAt: ago(13 * HOUR), fetchedAt: ago(13 * HOUR) };
  assert.equal(anyDueForRefresh([fresh, due], now), true);
  assert.equal(anyDueForRefresh([fresh, fresh], now), false);
  assert.equal(anyDueForRefresh([], now), false);
});
