const assert = require("node:assert/strict");
const { test } = require("node:test");
const { registerHooks } = require("node:module");
const { pathToFileURL } = require("node:url");
const path = require("node:path");

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) return nextResolve(pathToFileURL(path.join(__dirname, "..", specifier.slice(2)) + ".ts").href, context);
    return nextResolve(specifier, context);
  },
});
const { lastDayOf, milestones, paceMonths, paceStatus, paceView, plannedInterestLeft, slipStart, toleranceCents } = require("./pace.ts");
const { addMonths, catchUpPayment, payoffModel } = require("./payoff-plan.ts");
hooks.deregister();

const card = (id, balance, currency = "USD") => ({ id, name: `Card ${id}`, mask: null, balance, creditLimit: 5000, currency, minimumPayment: 25, dueDate: null, aprs: [{ percentage: 24, type: "purchase_apr" }] });
const connections = [{ id: "bank", institution: "Bank", cards: [card("a", 1000), card("b", 1000)] }];
// A plan saved on 16 November 2026 at $200 a month: $2,000 owed, first payment in December.
const savedOn = new Date("2026-11-16T12:00:00Z");
const model = payoffModel(connections, savedOn);
const plan = { ...model.estimate(20000), sourceFingerprint: "set", projection: model.savedProjection(20000),
  journey: { startedOn: "2026-11-16", startingTotalCents: 200000, cards: ["bank/a", "bank/b"] } };
const planned = (month) => plan.projection.find((point) => point.month === month).cents;
const day = (cardId, date, cents, source = "rebuilt") => ({ connectionId: "bank", cardId, day: date, cents, source });
// Both cards' balances on a month's last day, adding up to `total`.
const monthEnd = (month, total, source) => [day("a", lastDayOf(month), Math.floor(total / 2), source), day("b", lastDayOf(month), Math.ceil(total / 2), source)];

test("on pace means within 5% of one monthly payment, with no minimum band", () => {
  assert.equal(toleranceCents(20000), 1000);
  assert.equal(toleranceCents(10000), 500, "a $100 payment allows $5");
  assert.equal(paceStatus(101000, 100000, 20000), "on_pace", "exactly 5% over is still on pace");
  assert.equal(paceStatus(101001, 100000, 20000), "behind");
  assert.equal(paceStatus(99000, 100000, 20000), "on_pace", "exactly 5% under is still on pace");
  assert.equal(paceStatus(98999, 100000, 20000), "ahead");
  assert.equal(paceStatus(100000, 100000, 20000), "on_pace");
});

test("the last day of a month, leap years included", () => {
  assert.equal(lastDayOf("2026-12"), "2026-12-31");
  assert.equal(lastDayOf("2027-02"), "2027-02-28");
  assert.equal(lastDayOf("2028-02"), "2028-02-29");
});

test("the saved projection keeps each month's total owed and the interest posted so far", () => {
  assert.deepEqual(plan.projection[0], { month: "2026-11", cents: 200000, interestCents: 0 });
  assert.equal(plan.projection.at(-1).month, plan.estimatedPayoffMonth);
  assert.equal(plan.projection.at(-1).cents, 0);
  assert.equal(plan.projection.at(-1).interestCents, plan.interestCents);
  assert.deepEqual(plan.projection.map(({ month, cents }) => ({ month, cents })), model.projection(20000), "the same figures the chart draws");
  assert.ok(plan.projection.every((point, index, all) => index === 0 || point.interestCents >= all[index - 1].interestCents));
});

test("pace is checked for each month that has ended, starting with the first payment month", () => {
  assert.deepEqual(paceMonths(plan, connections, [], "2026-11-30"), [], "nothing to check in the month the plan was saved");
  assert.deepEqual(paceMonths(plan, connections, [], "2026-12-31"), [], "the first payment month hasn't ended yet");
  const history = [...monthEnd("2026-12", planned("2026-12")), ...monthEnd("2027-01", planned("2027-01") + 5000), ...monthEnd("2027-02", planned("2027-02") - 5000)];
  assert.deepEqual(paceMonths(plan, connections, history, "2027-03-01"), [
    { month: "2026-12", plannedCents: planned("2026-12"), status: "on_pace", owedCents: planned("2026-12"), missing: 0 },
    { month: "2027-01", plannedCents: planned("2027-01"), status: "behind", owedCents: planned("2027-01") + 5000, missing: 0 },
    { month: "2027-02", plannedCents: planned("2027-02"), status: "ahead", owedCents: planned("2027-02") - 5000, missing: 0 },
  ]);
  assert.deepEqual(paceMonths({ ...plan, projection: undefined }, connections, history, "2027-03-01"), [], "a plan saved before pace existed has none");
});

