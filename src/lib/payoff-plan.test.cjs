const assert = require("node:assert/strict");
const { test } = require("node:test");
const { calculatePlan, addMonths, clampPayment, graceAtStart, monthsUntilTarget, movePayment, parsePayment, paymentAt, payoffModel, positionFor, SLIDER_MAX } = require("./payoff-plan.ts");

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

test("a reported 0% purchase or special APR is planned like any other APR, until the bank reports a different one", () => {
  const zero = model([card("good", 100, 20, 1000), card("Zero", 1000, 0, 2000)], 12);
  assert.deepEqual(order(zero), ["good", "Zero"], "the 0% card is paid last");
  assert.deepEqual(zero.initialPayments[1].rates, [{ type: "purchase_apr", apr: 0, balanceCents: 100000 }]);
  const special = model([{ ...card("Special", 1000, 20, 2000), aprs: [{ percentage: 0, type: "special" }, { percentage: 20, type: "purchase_apr" }] }]);
  assert.deepEqual(special.initialPayments[0].rates, [{ type: "purchase_apr", apr: 20, balanceCents: 100000 }], "without amounts the whole balance uses the purchase APR");
  const split = model([{ ...card("Split", 1000, null, 2000), aprs: [{ percentage: 0, type: "special", balance: 600 }, { percentage: 24, type: "purchase_apr", balance: 400 }] }]);
  assert.deepEqual(split.initialPayments[0].rates.map((rate) => [rate.apr, rate.balanceCents]), [[0, 60000], [24, 40000]], "per-APR amounts keep the 0% part at 0%");
  const noPromoBalance = model([{ ...card("Spent", 100, null, 2000), aprs: [{ percentage: 0, type: "purchase_apr", balance: 0 }, { percentage: 24, type: "cash_apr", balance: 100 }] }], 1);
  assert.equal(noPromoBalance.initialPayments[0].apr, 24, "a 0% rate with no balance on it is left out");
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

test("interest compounds daily from tomorrow and posts at the statement close; a payoff leaves trailing interest", () => {
  // No statement date: the cycle closes at month-end. Nov 17-30 is 14 days:
  // 100000 x ((1 + 0.12/365)^14 - 1) = 461.26, posted Nov 30, so Dec 1 pays 100461 and nothing is left.
  assert.equal(model([card("first", 1000, 12, 2000)], 1).monthlyBudgetCents, 100461);
  // Due on the 15th, interest from Dec 1-14 is still waiting when the balance is paid, and posts Dec 31.
  const fifteenth = { ...card("fifteenth", 1000, 12, 2000), dueDate: "2026-12-15" };
  assert.throws(() => model([fifteenth], 1), /can’t be fully paid off by then: interest that builds up before each card’s last payment posts/);
  // Over 3 months: Dec 15 pays 77879 of 100461, leaving 22582; Dec 31 posts 593; Jan 15 pays 23175;
  // Jan 31 posts 107 of trailing interest; Feb 15 pays it. At 77878 a cent more is left in February.
  const three = model([fifteenth], 3);
  assert.equal(three.monthlyBudgetCents, 77879);
  assert.equal(three.interestCents, 1161);
  assert.equal(three.totalPaidCents, 101161);
  assert.equal(three.estimatedPayoffMonth, "2027-02");
  // A due day of 31 is paid on 28 Feb 2027, the month's last day, before that day's close.
  const short = calculatePlan([{ id: "one", institution: "Bank", cards: [{ ...card("short", 1000, 12, 2000), dueDate: "2026-12-31" }] }], 3, new Date("2027-01-16T12:00:00Z"));
  assert.equal(short.monthlyBudgetCents, 96097);
  assert.equal(short.interestCents, 1444);
});

// A card whose statements close on the 10th and are due on the 5th, from Plaid.
const statementCard = (statement) => ({ ...card("graceful", 1000, 24, 5000), dueDate: "2026-12-05",
  statement: { closedOn: "2026-11-10", balance: 1000, dueOn: "2026-12-05", paidSince: 0, interestCharged: false, ...statement } });

test("a card in its grace period paid in full is charged no interest", () => {
  // The Nov 10 statement charged no interest; paying its $1,000 by Dec 5 keeps grace, so the
  // interest building since Nov 17 is waived at the Dec 10 close.
  const result = model([statementCard({})], 1);
  assert.equal(result.monthlyBudgetCents, 100000);
  assert.equal(result.interestCents, 0);
  assert.equal(result.estimatedPayoffMonth, "2026-12");
});

test("underpaying a statement ends grace; two full payments in a row restore it", () => {
  // Dec 5 pays 50695, so the statement isn't paid in full and grace ends: the Dec 10 close posts
  // 13.90 of interest from Nov 17. Jan 5 pays the rest (first full payment), and Jan 10 posts 8.43
  // of trailing interest. Feb 5 pays that (second in a row), so grace returns and Feb 10 waives the rest.
  const result = model([statementCard({})], 3);
  assert.equal(result.monthlyBudgetCents, 50695);
  assert.equal(result.interestCents, 2233);
  assert.equal(result.totalPaidCents, 102233);
  assert.equal(result.estimatedPayoffMonth, "2027-02");
});

test("grace needs evidence: interest on the last statement, unknown payments, or no statement date mean none", () => {
  // Carrying a balance: the same card whose Nov 10 statement charged interest needs 4 months.
  // Dec 10 posts 14.55, Jan 10 12.48, Feb 10 5.69 of trailing interest, and Mar 10 nothing (grace back).
  const carrying = model([statementCard({ interestCharged: true })], 4);
  assert.equal(carrying.monthlyBudgetCents, 34235);
  assert.equal(carrying.interestCents, 3272);
  for (const statement of [{ interestCharged: true }, { paidSince: null }, { interestCharged: null }, { closedOn: null }]) {
    assert.throws(() => model([statementCard(statement)], 1), /can’t be fully paid off by then/, JSON.stringify(statement));
  }
  assert.throws(() => model([{ ...statementCard({}), statement: null }], 1), /can’t be fully paid off by then/);
});

test("grace at the start follows the latest statement and its due date", () => {
  const now = new Date("2026-11-16T12:00:00Z");
  const statement = { closedOn: "2026-11-10", balance: 1000, dueOn: "2026-12-05", paidSince: 0, interestCharged: false };
  assert.deepEqual(graceAtStart(statement, now), { grace: true, fullInARow: 1, awaitingDue: true, statementOwedCents: 100000 });
  assert.deepEqual(graceAtStart({ ...statement, dueOn: "2026-11-15", paidSince: 1000 }, now), { grace: true, fullInARow: 2, awaitingDue: false, statementOwedCents: 0 }, "paid in full by a past due date");
  assert.deepEqual(graceAtStart({ ...statement, dueOn: "2026-11-15", paidSince: 995.49 }, now), { grace: false, fullInARow: 0, awaitingDue: false, statementOwedCents: 0 }, "$4.51 short");
  assert.deepEqual(graceAtStart({ ...statement, dueOn: "2026-11-15", paidSince: 1000, interestCharged: true }, now), { grace: false, fullInARow: 1, awaitingDue: false, statementOwedCents: 0 }, "the first full payment after carrying");
  assert.equal(graceAtStart(null, now).grace, false);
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

test("the payoff projection starts at today's total and falls to zero in the payoff month", () => {
  const result = payoffModel(connections, now);
  for (const payment of [result.lowestCents, result.goodValueCents ?? result.lowestCents, result.highestCents]) {
    const estimate = result.estimate(payment);
    const projection = result.projection(payment);
    assert.deepEqual(projection[0], { month: "2026-11", cents: 690000 }, "today's balances under the start month");
    assert.equal(projection.at(-1).month, estimate.estimatedPayoffMonth);
    assert.equal(projection.at(-1).cents, 0);
    assert.deepEqual(projection.map((point) => point.month), projection.map((_point, index) => addMonths("2026-11", index)), "one point a month, in order");
    assert.ok(projection.every((point) => Number.isSafeInteger(point.cents) && point.cents >= 0));
    // What was paid is what was owed plus interest.
    assert.equal(estimate.totalPaidCents, 690000 + estimate.interestCents);
  }
  const fast = result.projection(result.highestCents);
  const slow = result.projection(result.lowestCents);
  assert.ok(fast.length < slow.length, "a higher payment finishes sooner");
  assert.ok(fast.slice(1).every((point, index) => point.cents <= slow[index + 1].cents), "and never owes more along the way");
});

test("a projection is one month long when everything is paid in the first month, and rejects payments outside the range", () => {
  const single = payoffModel([{ id: "one", institution: "Bank", cards: [card("only", 20, 0, 1000)] }], now);
  assert.deepEqual(single.projection(single.highestCents), [{ month: "2026-11", cents: 2000 }, { month: "2026-12", cents: 0 }]);
  const result = payoffModel(connections, now);
  for (const payment of [result.lowestCents - 100, result.highestCents + 100, 1.5, NaN]) assert.throws(() => result.projection(payment), /within the range/);
});

const slider = (cards) => payoffModel([{ id: "one", institution: "Bank", cards }], now);

test("a monthly payment gives a payoff month and interest; paying more is never later or costlier", () => {
  // Same cards as the hand-worked Avalanche example: 10063 a month finishes in January with 125 of interest.
  const low = { ...card("low", 100, 6, 1000), minimumPayment: 10 };
  const high = { ...card("high", 100, 12, 1000), minimumPayment: 10 };
  const result = slider([low, high]).estimate(10063);
  assert.deepEqual([result.estimatedPayoffMonth, result.interestCents, result.totalPaidCents], ["2027-01", 125, 20125]);
  assert.equal(result.targetMonth, "2027-01");
  assert.deepEqual(result, model([low, high], 2));
  const sweep = payoffModel(connections, now);
  let previous = sweep.estimate(sweep.lowestCents);
  for (let cents = sweep.lowestCents; cents <= sweep.highestCents; cents += 2500) {
    const next = sweep.estimate(cents);
    assert.equal(next.monthlyBudgetCents, cents);
    assert.ok(next.estimatedPayoffMonth <= previous.estimatedPayoffMonth && next.interestCents <= previous.interestCents);
    previous = next;
  }
});

test("payments run from the minimums to where paying more stops helping, in whole dollars", () => {
  const { lowestCents, highestCents, earliestMonth, latestMonth, estimate } = slider([{ ...card("a", 1000, 20, 2000), minimumPayment: 30.4 }, { ...card("b", 500, 10, 2000), minimumPayment: 20.1 }]);
  assert.equal(lowestCents, 5100, "5050 of minimums rounds up");
  assert.equal(highestCents % 100, 0);
  assert.equal(estimate(lowestCents).estimatedPayoffMonth, latestMonth);
  assert.equal(estimate(highestCents).estimatedPayoffMonth, earliestMonth);
  assert.ok(highestCents >= 150000, "reaches the full balance");
  assert.ok(estimate(highestCents - 100).interestCents > estimate(highestCents).interestCents, "a dollar less costs more interest");
  assert.ok(earliestMonth < latestMonth);
  for (const cents of [lowestCents - 1, highestCents + 1, 0, -1, 6000.5, NaN, Infinity, "6000"]) assert.throws(() => estimate(cents), /Choose a monthly payment/);
  assert.equal(estimate(6050).monthlyBudgetCents, 6050, "plans saved to the cent before still calculate");
});

test("minimums that never clear the debt start the range at the least payment that does", () => {
  for (const minimumPayment of [0, 10]) {
    // Interest is nearly 25 a month once the first payment lands, so 24 a month never clears it.
    const debt = { ...card("slow", 1000, 30, 2000), minimumPayment };
    const result = slider([debt]);
    const exact = model([debt], 1200).monthlyBudgetCents;
    assert.ok(exact > 2400 && exact <= 2500, String(exact));
    assert.equal(result.lowestCents, 2500);
    assert.ok(monthsUntilTarget(result.latestMonth, now) <= 1200);
  }
});

test("a picked month gives the lowest whole-dollar payment that finishes in it, and back", () => {
  const result = payoffModel(connections, now);
  let reachable = 0;
  for (let month = result.earliestMonth; month <= result.latestMonth; month = addMonths(month, 1)) {
    const payment = result.paymentFor(month);
    if (payment === null) continue;
    reachable++;
    assert.equal(payment % 100, 0);
    assert.equal(result.estimate(payment).estimatedPayoffMonth, month);
    if (payment > result.lowestCents) assert.ok(result.estimate(payment - 100).estimatedPayoffMonth > month);
    const exact = calculatePlan(connections, monthsUntilTarget(month, now), now).monthlyBudgetCents;
    assert.equal(payment, Math.max(result.lowestCents, Math.ceil(exact / 100) * 100));
  }
  assert.ok(reachable > 12);
  assert.equal(result.paymentFor(result.latestMonth), result.lowestCents);
  assert.ok(result.paymentFor(result.earliestMonth) <= result.highestCents);
});

test("months no payment can finish in are unavailable", () => {
  const result = payoffModel(connections, now);
  for (const month of [addMonths(result.earliestMonth, -1), addMonths(result.latestMonth, 1), "2026-11", "2020-01", "2027-13", ""]) assert.equal(result.paymentFor(month), null);
  // A minimum of 60 on 100 leaves only whole-dollar payments that finish in one or two months.
  const small = slider([{ ...card("small", 100, 1, 2000), minimumPayment: 60 }]);
  assert.deepEqual([small.lowestCents, small.latestMonth, small.paymentFor("2027-02")], [6000, "2027-01", null]);
});

test("a 0% card costs no interest at any payment, and a tiny debt has a single payment", () => {
  const free = slider([card("free", 1000, 0, 2000)]);
  assert.deepEqual([free.lowestCents, free.highestCents, free.earliestMonth], [2500, 100000, "2026-12"]);
  assert.equal(free.estimate(free.lowestCents).interestCents, 0);
  const tiny = slider([{ ...card("tiny", 0.01, 1, 100), minimumPayment: 0 }]);
  assert.deepEqual([tiny.lowestCents, tiny.highestCents], [100, 100]);
  assert.equal(positionFor(100, tiny), 0);
  assert.throws(() => slider([]), /no debt/);
  assert.throws(() => slider([{ ...card("bad", 100, 20, 1000), minimumPayment: null }]), /minimum payment missing/);
});

test("slider positions give lower payments more room, stop at round amounts, and reach both ends", () => {
  const range = { lowestCents: 37000, highestCents: 1240000 };
  assert.deepEqual([paymentAt(0, range), paymentAt(SLIDER_MAX, range)], [37000, 1240000]);
  assert.deepEqual([paymentAt(-5, range), paymentAt(SLIDER_MAX + 5, range)], [37000, 1240000]);
  assert.deepEqual([positionFor(37000, range), positionFor(1240000, range)], [0, SLIDER_MAX]);
  assert.ok(paymentAt(SLIDER_MAX / 2, range) < 250000, "half the track covers the lower fifth of payments");
  let previous = 0;
  for (let position = 1; position < SLIDER_MAX; position++) {
    const cents = paymentAt(position, range);
    assert.ok(cents >= previous);
    assert.equal(cents % (cents < 100000 ? 500 : cents < 500000 ? 1000 : 5000), 0);
    assert.equal(paymentAt(positionFor(cents, range), range), cents, "a stop stays put");
    previous = cents;
  }
});

test("keys move to the next round amount and stay in range", () => {
  const range = { lowestCents: 37300, highestCents: 1240000 };
  assert.deepEqual([movePayment(37300, 1, range), movePayment(37500, 1, range), movePayment(50200, -1, range)], [37500, 38000, 50000]);
  assert.deepEqual([movePayment(100000, 1, range), movePayment(100000, -1, range)], [101000, 99500]);
  assert.deepEqual([movePayment(37500, -1, range), movePayment(37300, -1, range), movePayment(1240000, 1, range)], [37300, 37300, 1240000]);
  assert.equal(movePayment(50000, 10, range), 55000);
  assert.deepEqual([clampPayment(1, range), clampPayment(50000, range), clampPayment(2000000, range)], [37300, 50000, 1240000]);
});

test("typed payments round up to whole dollars; anything else is refused", () => {
  assert.deepEqual(["437", "$1,250", " 437.20 ", "437.", "0"].map(parsePayment), [43700, 125000, 43800, 43700, 0]);
  for (const text of ["", "abc", "-5", "1e3", "4.3.7", "$", "1234567890123"]) assert.equal(parsePayment(text), null);
});

test("the good value payment is twice a month's interest, at a slider stop", () => {
  // 5000 at 24% is 100 a month and 1200 at 12% is 12, so 224 rounds up to 225.
  const two = slider([card("a", 5000, 24, 9000), card("b", 1200, 12, 9000)]);
  assert.equal(two.goodValueCents, 22500);
  assert.equal(slider([card("exact", 5000, 24, 9000)]).goodValueCents, 20000, "an amount already at a stop stays");
  assert.equal(slider([{ ...card("big", 60100, 24, 90000), minimumPayment: 1250 }]).goodValueCents, 241000, "2404 rounds up to the $10 stop");
  for (const result of [two, slider([{ ...card("big", 60100, 24, 90000), minimumPayment: 1250 }])]) {
    assert.equal(paymentAt(positionFor(result.goodValueCents, result), result), result.goodValueCents, "dragging can land on it");
    assert.equal(result.estimate(result.goodValueCents).monthlyBudgetCents, result.goodValueCents);
  }
  // Each rate balance counts at its own APR: 1000 at 12% is 10 and 1000 at 24% is 20.
  const split = { ...card("split", 2000, null, 9000), aprs: [{ percentage: 12, type: "purchase_apr", balance: 1000 }, { percentage: 24, type: "cash_apr", balance: 1000 }] };
  assert.equal(slider([split]).goodValueCents, 6000);
});

test("there's no good value payment when the lowest payment already reaches it, or past the highest", () => {
  assert.equal(slider([card("free", 1000, 0, 2000)]).goodValueCents, null);
  assert.equal(slider([{ ...card("low", 8000, 12, 9000), minimumPayment: 160 }]).goodValueCents, null, "twice the 80 of interest is the minimum itself");
  assert.equal(slider([{ ...card("just", 8000, 12, 9000), minimumPayment: 159 }]).goodValueCents, 16000);
  assert.equal(slider([{ ...card("tiny", 0.01, 30, 100), minimumPayment: 0 }]).goodValueCents, null);
  const steep = slider([{ ...card("steep", 100, 1000, 2000), minimumPayment: 0 }]);
  assert.ok(steep.goodValueCents === null || steep.goodValueCents < steep.highestCents);
});

test("the slider favors payments where an extra dollar matters, at any debt size", () => {
  const percent = (cents, range) => Math.round(positionFor(cents, range) / SLIDER_MAX * 100);
  const range = { lowestCents: 17600, highestCents: 611200 };
  assert.deepEqual([30000, 72000, 100000].map((cents) => percent(cents, range)), [43, 78, 85]);
  for (const scale of [0.25, 1, 10]) {
    const scaled = { lowestCents: 17600 * scale, highestCents: 611200 * scale };
    assert.equal(percent(30000 * scale, scaled), 43);
    assert.equal(percent(35200 * scale, scaled), 51, "twice the lowest payment is about halfway");
  }
  // A narrow range is close to evenly spaced.
  assert.equal(percent(10500, { lowestCents: 10000, highestCents: 11000 }), 52);
  // The same $100 takes less of the track the higher it is.
  const widths = [20000, 50000, 100000, 300000].map((cents) => positionFor(cents + 10000, range) - positionFor(cents, range));
  for (let i = 1; i < widths.length; i++) assert.ok(widths[i] < widths[i - 1]);
});
