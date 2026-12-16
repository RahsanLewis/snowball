const assert = require("node:assert/strict");
const { test } = require("node:test");
const { availableFrames, balanceChanges, balanceOn, describeChange, frameStart, rebuildBalances } = require("./balance-history.ts");

const posted = (date, amount, pending = false) => ({ date, amount, pending });

test("balances are rebuilt backward from today's balance through each posted transaction", () => {
  // Today's balance is $500. Worked backward: today's $25 charge, a $100 charge on Dec 8, and a
  // $200 payment on Dec 5. The pending charge doesn't count.
  const transactions = [posted("2026-12-10", 25), posted("2026-12-08", 100), posted("2026-12-05", -200), posted("2026-12-09", 50, true)];
  assert.deepEqual(rebuildBalances(50000, transactions, "2026-10-01", "2026-12-10"), [
    { day: "2026-12-04", cents: 57500 },
    { day: "2026-12-05", cents: 37500 },
    { day: "2026-12-06", cents: 37500 },
    { day: "2026-12-07", cents: 37500 },
    { day: "2026-12-08", cents: 47500 },
    { day: "2026-12-09", cents: 47500 },
  ], "history starts the day before the earliest transaction and stops before today");
});

test("rebuilt history doesn't go back before the requested start, or exist without transactions", () => {
  const transactions = [posted("2026-12-08", 100), posted("2026-12-05", -200)];
  assert.deepEqual(rebuildBalances(50000, transactions, "2026-12-06", "2026-12-10").map((entry) => entry.day), ["2026-12-06", "2026-12-07", "2026-12-08", "2026-12-09"]);
  assert.deepEqual(rebuildBalances(50000, [], "2026-10-01", "2026-12-10"), []);
  assert.deepEqual(rebuildBalances(50000, [posted("2026-12-08", 100, true)], "2026-10-01", "2026-12-10"), [], "pending only");
  assert.deepEqual(rebuildBalances(1000, [posted("2026-12-08", 0.105)], "2026-10-01", "2026-12-10").at(-1), { day: "2026-12-09", cents: 1000 });
});

test("with a statement anchor, days up to the close come from the statement balance", () => {
  // The current balance is $83.58 ahead of the transactions sent so far. The Dec 5 statement shows
  // $375.00 at its close; the $100 charge on Dec 8 came after it.
  const transactions = [posted("2026-12-08", 100), posted("2026-12-03", -200)];
  const rebuilt = rebuildBalances(50000 + 8358, transactions, "2026-10-01", "2026-12-10", { day: "2026-12-05", cents: 37500 });
  assert.deepEqual(rebuilt, [
    { day: "2026-12-02", cents: 57500 },
    { day: "2026-12-03", cents: 37500 },
    { day: "2026-12-04", cents: 37500 },
    { day: "2026-12-05", cents: 37500 },
    { day: "2026-12-06", cents: 48358 },
    { day: "2026-12-07", cents: 48358 },
    { day: "2026-12-08", cents: 58358 },
    { day: "2026-12-09", cents: 58358 },
  ], "after the close, days still come from the current balance");
  // A close today or later, or none, changes nothing.
  const plain = rebuildBalances(50000, transactions, "2026-10-01", "2026-12-10");
  assert.deepEqual(rebuildBalances(50000, transactions, "2026-10-01", "2026-12-10", { day: "2026-12-10", cents: 1 }), plain);
  assert.deepEqual(rebuildBalances(50000, transactions, "2026-10-01", "2026-12-10", null), plain);
});

test("time frames start on the same day back, and months clamp to their last day", () => {
  const today = "2026-12-10";
  assert.equal(frameStart(today, "1W"), "2026-12-03");
  assert.equal(frameStart(today, "1M"), "2026-11-10");
  assert.equal(frameStart(today, "3M"), "2026-09-10");
  assert.equal(frameStart(today, "6M"), "2026-06-10");
  assert.equal(frameStart(today, "1Y"), "2025-12-10");
  assert.equal(frameStart(today, "ALL"), null);
  assert.equal(frameStart("2026-03-31", "1M"), "2026-02-28");
  assert.equal(frameStart("2028-03-31", "1M"), "2028-02-29", "leap year");
  assert.equal(frameStart("2026-12-31", "1M"), "2026-11-30");
  assert.equal(frameStart("2026-01-15", "1M"), "2025-12-15", "across a year");
  assert.equal(frameStart("2026-08-31", "6M"), "2026-02-28");
});