test("a month has no pace when any card has no balance for its last day", () => {
  const history = [day("a", "2026-12-31", 90000)];
  assert.deepEqual(paceMonths(plan, connections, history, "2027-01-02"), [{ month: "2026-12", plannedCents: planned("2026-12"), status: null, owedCents: null, missing: 1 }]);
  // A recorded balance up to 3 days before the month's end still counts; an older one doesn't.
  const recorded = (date) => [day("a", "2026-12-31", 90000), day("b", date, 90000, "recorded")];
  assert.equal(paceMonths(plan, connections, recorded("2026-12-28"), "2027-01-02")[0].owedCents, 180000);
  assert.equal(paceMonths(plan, connections, recorded("2026-12-27"), "2027-01-02")[0].status, null);
  assert.equal(paceMonths(plan, connections, [day("a", "2026-12-31", 90000), day("b", "2026-12-20", 90000)], "2027-01-02")[0].status, null, "a rebuilt day must be the exact day");
});

test("only USD cards are counted, and a credit balance counts as nothing owed", () => {
  const mixed = [{ ...connections[0], cards: [...connections[0].cards, card("eur", 0, "EUR"), card("c", 0)] }];
  const history = [...monthEnd("2026-12", 180000), day("c", "2026-12-31", -5000)];
  assert.equal(paceMonths(plan, mixed, history, "2027-01-02")[0].owedCents, 180000);
});

test("after the planned payoff month the plan has nothing owed", () => {
  const next = addMonths(plan.estimatedPayoffMonth, 1);
  const checks = paceMonths(plan, connections, monthEnd(next, 30000), `${addMonths(next, 1)}-01`);
  assert.deepEqual(checks.at(-1), { month: next, plannedCents: 0, status: "behind", owedCents: 30000, missing: 0 });
});

test("a slip starts at the first month of the newest run of months behind", () => {
  const check = (month, status) => ({ month, plannedCents: 0, status, owedCents: status ? 0 : null, missing: status ? 0 : 1 });
  assert.equal(slipStart([]), null);
  assert.equal(slipStart([check("2027-01", "on_pace")]), null);
  assert.equal(slipStart([check("2027-01", "behind")]), "2027-01");
  assert.equal(slipStart([check("2027-01", "behind"), check("2027-02", "behind"), check("2027-03", "behind")]), "2027-01", "still the same slip");
  assert.equal(slipStart([check("2027-01", "behind"), check("2027-02", "on_pace"), check("2027-03", "behind")]), "2027-03", "back on pace ends a slip");
  assert.equal(slipStart([check("2027-01", "behind"), check("2027-02", "ahead"), check("2027-03", "behind")]), "2027-03");
  assert.equal(slipStart([check("2027-01", "behind"), check("2027-02", null), check("2027-03", "behind")]), "2027-01", "an unchecked month doesn't end a slip");
  assert.equal(slipStart([check("2027-01", "behind"), check("2027-02", null)]), null, "no slip is reported for a month that couldn't be checked");
  assert.equal(slipStart([check("2027-01", null), check("2027-02", "behind")]), "2027-02");
});

test("milestones are reached once, in the first month end they are true", () => {
  const journey = plan.journey;
  assert.deepEqual(milestones(journey, connections, [], "2027-06-01"), [], "no balances, no milestones");
  const history = [
    ...monthEnd("2026-11", 200000),
    day("a", "2026-12-31", 0), day("b", "2026-12-31", 150000),   // card a paid off; down a quarter
    day("a", "2027-01-31", 40000), day("b", "2027-01-31", 150000), // back up: nothing is taken away
    day("a", "2027-02-28", 0), day("b", "2027-02-28", 100000),   // down by half
    day("a", "2027-03-31", 0),                                    // card b missing: month skipped
    day("a", "2027-04-30", 0), day("b", "2027-04-30", 0),        // everything paid off
  ];
  assert.deepEqual(milestones(journey, connections, history, "2026-12-31"), [], "judged only once a month has ended");
  assert.deepEqual(milestones(journey, connections, history, "2027-01-01"), [
    { key: "card:bank/a", month: "2026-12", kind: "card", cardName: "Card a" },
    { key: "share:25", month: "2026-12", kind: "share", paidOff: 25 },
  ]);
  assert.deepEqual(milestones(journey, connections, history, "2027-04-15").map(({ key, month }) => `${key} ${month}`),
    ["card:bank/a 2026-12", "share:25 2026-12", "share:50 2027-02"], "a month missing a card's balance reaches nothing");
  assert.deepEqual(milestones(journey, connections, history, "2027-05-01").map(({ key, month }) => `${key} ${month}`),
    ["card:bank/a 2026-12", "share:25 2026-12", "share:50 2027-02", "card:bank/b 2027-04", "share:75 2027-04", "debt_free 2027-04"]);
  const onlyA = { ...journey, cards: ["bank/a"] };
  assert.equal(milestones(onlyA, connections, history, "2027-05-01").some((milestone) => milestone.key === "card:bank/b"), false, "a card that owed nothing at the start can't be paid off");
});

