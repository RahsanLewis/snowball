const assert = require("node:assert/strict");
const { test } = require("node:test");
const { addDerivedAprs, confirmedPair, deriveApr, statementActivity } = require("./derived-apr.ts");

// Worked example at 24% compounded daily. Statements close on the 4th; interest posts the next day,
// as Capital One's does. $1,000.00 is owed before Aug 5, when an earlier cycle's 19.50 posts. Each
// later charge is the daily-compounded interest on the cycle's (constant) balance:
//   Aug 4 - Sep 4, 31 days on 1019.50 -> posts Sep 5
//   Sep 4 - Oct 4, 30 days on 1019.50 + that -> posts Oct 5
//   Oct 4 - Nov 4, 31 days on everything so far -> posts Nov 5; the Nov 4 statement includes it.
const from = "2025-11-20";
const growth = (days, apr = 24) => Math.pow(1 + apr / 36500, days) - 1;
const charge = (date, cents, extra = {}) => ({ accountId: "card", date, amount: cents / 100, pending: false, category: "BANK_FEES_INTEREST_CHARGE", name: "Interest charge", ...extra });
function history({ extraOctober = 0, octoberApr = 24 } = {}) {
  let balance = 100000 + 1950;
  const cycles = [["2026-09-05", 31, 24], ["2026-10-05", 30, octoberApr], ["2026-11-05", 31, 24]];
  const transactions = [charge("2026-08-05", 1950)];
  for (const [date, days, apr] of cycles) {
    const cents = Math.round(balance * growth(days, apr)) + (date === "2026-10-05" ? extraOctober : 0);
    transactions.push(charge(date, cents));
    balance += cents;
  }
  return { transactions, balance: balance / 100 };
}
const card = (balance, statement = {}) => ({ balance, statement: { closedOn: "2026-11-04", balance, dueOn: "2026-11-29", paidSince: null, interestCharged: null, ...statement } });
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) <= 0.02, `${actual} vs ${expected}`);

test("the verified newest cycle, confirmed by the one before, gives the APR that produced them", () => {
  const { transactions, balance } = history();
  const derived = deriveApr(card(balance), transactions, from);
  assert.equal(derived.kind, "derived");
  near(derived.percentage, 24);
  assert.deepEqual(derived.cycleEnds, ["2026-11-04", "2026-10-04"], "closing dates sit one day before each interest charge");
  assert.equal(derived.newerCycleDisagrees, false);
});

test("only two back-to-back cycles confirm: a disagreeing cycle breaks the pairs on both sides", () => {
  // An extra $15.00 in the Oct 5 charge: the Oct 4 cycle disagrees with the cycles before and after it.
  const { transactions, balance } = history({ extraOctober: 1500 });
  const derived = deriveApr(card(balance), transactions, from);
  assert.equal(derived.kind, "unconfirmed", "the Sep 4 and Nov 4 cycles agree, but aren't back to back");
  near(derived.newest[0], 24);
  assert.equal(deriveApr(card(balance), transactions.filter((item) => item.date !== "2026-08-05"), from).kind, "unconfirmed");
});

test("a cycle without a real start isn't used, and older cycles before the window aren't read", () => {
  const { transactions, balance } = history();
  // Without the Sep 5 charge, the Oct 4 cycle would start Aug 4: 61 days, so it's not one cycle.
  assert.notEqual(deriveApr(card(balance), transactions.filter((item) => item.date !== "2026-09-05"), from).kind, "derived");
  assert.notEqual(deriveApr(card(balance), transactions, "2026-09-10").kind, "derived", "only the newest cycle lies inside the window");
});

test("a newest statement without interest has nothing to verify; missing facts derive nothing", () => {
  const { transactions, balance } = history();
  assert.deepEqual(deriveApr(card(balance, { closedOn: "2026-11-20" }), transactions, from), { kind: "no-interest" });
  assert.equal(deriveApr(card(balance, { closedOn: null }), transactions, from), null);
  assert.equal(deriveApr({ balance, statement: null }, transactions, from), null);
  assert.equal(deriveApr(card(null), transactions, from), null);
  // Pending and refunded charges aren't interest.
  const pending = transactions.map((item) => item.date === "2026-11-05" ? { ...item, pending: true } : item);
  assert.deepEqual(deriveApr(card(balance), pending, from), { kind: "no-interest" });
});