const entry = (day, cents, source = "rebuilt", cardId = "a", connectionId = "bank") => ({ connectionId, cardId, day, cents, source });

test("a day's balance is that day's entry, or a recorded one at most 3 days earlier", () => {
  const history = [entry("2026-11-01", 100, "recorded"), entry("2026-11-10", 200, "rebuilt"), entry("2026-11-20", 300, "recorded")];
  assert.equal(balanceOn(history, "2026-11-10").cents, 200);
  assert.equal(balanceOn(history, "2026-11-04").cents, 100, "recorded, 3 days earlier");
  assert.equal(balanceOn(history, "2026-11-05"), null, "recorded, 4 days earlier");
  assert.equal(balanceOn(history, "2026-11-11"), null, "rebuilt days must match exactly");
  assert.equal(balanceOn(history, "2026-10-31"), null, "before any history");
});

test("changes compare each card with the same day back; the total covers only USD cards with history", () => {
  const today = "2026-12-10";
  const connections = [{ id: "bank", cards: [
    { id: "a", balance: 600, currency: "USD" },
    { id: "b", balance: 200, currency: "USD" },
    { id: "c", balance: 90, currency: "CAD" },
    { id: "d", balance: null, currency: "USD" },
  ] }];
  // Card a is rebuilt daily for 400 days at $500; card b has a single recorded day 40 days ago at $100;
  // card c was recorded on Nov 10; card d has no balance. Today's recorded day is never a baseline.
  const history = [];
  for (let back = 400; back >= 1; back--) history.push(entry(new Date(Date.parse(`${today}T00:00:00Z`) - back * 86_400_000).toISOString().slice(0, 10), 50000, "rebuilt", "a"));
  history.push(entry("2026-10-31", 10000, "recorded", "b"), entry("2026-11-10", 9000, "recorded", "c"), entry(today, 60000, "recorded", "a"));
  const changes = balanceChanges(connections, history, today);

  assert.deepEqual(changes.cards["bank/a"]["1M"], { day: "2026-11-10", thenCents: 50000, nowCents: 60000 });
  assert.equal(changes.cards["bank/b"]["1M"], null, "no balance near Nov 10");
  assert.deepEqual(changes.cards["bank/b"].ALL, { day: "2026-10-31", thenCents: 10000, nowCents: 20000 });
  assert.deepEqual(changes.cards["bank/c"]["1M"], { day: "2026-11-10", thenCents: 9000, nowCents: 9000 });
  assert.equal(changes.cards["bank/d"]["1M"], null, "no current balance");
  assert.equal(changes.cards["bank/a"]["1Y"].day, "2025-12-10");

  assert.deepEqual(changes.total["1M"], { day: "2026-11-10", thenCents: 50000, nowCents: 60000, included: 1, count: 2 }, "card a only; CAD and missing balances never count");
  assert.deepEqual(changes.total.ALL, { day: "2026-10-31", thenCents: 60000, nowCents: 80000, included: 2, count: 2 }, "all history starts where every card with history has a balance");
  assert.deepEqual(availableFrames(changes), ["1W", "1M", "3M", "6M", "1Y", "ALL"]);
});

test("without history, nothing compares and no time frame can be picked", () => {
  const changes = balanceChanges([{ id: "bank", cards: [{ id: "a", balance: 100, currency: "USD" }] }], [entry("2026-12-10", 10000, "recorded")], "2026-12-10");
  assert.equal(changes.cards["bank/a"].ALL, null, "today's balance alone isn't history");
  assert.equal(changes.total["1M"], null);
  assert.equal(changes.total.ALL, null);
  assert.deepEqual(availableFrames(changes), []);
  assert.deepEqual(availableFrames(null), []);
});

test("a change reads as up, down, or none, with a percentage only from a positive balance", () => {
  assert.deepEqual(describeChange({ thenCents: 50000, nowCents: 60000 }), { direction: "up", deltaCents: 10000, percent: 20 });
  assert.deepEqual(describeChange({ thenCents: 50000, nowCents: 0 }), { direction: "down", deltaCents: -50000, percent: -100 });
  assert.deepEqual(describeChange({ thenCents: 50000, nowCents: 50000 }), { direction: "none", deltaCents: 0, percent: 0 });
  assert.deepEqual(describeChange({ thenCents: 0, nowCents: 20000 }), { direction: "up", deltaCents: 20000, percent: null });
  assert.deepEqual(describeChange({ thenCents: -1000, nowCents: 5000 }), { direction: "up", deltaCents: 6000, percent: null }, "from a credit balance");
});
