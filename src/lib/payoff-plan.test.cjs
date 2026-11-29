const assert = require("node:assert/strict");
const { test } = require("node:test");
const { calculatePlan, addMonths, monthsUntilTarget } = require("./payoff-plan.ts");

const card = (id, balance, apr, limit) => ({ id, name: id, mask: null, balance, creditLimit: limit, currency: "USD", minimumPayment: 25, dueDate: null, aprs: apr === null ? [] : [{ percentage: apr, type: "purchase_apr" }] });
const connections = [{ id: "one", institution: "One", cards: [card("large", 4000, 25, 10000), card("small", 900, 15, 1000)] }, { id: "two", institution: "Two", cards: [card("middle", 2000, 30, 5000)] }];

const now = new Date("2026-11-16T12:00:00Z");
const model = (cards, duration = 12) => calculatePlan([{ id: "one", institution: "Bank", cards }], duration, now);
const order = (plan) => plan.initialPayments.map((payment) => payment.cardId);

test("Avalanche orders debts across institutions by highest APR without mutating source order", () => {
  assert.deepEqual(order(calculatePlan(connections, 12, now)), ["middle", "large", "small"]);
  assert.equal(connections[0].cards[0].id, "large", "does not mutate source order");
});

test("equal APRs preserve source order regardless of balance or credit limit", () => {
  const cards = [card("tie1", 100, 20, null), card("highest", 300, 30, 200), card("tie2", 50, 20, 100), card("tie3", 1000, 20, 0)];
  assert.deepEqual(order(model(cards)), ["highest", "tie1", "tie2", "tie3"]);
});

test("without per-rate amounts the whole balance uses the purchase APR; a 0% cash APR is valid", () => {
  const split = card("split", 100, 5, 1000);
  split.aprs.push({ percentage: 29, type: "cash_apr" });
  const result = model([{ ...card("zeroCash", 100, null, 1000), aprs: [{ percentage: 0, type: "cash_apr" }] }, card("low", 100, 4, 1000), split]);
  assert.deepEqual(order(result), ["split", "low", "zeroCash"]);
  assert.deepEqual(result.initialPayments.map((payment) => payment.apr), [5, 4, 0]);
  assert.deepEqual(result.initialPayments[0].rates, [{ type: "purchase_apr", apr: 5, balanceCents: 10000 }]);
});

test("duration accepts whole months from 1 to 1200 and rejects anything else", () => {
  const debt = card("debt", 100, 10, 1000);
  for (const duration of [1, 12, 1200]) assert.equal(model([debt], duration).targetMonth, addMonths("2026-11", duration));
  for (const duration of [0, -1, 1.5, 1201, Infinity, NaN, "12"]) assert.throws(() => model([debt], duration), /timeframe/);
});

test("a 0% purchase or special APR holds the estimate and names the card; a 0% cash APR doesn't", () => {
  assert.throws(() => model([card("good", 100, 20, 1000), card("Zero", 1000, 0, 2000)], 12), /Zero \(Bank\): has a 0% promo rate, and its statement is needed/);
  assert.throws(() => model([{ ...card("Special", 1000, 20, 2000), aprs: [{ percentage: 0, type: "special" }, { percentage: 20, type: "purchase_apr" }] }]), /Special \(Bank\): has a 0% promo/);
  const noPromoBalance = model([{ ...card("Spent", 100, null, 2000), aprs: [{ percentage: 0, type: "purchase_apr", balance: 0 }, { percentage: 24, type: "cash_apr", balance: 100 }] }], 1);
  assert.equal(noPromoBalance.initialPayments[0].apr, 24, "a 0% rate with no balance on it doesn't hold the estimate");
  const result = model([{ ...card("zero", 1000, null, 2000), aprs: [{ percentage: 0, type: "cash_apr" }], minimumPayment: 0 }], 12);
  assert.equal(result.monthlyBudgetCents, 8334);
  assert.equal(result.totalPaidCents, 100000);
  assert.equal(result.interestCents, 0);
  assert.equal(result.targetMonth, "2027-11");
  assert.equal(result.estimatedPayoffMonth, "2027-11");
  assert.equal(result.method, "avalanche");
});

test("interest-bearing single-card result agrees with daily-compounding amortization and cent rounding", () => {
  const result = model([card("apr", 1000, 12, 2000)], 12);
  // Payments on the 1st, Dec 2026 to Nov 2027. Interest compounds daily at 12% / 365: 14 days
  // from Nov 17 to the first payment, then each month's days until the next payment.
  const growth = (days) => Math.pow(1 + 0.12 / 365, days);
  const periods = [31, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31]; // Dec .. Oct
  let discount = 1, factor = 1;
  for (let i = periods.length - 1; i >= 0; i--) { factor *= growth(periods[i]); discount += factor; }
  const analyticalCents = 100000 * growth(14) * factor / discount;
  assert.ok(Math.abs(result.monthlyBudgetCents - analyticalCents) <= 2, `${result.monthlyBudgetCents} vs ${analyticalCents}`);
  assert.equal(result.totalPaidCents, 100000 + result.interestCents);
  assert.ok(result.interestCents > 0);
});

