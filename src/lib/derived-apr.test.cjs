const assert = require("node:assert/strict");
const { test } = require("node:test");
const { addDerivedAprs, deriveApr, statementActivity } = require("./derived-apr.ts");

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
  assert.equal(derived.skippedCycles, 0);
});

test("a cycle that disagrees is skipped, and an earlier one that agrees confirms", () => {
  // An extra $15.00 in the Oct 5 charge, like Capital One's September cycle.
  const { transactions, balance } = history({ extraOctober: 1500 });
  const derived = deriveApr(card(balance), transactions, from);
  near(derived.percentage, 24);
  assert.deepEqual(derived.cycleEnds, ["2026-11-04", "2026-09-04"]);
  assert.equal(derived.skippedCycles, 1);
  // With only that disagreeing cycle to confirm, nothing is derived.
  assert.equal(deriveApr(card(balance), transactions.filter((item) => item.date !== "2026-08-05"), from), null);
});

test("the newest cycle must match the statement balance", () => {
  const { transactions, balance } = history();
  assert.equal(deriveApr(card(balance, { balance: balance - 0.02 }), transactions, from), null, "two cents off");
  near(deriveApr(card(balance, { balance: balance - 0.01 }), transactions, from).percentage, 24);
  // A payment missing from the transactions shows as a mismatch, so nothing is derived.
  assert.equal(deriveApr(card(balance - 100, { balance }), transactions, from), null);
});

test("a cycle without a real start isn't used, and older cycles before the window aren't read", () => {
  const { transactions, balance } = history();
  // Without the Sep 5 charge, the Oct 4 cycle would start Aug 4: 61 days, so it's not one cycle.
  assert.equal(deriveApr(card(balance), transactions.filter((item) => item.date !== "2026-09-05"), from), null);
  assert.equal(deriveApr(card(balance), transactions, "2026-09-10"), null, "only the newest cycle lies inside the window");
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
  const [matching] = await addDerivedAprs([fullCard([{ percentage: 24.1, type: "purchase_apr" }, { percentage: 29, type: "cash_apr" }])], ["transactions"], [], fetch, today);
  assert.equal(matching.derivedApr.matchesPlaid, true);
  const [mismatched] = await addDerivedAprs([fullCard([{ percentage: 27.74, type: "purchase_apr" }])], ["transactions"], [], fetch, today);
  assert.equal(mismatched.derivedApr.matchesPlaid, false);
  const [other] = await addDerivedAprs([fullCard([], { id: "other" })], ["transactions"], [], async () => history().transactions, today);
  assert.equal(other.derivedApr, null, "another account's interest isn't used");
});

test("without new interest, or when transactions can't be read, earlier results are kept", async () => {
  const earlier = { percentage: 24, cycleEnds: ["2026-10-04", "2026-09-04"], skippedCycles: 0, matchesPlaid: null };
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
