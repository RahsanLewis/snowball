const assert = require("node:assert/strict");
const { test } = require("node:test");
const { totalOwed, nextPaymentDue, dateKey, creditUse, debtSplit } = require("./summary.ts");

const card = (id, balance, dueDate, currency = "USD") => ({ id, name: id, mask: null, balance, creditLimit: null, currency, minimumPayment: 25, dueDate, aprs: [] });
const connection = (id, cards) => ({ id, institution: id, cards, fetchedAt: null, error: null });

test("total owed sums known USD balances and counts excluded cards", () => {
  const result = totalOwed([connection("a", [card("usd1", 100.5, null), card("unknown", null, null)]), connection("b", [card("eur", 50, null, "EUR"), card("usd2", 200, null)])]);
  assert.deepEqual(result, { totalUsd: 300.5, included: 2, count: 4 });
  assert.deepEqual(totalOwed([]), { totalUsd: 0, included: 0, count: 0 });
});

test("next payment picks the soonest upcoming due date across institutions", () => {
  const connections = [
    connection("a", [card("later", 100, "2026-12-10"), card("past", 100, "2026-11-10"), card("zero", 0, "2026-11-18")]),
    connection("b", [card("credit", -5, "2026-11-18"), card("none", 100, null), card("unknown", null, "2026-11-18"), card("soonest", 50, "2026-11-20"), card("malformed", 50, "11/19/2026")]),
  ];
  assert.equal(nextPaymentDue(connections, "2026-11-17").card.id, "soonest");
  assert.equal(nextPaymentDue(connections, "2026-11-17").connection.id, "b");
});

test("a payment due today counts, ties keep source order, and nothing due returns null", () => {
  assert.equal(nextPaymentDue([connection("a", [card("today", 10, "2026-11-17")])], "2026-11-17").card.id, "today");
  const tie = [connection("a", [card("first", 10, "2026-12-01")]), connection("b", [card("second", 10, "2026-12-01")])];
  assert.equal(nextPaymentDue(tie, "2026-11-17").card.id, "first");
  assert.equal(nextPaymentDue([connection("a", [card("past", 10, "2026-11-16")])], "2026-11-17"), null);
  assert.equal(nextPaymentDue([], "2026-11-17"), null);
  assert.equal(nextPaymentDue([connection("a", [card("next-year", 10, "2027-01-02")])], "2026-12-31").card.id, "next-year");
});

test("date key uses the local calendar date with zero padding", () => {
  assert.equal(dateKey(new Date(2026, 0, 5, 23, 59)), "2026-01-05");
  assert.equal(dateKey(new Date(2026, 11, 31, 0, 0)), "2026-12-31");
});

test("credit use is the balance as a share of the limit, and null without a limit", () => {
  const limited = (balance, creditLimit) => ({ ...card("c", balance, null), creditLimit });
  assert.equal(creditUse(limited(250, 1000)), 0.25);
  assert.equal(creditUse(limited(0, 1000)), 0);
  assert.equal(creditUse(limited(1000, 1000)), 1);
  assert.equal(creditUse(limited(1500, 1000)), 1.5, "over the limit is over 100%");
  assert.equal(creditUse(limited(-20, 1000)), 0, "a credit balance uses none");
  for (const [balance, limit] of [[250, null], [null, 1000], [250, 0], [250, -5], [250, NaN], [NaN, 1000], [250, Infinity]]) {
    assert.equal(creditUse(limited(balance, limit)), null, `${balance} of ${limit}`);
  }
});

test("the debt split lists USD cards that owe money, largest first, with shares that add up to 1", () => {
  const connections = [
    connection("a", [card("small", 100, null), card("zero", 0, null), card("unknown", null, null), card("credit", -50, null)]),
    connection("b", [card("eur", 900, null, "EUR"), card("large", 300, null), card("tie", 100, null)]),
  ];
  const split = debtSplit(connections);
  assert.deepEqual(split.map(({ card, connection: from, share }) => [card.id, from.id, share]), [["large", "b", 0.6], ["small", "a", 0.2], ["tie", "b", 0.2]]);
  assert.equal(split.reduce((sum, { share }) => sum + share, 0), 1);
  assert.deepEqual(debtSplit([]), []);
  assert.deepEqual(debtSplit([connection("a", [card("zero", 0, null)])]), [], "nothing owed");
});