test("statement activity: payments and credits since the close, and whether interest posted for it", () => {
  const { transactions } = history();
  const activity = [...transactions,
    { accountId: "card", date: "2026-11-04", amount: -50, pending: false, category: "LOAN_PAYMENTS_CREDIT_CARD_PAYMENT", name: "On the closing day" },
    { accountId: "card", date: "2026-11-09", amount: -1000, pending: false, category: "LOAN_PAYMENTS_CREDIT_CARD_PAYMENT", name: "Payment" },
    { accountId: "card", date: "2026-11-10", amount: -36.13, pending: false, category: "TRANSFER_IN_OTHER_TRANSFER_IN", name: "Credit" },
    { accountId: "card", date: "2026-11-12", amount: -80, pending: true, category: "LOAN_PAYMENTS_CREDIT_CARD_PAYMENT", name: "Pending" },
    { accountId: "card", date: "2026-11-12", amount: 20, pending: false, category: "FOOD_AND_DRINK", name: "Purchase" }];
  assert.deepEqual(statementActivity("2026-11-04", activity), { paidSince: 1036.13, interestCharged: true });
  assert.deepEqual(statementActivity("2026-11-20", activity), { paidSince: 0, interestCharged: false });
});

const today = new Date("2026-11-20T12:00:00Z");
const fullCard = (aprs, extra = {}) => ({ id: "card", name: "Card", mask: null, balance: history().balance, creditLimit: null, currency: "USD", minimumPayment: 25, dueDate: null, aprs,
  statement: { closedOn: "2026-11-04", balance: history().balance, dueOn: "2026-11-29", paidSince: null, interestCharged: null }, ...extra });

test("derived APRs and statement activity are added only with transaction access, and checked against the reported APR", async () => {
  let calls = 0;
  const fetch = async (accountIds, start, end) => { calls++; assert.deepEqual([accountIds, start, end], [["card"], "2024-11-20", "2026-11-20"], "730 days of history"); return history().transactions; };
  const unchanged = [fullCard([])];
  assert.equal(await addDerivedAprs(unchanged, ["liabilities"], [], fetch, today), unchanged);
  assert.equal(calls, 0, "transactions aren't read without access");
  const [missing] = await addDerivedAprs([fullCard([])], ["liabilities", "transactions"], [], fetch, today);
  near(missing.derivedApr.percentage, 24);
  assert.equal(missing.derivedApr.matchesPlaid, null, "nothing reported to compare with");
  assert.deepEqual([missing.statement.paidSince, missing.statement.interestCharged], [0, true]);
  const [matching] = await addDerivedAprs([fullCard([{ percentage: 24.02, type: "purchase_apr" }, { percentage: 29, type: "cash_apr" }])], ["transactions"], [], fetch, today);
  assert.equal(matching.derivedApr.matchesPlaid, true);
  const [mismatched] = await addDerivedAprs([fullCard([{ percentage: 27.74, type: "purchase_apr" }])], ["transactions"], [], fetch, today);
  assert.equal(mismatched.derivedApr.matchesPlaid, false);
  const [justOutside] = await addDerivedAprs([fullCard([{ percentage: 24.04, type: "purchase_apr" }])], ["transactions"], [], fetch, today);
  assert.equal(justOutside.derivedApr.matchesPlaid, false, "more than 0.03 points apart");
  const [other] = await addDerivedAprs([fullCard([], { id: "other" })], ["transactions"], [], async () => history().transactions, today);
  assert.equal(other.derivedApr, null, "another account's interest isn't used");
});

test("without new interest, or when transactions can't be read, earlier results are kept", async () => {
  const earlier = { percentage: 24, cycleEnds: ["2026-10-04", "2026-09-04"], newerCycleDisagrees: false, matchesPlaid: null };
  const previous = [fullCard([], { derivedApr: earlier, statement: { closedOn: "2026-11-04", balance: 1, dueOn: "2026-11-29", paidSince: 12, interestCharged: true } })];
  const [quiet] = await addDerivedAprs([fullCard([], { statement: { ...fullCard([]).statement, closedOn: "2026-11-15" } })], ["transactions"], previous, async () => history().transactions, today);
  assert.deepEqual(quiet.derivedApr, earlier, "the newest statement charged no interest");
  assert.equal(quiet.statement.interestCharged, false);
  const failing = async () => { throw new Error("PRODUCT_NOT_READY"); };
  const [kept, fresh] = await addDerivedAprs([fullCard([]), fullCard([], { id: "new" })], ["transactions"], previous, failing, today);
  assert.deepEqual(kept.derivedApr, earlier);
  assert.deepEqual([kept.statement.paidSince, kept.statement.interestCharged], [12, true], "same statement, so its activity is kept");
  assert.equal(fresh.derivedApr, null);
  const [moved] = await addDerivedAprs([fullCard([], { statement: { ...fullCard([]).statement, closedOn: "2026-12-04" } })], ["transactions"], previous, failing, today);
  assert.deepEqual([moved.statement.paidSince, moved.statement.interestCharged], [null, null], "a newer statement's activity is unknown");
});

