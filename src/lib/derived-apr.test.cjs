const assert = require("node:assert/strict");
const { test } = require("node:test");
const { addDerivedAprs, deriveApr } = require("./derived-apr.ts");

// Worked example: $1,000.00 owed from Sep 6. At 24% compounded daily, the 30-day cycle ending
// Oct 5 charges 100000 x ((1 + 0.24/365)^30 - 1) = 19.92. The 31-day cycle ending Nov 5 then
// charges 101992 x ((1 + 0.24/365)^31 - 1) = 21.00. Today's balance is 1,040.92.
const from = "2026-08-12";
const interest = (date, amount, extra = {}) => ({ accountId: "card", date, amount, pending: false, category: "BANK_FEES_INTEREST_CHARGE", name: "Interest charge", ...extra });
const cycles = [interest("2026-10-05", 19.92), interest("2026-11-05", 21.0)];
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) <= 0.02, `${actual} vs ${expected}`);

test("two cycles of interest charges give the APR that produced them", () => {
  const derived = deriveApr(1040.92, cycles, from);
  near(derived.percentage, 24);
  assert.deepEqual(derived.cycleEnds, ["2026-11-05", "2026-10-05"]);
});

test("payments inside a cycle lower the rebuilt daily balance; pending items are ignored", () => {
  // A $500 payment on Oct 20 leaves 14 days at 1,019.92 and 17 days at 519.92: 15.38 of interest.
  const transactions = [
    interest("2026-10-05", 19.92),
    { accountId: "card", date: "2026-10-20", amount: -500, pending: false, category: "LOAN_PAYMENTS_CREDIT_CARD_PAYMENT", name: "Payment" },
    interest("2026-11-05", 15.38, { category: null, name: "INTEREST CHARGE ON PURCHASES" }),
    { accountId: "card", date: "2026-11-19", amount: 80, pending: true, category: "FOOD_AND_DRINK", name: "Pending" },
  ];
  near(deriveApr(535.3, transactions, from).percentage, 24);
});

test("cycles that disagree by more than a quarter point derive nothing", () => {
  // The Nov 5 cycle at 29.99% would charge 26.30.
  assert.equal(deriveApr(1046.22, [interest("2026-10-05", 19.92), interest("2026-11-05", 26.3)], from), null);
});

test("too little history derives nothing", () => {
  assert.equal(deriveApr(1021, [interest("2026-11-05", 21.0)], from), null, "one interest charge is one cycle");
  assert.equal(deriveApr(1000, [], from), null, "no interest charged");
  assert.equal(deriveApr(1040.92, cycles, "2026-09-10"), null, "the older cycle starts before the transactions read");
  assert.equal(deriveApr(0, [interest("2026-10-05", 19.92, { amount: -19.92 }), interest("2026-11-05", 21.0)], from), null, "a refunded charge isn't interest");
});

const card = (aprs, extra = {}) => ({ id: "card", name: "Card", mask: null, balance: 1040.92, creditLimit: null, currency: "USD", minimumPayment: 25, dueDate: null, aprs, ...extra });
const today = new Date("2026-11-20T12:00:00Z");

test("derived APRs are added only with transaction access, and checked against the reported APR", async () => {
  let calls = 0;
  const fetch = async (accountIds, start, end) => { calls++; assert.deepEqual([accountIds, start, end], [["card"], from, "2026-11-20"]); return cycles; };
  const unchanged = [card([])];
  assert.equal(await addDerivedAprs(unchanged, ["liabilities"], [], fetch, today), unchanged);
  assert.equal(calls, 0, "transactions aren't read without access");
  const [missing] = await addDerivedAprs([card([])], ["liabilities", "transactions"], [], fetch, today);
  near(missing.derivedApr.percentage, 24);
  assert.equal(missing.derivedApr.matchesPlaid, null, "nothing reported to compare with");
  const [matching] = await addDerivedAprs([card([{ percentage: 24.1, type: "purchase_apr" }, { percentage: 29, type: "cash_apr" }])], ["transactions"], [], fetch, today);
  assert.equal(matching.derivedApr.matchesPlaid, true);
  const [mismatched] = await addDerivedAprs([card([{ percentage: 27.74, type: "purchase_apr" }])], ["transactions"], [], fetch, today);
  assert.equal(mismatched.derivedApr.matchesPlaid, false);
  const [quiet] = await addDerivedAprs([card([], { id: "other" })], ["transactions"], [], async () => cycles, today);
  assert.equal(quiet.derivedApr, null, "another account's interest isn't used");
});

test("a failed transactions read keeps each card's earlier derived APR", async () => {
  const earlier = { percentage: 24, cycleEnds: ["2026-10-05", "2026-09-05"], matchesPlaid: null };
  const [kept, fresh] = await addDerivedAprs([card([]), card([], { id: "new" })], ["transactions"], [card([], { derivedApr: earlier })],
    async () => { throw new Error("PRODUCT_NOT_READY"); }, today);
  assert.deepEqual(kept.derivedApr, earlier);
  assert.equal(fresh.derivedApr, null);
});