test("one-month interest compounds daily from tomorrow until the due day", () => {
  // Nov 17-30: 14 days. 100000 x ((1 + 0.12/365)^14 - 1) = 461.26 cents.
  assert.equal(model([card("first", 1000, 12, 2000)], 1).monthlyBudgetCents, 100461);
  // Due on the 15th: 14 November days + 14 December days. 100000 x ((1 + 0.12/365)^28 - 1) = 924.65.
  const fifteenth = model([{ ...card("fifteenth", 1000, 12, 2000), dueDate: "2026-12-15" }], 1);
  assert.equal(fifteenth.monthlyBudgetCents, 100925);
  assert.equal(fifteenth.interestCents, 925);
  // A due day of 31 is paid on 28 Feb 2027: Jan 17-31 plus Feb 1-27 is 42 days, 1390.17 cents.
  const short = calculatePlan([{ id: "one", institution: "Bank", cards: [{ ...card("short", 1000, 12, 2000), dueDate: "2026-12-31" }] }], 1, new Date("2027-01-16T12:00:00Z"));
  assert.equal(short.monthlyBudgetCents, 101390);
});

test("Avalanche reserves other minimums, targets highest APR, and rolls freed money over", () => {
  const low = { ...card("low", 100, 6, 1000), minimumPayment: 10 };
  const high = { ...card("high", 100, 12, 1000), minimumPayment: 10 };
  const result = model([low, high], 2);
  // Nov interest: high 46.13 -> 46, low 23.04 -> 23. Dec 1: minimums 1000 each, extra 8063 to high,
  // leaving high 983 and low 9023. Dec interest: high 10.07 -> 10, low 46.09 -> 46. Jan 1: 993 + 9069
  // = 10062 fits 10063; at 10062, high's 984 + 10 makes 10063, which doesn't.
  assert.equal(result.monthlyBudgetCents, 10063);
  assert.deepEqual(result.initialPayments.map((p) => [p.cardId, p.paymentCents]), [["high", 9063], ["low", 1000]]);
  assert.equal(result.interestCents, 125);
  assert.equal(result.totalPaidCents, 20125);
  assert.equal(result.initialPayments.reduce((sum, p) => sum + p.paymentCents, 0), result.monthlyBudgetCents);
});

test("minimum floor can pay debt off before the target; minimums cap at remaining balance", () => {
  const result = model([ { ...card("floor", 100, 1, 2000), minimumPayment: 60 } ], 12);
  // Nov interest 3.84 -> 4; Dec 1 pays 6000, leaving 4004; Dec interest 3.40 -> 3; Jan 1 pays 4007.
  assert.equal(result.monthlyBudgetCents, 6000);
  assert.equal(result.estimatedPayoffMonth, "2027-01");
  assert.equal(result.totalPaidCents, 10007);
  // 500 cents plus 0.19 cents of interest rounds to 500.
  const capped = model([{ ...card("cap", 5, 1, 100), minimumPayment: 25 }], 1);
  assert.equal(capped.monthlyBudgetCents, 500);
});

test("one-month plan charges the purchase APR when per-rate amounts are missing or don't add up", () => {
  const debt = card("multi", 100, 12, 2000);
  debt.aprs.push({ percentage: 24, type: "cash_apr" });
  // 10000 x ((1 + 0.12/365)^14 - 1) = 46.13 cents.
  const result = model([debt], 1);
  assert.equal(result.monthlyBudgetCents, 10046);
  assert.equal(result.interestCents, 46);
  assert.equal(result.initialPayments[0].apr, 12);
  const mismatched = model([{ ...debt, aprs: [{ percentage: 12, type: "purchase_apr", balance: 60 }, { percentage: 24, type: "cash_apr", balance: 39.98 }] }], 1);
  assert.equal(mismatched.monthlyBudgetCents, 10046, "amounts two cents short of the balance aren't used");
  assert.throws(() => model([{ ...debt, aprs: [{ percentage: 12, type: "balance_transfer_apr" }, { percentage: 24, type: "cash_apr" }] }], 1), /can’t be matched to one of its APRs/);
});