// Cycles closing on the 4th, interest posting on the 5th, with purchases and payments in between.
// Interest is daily-compounded at each cycle's APR, with purchases accruing from their own date
// (same-day) or the next day (next-day, as Capital One's do). Returns the posted transactions and
// the balance after the last charge, which the last statement shows.
function ledger({ timing, aprs, activity, closes = ["2026-08-04", "2026-09-04", "2026-10-04", "2026-11-04"] }) {
  const day = (date) => Date.parse(`${date}T00:00:00Z`) / 86_400_000;
  const transactions = [charge(nextDay(closes[0]), 1950), ...activity.map(([date, cents]) => ({ accountId: "card", date, amount: cents / 100, pending: false,
    category: cents > 0 ? "GENERAL_MERCHANDISE" : "LOAN_PAYMENTS_CREDIT_CARD_PAYMENT", name: cents > 0 ? "Purchase" : "Payment" }))];
  const opening = 100000;
  const balanceOn = (d) => opening + transactions.filter((item) => day(item.date) <= d).reduce((sum, item) => sum + Math.round(item.amount * 100), 0);
  for (let cycle = 1; cycle < closes.length; cycle++) {
    let accrued = 0;
    for (let d = day(closes[cycle - 1]) + 1; d <= day(closes[cycle]); d++) {
      const fresh = timing === "next-day" ? transactions.filter((item) => day(item.date) === d && item.amount > 0).reduce((sum, item) => sum + Math.round(item.amount * 100), 0) : 0;
      accrued += (balanceOn(d) - fresh + accrued) * aprs[cycle - 1] / 36500;
    }
    transactions.push(charge(nextDay(closes[cycle]), Math.round(accrued)));
  }
  return { transactions, balance: balanceOn(day(nextDay(closes.at(-1)))) / 100 };
}
function nextDay(date) { return new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10); }
const busy = [["2026-08-20", 80000], ["2026-09-10", 50000], ["2026-09-25", -60000], ["2026-10-12", 30000], ["2026-10-30", 90000]];

test("purchases may accrue from the next day: whichever timing confirms is used", () => {
  for (const timing of ["next-day", "same-day"]) {
    const { transactions, balance } = ledger({ timing, aprs: [24, 24, 24], activity: busy });
    const derived = deriveApr(card(balance), transactions, from);
    assert.equal(derived.kind, "derived", timing);
    near(derived.percentage, 24);
    assert.equal(derived.newerCycleDisagrees, false);
  }
});

test("after a rate change the last confirmed APR stays until two cycles at the new rate agree", () => {
  const changed = ledger({ timing: "same-day", aprs: [24, 24, 27], activity: busy });
  const kept = deriveApr(card(changed.balance), changed.transactions, from);
  near(kept.percentage, 24);
  assert.deepEqual(kept.cycleEnds, ["2026-10-04", "2026-09-04"], "the newest agreeing pair");
  assert.equal(kept.newerCycleDisagrees, true, "the newest cycle suggests another rate");
  const confirmed = ledger({ timing: "same-day", aprs: [24, 24, 27, 27], activity: busy, closes: ["2026-08-04", "2026-09-04", "2026-10-04", "2026-11-04", "2026-12-04"] });
  const updated = deriveApr(card(confirmed.balance, { closedOn: "2026-12-04" }), confirmed.transactions, from);
  near(updated.percentage, 27);
  assert.deepEqual(updated.cycleEnds, ["2026-12-04", "2026-11-04"]);
  assert.equal(updated.newerCycleDisagrees, false);
});