test("the pace view is untracked without a frozen projection and paused when the plan is out of date", () => {
  const empty = { toleranceCents: 0, months: [], next: null, milestones: [] };
  assert.deepEqual(paceView(null, false, connections, [], "2027-01-02"), { state: "untracked", ...empty });
  assert.deepEqual(paceView({ ...plan, projection: undefined, journey: undefined }, false, connections, [], "2027-01-02"), { state: "untracked", ...empty });
  assert.deepEqual(paceView(plan, true, connections, monthEnd("2026-12", 0), "2027-01-02"), { state: "paused", ...empty }, "nothing is compared while paused");
  const view = paceView(plan, false, connections, monthEnd("2026-12", planned("2026-12")), "2027-01-02");
  assert.equal(view.state, "tracked");
  assert.equal(view.toleranceCents, 1000);
  assert.equal(view.months.length, 1);
  assert.deepEqual(view.next, { month: "2027-01", plannedCents: planned("2027-01") });
  assert.deepEqual(paceView(plan, false, connections, [], "2026-11-20").next, { month: "2026-12", plannedCents: planned("2026-12") }, "in the month it was saved, the next check is the first payment month's");
  assert.equal(paceView(plan, false, connections, [], "2035-01-01").next, null, "nothing is planned after the payoff month");
});

test("the interest a saved plan still had ahead falls from its total to zero", () => {
  assert.equal(plannedInterestLeft({ ...plan, projection: undefined }, "2027-01-15"), null);
  assert.equal(plannedInterestLeft(plan, "2026-10-01"), plan.interestCents);
  assert.equal(plannedInterestLeft(plan, `${plan.estimatedPayoffMonth}-28`) >= 0, true);
  assert.equal(plannedInterestLeft(plan, "2040-01-01"), 0);
  const before = plan.interestCents - plan.projection[1].interestCents;
  const after = plan.interestCents - plan.projection[2].interestCents;
  const middle = plannedInterestLeft(plan, "2027-01-15");
  assert.ok(middle <= before && middle >= after, "between the month ends on either side");
  assert.equal(plannedInterestLeft(plan, "2027-01-31"), after);
});

test("the catch-up payment is the lowest that still reaches the planned payoff month", () => {
  // Three months on, $300 more is owed than planned.
  const later = new Date("2027-02-10T12:00:00Z");
  const owed = planned("2027-01") + 30000;
  const behind = [{ id: "bank", institution: "Bank", cards: [card("a", owed / 200), card("b", owed / 200)] }];
  const now = payoffModel(behind, later);
  assert.ok(now.estimate(20000).estimatedPayoffMonth > plan.estimatedPayoffMonth, "at the same payment the payoff month is later");
  const catchUp = catchUpPayment(now, plan.estimatedPayoffMonth);
  assert.equal(catchUp.reachable, true);
  assert.equal(catchUp.month, plan.estimatedPayoffMonth);
  assert.ok(catchUp.cents > 20000);
  assert.equal(catchUp.cents % 100, 0, "a whole-dollar payment");
  assert.equal(now.estimate(catchUp.cents).estimatedPayoffMonth, plan.estimatedPayoffMonth);
  assert.ok(now.estimate(catchUp.cents - 100).estimatedPayoffMonth > plan.estimatedPayoffMonth, "a dollar less finishes later");
  // A planned month that has passed, or is too soon for any payment, can't be reached.
  assert.deepEqual(catchUpPayment(now, "2027-02"), { cents: now.highestCents, month: now.earliestMonth, reachable: false });
  // A planned month later than the lowest payment's finishes at the lowest payment.
  assert.deepEqual(catchUpPayment(now, "2099-01"), { cents: now.lowestCents, month: now.latestMonth, reachable: true });
});
