const assert = require("node:assert/strict");
const { test } = require("node:test");
const { balanceChanges, balanceOn, balanceSeries, describeChange, monthBefore, rebuildBalances } = require("./balance-history.ts");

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

test("a month back is the same day, clamped to the month's last day", () => {
  assert.equal(monthBefore("2026-12-10"), "2026-11-10");
  assert.equal(monthBefore("2026-03-31"), "2026-02-28");
  assert.equal(monthBefore("2028-03-31"), "2028-02-29", "leap year");
  assert.equal(monthBefore("2026-12-31"), "2026-11-30");
  assert.equal(monthBefore("2026-01-15"), "2025-12-15", "across a year");
  assert.equal(monthBefore("2026-01-31"), "2025-12-31", "across a year on the 31st");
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

test("changes compare each card with the same day a month back; the total covers only USD cards with history", () => {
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

  assert.deepEqual(changes.cards["bank/a"], { day: "2026-11-10", thenCents: 50000, nowCents: 60000 });
  assert.equal(changes.cards["bank/b"], null, "no balance near Nov 10");
  assert.deepEqual(changes.cards["bank/c"], { day: "2026-11-10", thenCents: 9000, nowCents: 9000 });
  assert.equal(changes.cards["bank/d"], null, "no current balance");

  assert.deepEqual(changes.total, { day: "2026-11-10", thenCents: 50000, nowCents: 60000, included: 1, count: 2 }, "card a only; CAD and missing balances never count");
});

test("without history, nothing compares", () => {
  const changes = balanceChanges([{ id: "bank", cards: [{ id: "a", balance: 100, currency: "USD" }] }], [entry("2026-12-10", 10000, "recorded")], "2026-12-10");
  assert.equal(changes.cards["bank/a"], null, "today's balance alone isn't history");
  assert.equal(changes.total, null);
});

test("a change reads as up, down, or none, with a percentage only from a positive balance", () => {
  assert.deepEqual(describeChange({ thenCents: 50000, nowCents: 60000 }), { direction: "up", deltaCents: 10000, percent: 20 });
  assert.deepEqual(describeChange({ thenCents: 50000, nowCents: 0 }), { direction: "down", deltaCents: -50000, percent: -100 });
  assert.deepEqual(describeChange({ thenCents: 50000, nowCents: 50000 }), { direction: "none", deltaCents: 0, percent: 0 });
  assert.deepEqual(describeChange({ thenCents: 0, nowCents: 20000 }), { direction: "up", deltaCents: 20000, percent: null });
  assert.deepEqual(describeChange({ thenCents: -1000, nowCents: 5000 }), { direction: "up", deltaCents: 6000, percent: null }, "from a credit balance");
});

// Balance history series
const seriesCard = (id, balance, currency = "USD") => ({ id, name: id, mask: null, balance, creditLimit: null, currency, minimumPayment: 25, dueDate: null, aprs: [] });
const seriesDay = (cardId, day, cents, source = "rebuilt") => ({ connectionId: "bank", cardId, day, cents, source });
const bank = (cards) => [{ id: "bank", institution: "Bank", cards, fetchedAt: null, error: null }];

test("a card's series is its saved days in the last year, oldest first, ending with today's balance", () => {
  const history = [seriesDay("a", "2026-12-09", 47500), seriesDay("a", "2026-12-08", 40000), seriesDay("a", "2026-12-10", 99999), seriesDay("a", "2025-12-09", 11111), seriesDay("a", "2025-12-10", 22222)];
  const series = balanceSeries(bank([seriesCard("a", 500)]), history, "2026-12-10");
  assert.deepEqual(series.cards["bank/a"], [
    { day: "2025-12-10", cents: 22222 },
    { day: "2026-12-08", cents: 40000 },
    { day: "2026-12-09", cents: 47500 },
    { day: "2026-12-10", cents: 50000 },
  ], "a saved entry for today gives way to the current balance, and days over a year back are left out");
});

test("a card without an earlier day, or without a balance, has an empty series", () => {
  const history = [seriesDay("today-only", "2026-12-10", 100), seriesDay("unknown", "2026-12-09", 100), seriesDay("gone", "2026-12-09", 100)];
  const series = balanceSeries(bank([seriesCard("today-only", 1), seriesCard("unknown", null), seriesCard("new", 5)]), history, "2026-12-10");
  assert.deepEqual(series.cards, { "bank/today-only": [], "bank/unknown": [], "bank/new": [] }, "a disconnected card's history isn't listed");
  assert.equal(series.total, null);
  assert.deepEqual(balanceSeries([], [], "2026-12-10"), { cards: {}, total: null });
});

test("the total series adds USD cards with history from the first day they all have one, carrying balances over gaps", () => {
  const history = [
    seriesDay("daily", "2026-12-05", 10000), seriesDay("daily", "2026-12-06", 11000), seriesDay("daily", "2026-12-07", 12000), seriesDay("daily", "2026-12-08", 13000), seriesDay("daily", "2026-12-09", 14000),
    // Recorded only on the days it was refreshed.
    seriesDay("sparse", "2026-12-06", 500, "recorded"), seriesDay("sparse", "2026-12-09", 700, "recorded"),
    seriesDay("eur", "2026-12-01", 99900),
  ];
  const cards = [seriesCard("daily", 150), seriesCard("sparse", 8), seriesCard("eur", 999, "EUR"), seriesCard("new", 40), seriesCard("unknown", null)];
  const { total } = balanceSeries(bank(cards), history, "2026-12-10");
  assert.deepEqual(total, {
    points: [
      { day: "2026-12-06", cents: 11500 },
      { day: "2026-12-07", cents: 12500 },
      { day: "2026-12-08", cents: 13500 },
      { day: "2026-12-09", cents: 14700 },
      { day: "2026-12-10", cents: 15800 },
    ],
    included: 2, count: 3,
  }, "today's point adds only the charted cards, and the card without history is counted but left out");
});