test("timings that confirm different APRs: the newest pair wins, then the reported APR, else nothing", () => {
  assert.deepEqual(confirmedPair([{ cycle: 1, percentage: 24 }, { cycle: 0, percentage: 27 }], null), { cycle: 0, percentage: 27 });
  assert.deepEqual(confirmedPair([{ cycle: 0, percentage: 24 }, { cycle: 0, percentage: 24.02 }], null), { cycle: 0, percentage: 24 }, "within 0.03 they agree");
  const split = [{ cycle: 0, percentage: 24 }, { cycle: 0, percentage: 24.5 }];
  assert.deepEqual(confirmedPair(split, 24.49), { cycle: 0, percentage: 24.5 });
  assert.equal(confirmedPair(split, 26), null, "neither matches the reported APR");
  assert.equal(confirmedPair(split, null), null, "nothing reported to choose by");
  assert.equal(confirmedPair([], 24), null);
});

test("when no new APR is confirmed, the earlier one is kept and the card notes a disagreeing cycle", async () => {
  const { transactions, balance } = history({ extraOctober: 1500 });
  const unconfirmed = fullCard([], { balance, statement: { ...fullCard([]).statement, balance } });
  // Saved before newerCycleDisagrees existed.
  const saved = { percentage: 20, cycleEnds: ["2026-08-04", "2026-07-04"], skippedCycles: 0, matchesPlaid: null };
  const [kept] = await addDerivedAprs([unconfirmed], ["transactions"], [{ ...unconfirmed, derivedApr: saved }], async () => transactions, today);
  assert.deepEqual(kept.derivedApr, { percentage: 20, cycleEnds: ["2026-08-04", "2026-07-04"], matchesPlaid: null, newerCycleDisagrees: true });
  const [same] = await addDerivedAprs([unconfirmed], ["transactions"], [{ ...unconfirmed, derivedApr: { ...saved, percentage: 24.01 } }], async () => transactions, today);
  assert.equal(same.derivedApr.newerCycleDisagrees, false, "the newest cycle agrees with the kept APR");
  const [none] = await addDerivedAprs([unconfirmed], ["transactions"], [], async () => transactions, today);
  assert.equal(none.derivedApr, null, "nothing confirmed before");
});

test("balances are rebuilt from the statement, so activity after the close doesn't matter but a gap inside the cycles does", () => {
  const { transactions, balance } = ledger({ timing: "same-day", aprs: [24, 24, 24], activity: busy });
  const statement = { balance };
  // The current balance runs $83.58 ahead of the transactions sent so far, like Capital One's.
  near(deriveApr(card(balance + 83.58, statement), transactions, from).percentage, 24);
  // A purchase after the close that the current balance doesn't show yet.
  const later = [...transactions, { accountId: "card", date: "2026-11-12", amount: 40, pending: false, category: "GENERAL_MERCHANDISE", name: "Purchase" }];
  near(deriveApr(card(balance, statement), later, from).percentage, 24);
  // A payment missing inside the cycles moves each cycle's APR differently, so none agree.
  const missing = transactions.filter((item) => item.date !== "2026-09-25");
  assert.equal(deriveApr(card(balance, statement), missing, from).kind, "unconfirmed");
});

test("the statement's closing balance excludes its own interest when that posts after the close", () => {
  const { statementClose } = require("./derived-apr.ts");
  const { transactions, balance } = history();
  const novemberInterest = transactions.find((item) => item.date === "2026-11-05").amount;
  assert.deepEqual(statementClose(card(balance), transactions), { day: "2026-11-04", cents: Math.round((balance - novemberInterest) * 100) });
  // Interest posting on the closing day is already part of that day's balance.
  const sameDay = transactions.map((item) => item.date === "2026-11-05" ? { ...item, date: "2026-11-04" } : item);
  assert.deepEqual(statementClose(card(balance), sameDay), { day: "2026-11-04", cents: Math.round(balance * 100) });
  assert.equal(statementClose(card(balance, { balance: null }), transactions), null);
  assert.equal(statementClose(card(balance, { closedOn: null }), transactions), null);
});

test("missing statement facts keep the earlier derived APR", async () => {
  const earlier = { percentage: 24, cycleEnds: ["2026-10-04", "2026-09-04"], newerCycleDisagrees: false, matchesPlaid: null };
  const noStatement = fullCard([], { statement: null });
  const [kept] = await addDerivedAprs([noStatement], ["transactions"], [{ ...noStatement, derivedApr: earlier }], async () => history().transactions, today);
  assert.deepEqual(kept.derivedApr, earlier);
});