test("per-rate amounts that add up split the balance, each charged its own APR", () => {
  // Purchases 6000 at 12%: 27.68 -> 28 cents. Cash 4000 at 24%: 36.98 -> 37 cents.
  const result = model([{ ...card("split", 100, null, 2000), aprs: [{ percentage: 12, type: "purchase_apr", balance: 60 }, { percentage: 24, type: "cash_apr", balance: 40.004 }] }], 1);
  assert.equal(result.monthlyBudgetCents, 10065);
  assert.equal(result.initialPayments[0].apr, 24);
  assert.deepEqual(result.initialPayments[0].rates, [{ type: "purchase_apr", apr: 12, balanceCents: 6000 }, { type: "cash_apr", apr: 24, balanceCents: 4000 }]);
});

test("each card's minimum pays its lowest-APR rate balance first; the rest pays the highest", () => {
  // Purchases 5000 at 12% and cash 5000 at 24%, minimum 1000. Nov interest 23 and 46. Dec 1: the
  // minimum takes purchases to 4023 and the extra 4065 takes cash to 981. Dec interest: 41.20 -> 41
  // and 20.19 -> 20, so Jan 1 owes 4064 + 1001 = 5065. At 5064, cash keeps 982 and Jan owes 5066.
  const result = model([{ ...card("issuer", 100, null, 2000), aprs: [{ percentage: 12, type: "purchase_apr", balance: 50 }, { percentage: 24, type: "cash_apr", balance: 50 }], minimumPayment: 10 }], 2);
  assert.equal(result.monthlyBudgetCents, 5065);
  assert.equal(result.interestCents, 130);
  assert.equal(result.totalPaidCents, 10130);
});

test("a card with no reported APR uses its derived APR", () => {
  const derived = { ...card("derived", 1000, null, 2000), derivedApr: { percentage: 12, cycleEnds: ["2026-11-05", "2026-10-05"], matchesPlaid: null } };
  const result = model([derived], 1);
  assert.equal(result.monthlyBudgetCents, 100461);
  assert.deepEqual(result.initialPayments[0].rates, [{ type: "derived_apr", apr: 12, balanceCents: 100000 }]);
  assert.throws(() => model([{ ...derived, derivedApr: null }], 1), /APR not reported, and it couldn’t be worked out from interest charges/);
});

test("complete estimates reject missing or invalid inputs rather than omit positive debt", () => {
  const good = card("good", 100, 20, 1000);
  for (const change of [{ balance: null }, { balance: NaN }, { currency: "EUR" }, { minimumPayment: null }, { minimumPayment: -1 }, { aprs: [] }, { aprs: [{ percentage: NaN }] }, { aprs: [{ percentage: -1 }] }, { aprs: [{ percentage: 1001 }] }, { balance: 1e15 }]) {
    assert.throws(() => model([good, { ...good, id: "bad", ...change }], 12));
  }
  assert.throws(() => calculatePlan([{ id: "x", institution: "Bank", cards: [], error: "failed" }], 12), /unavailable/);
  assert.throws(() => model([], 12), /no debt/);
  assert.throws(() => model([good], 0), /timeframe/);
  assert.equal(model([good, { ...good, balance: -10, aprs: [], minimumPayment: null }], 12).initialPayments.length, 1);
});

test("long horizons, tiny balances, and calendar year boundaries remain bounded", () => {
  assert.equal(model([{ ...card("tiny", 0.01, 1, 100), minimumPayment: 0 }], 1200).monthlyBudgetCents, 1);
  assert.equal(addMonths("2026-12", 1), "2027-01");
  assert.equal(addMonths("2026-11", 1200), "2126-11");
  const debt = card("long", 1000, 30, 2000);
  const short = model([debt], 12);
  const long = model([debt], 36);
  assert.ok(long.monthlyBudgetCents < short.monthlyBudgetCents);
  assert.ok(long.interestCents > short.interestCents);
});


test("target month validation handles year boundaries, UTC, and supported limits", () => {
  const date = new Date("2026-11-30T23:59:59Z");
  assert.equal(monthsUntilTarget("2027-11", date), 12);
  assert.equal(monthsUntilTarget("2026-12", date), 1);
  assert.equal(monthsUntilTarget("2027-01", date), 2);
  assert.equal(monthsUntilTarget("2126-11", date), 1200);
  for (const target of ["2026-11", "2026-10", "2126-12", "2027-00", "2027-13", "2027-1", "2027-01-01", "November 2027", " 2027-11", "", null, 202711]) assert.equal(monthsUntilTarget(target, date), null);
  const boundary = new Date("2026-12-31T23:30:00-05:00");
  assert.equal(monthsUntilTarget("2027-01", boundary), null);
  assert.equal(monthsUntilTarget("2027-02", boundary), 1);
  const duration = monthsUntilTarget("2027-11", date);
  assert.equal(calculatePlan(connections, duration, date).targetMonth, "2027-11");
});
