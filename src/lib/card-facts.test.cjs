const assert = require("node:assert/strict");
const { test } = require("node:test");
const { missingAccess, needsStatement } = require("./card-facts.ts");

const card = (aprs) => ({ id: "c", name: "Card", mask: null, balance: 500, creditLimit: null, currency: "USD", minimumPayment: 25, dueDate: null, aprs });

test("a card needs its statement when the bank sends no APR", () => {
  assert.equal(needsStatement(card([])), true);
});

test("a card needs its statement when a purchase or special APR is 0%, since the promo's end month is unknown", () => {
  assert.equal(needsStatement(card([{ type: "purchase_apr", percentage: 0 }, { type: "cash_apr", percentage: 28.74 }])), true);
  assert.equal(needsStatement(card([{ type: "special", percentage: 0 }, { type: "purchase_apr", percentage: 24.99 }])), true);
});

test("a card with regular APRs doesn't need its statement", () => {
  assert.equal(needsStatement(card([{ type: "purchase_apr", percentage: 29.74 }, { type: "cash_apr", percentage: 29.74 }])), false);
  assert.equal(needsStatement(card([{ type: "purchase_apr", percentage: 0.5 }])), false, "a low rate isn't a 0% promo");
  assert.equal(needsStatement(card([{ type: "cash_apr", percentage: 0 }, { type: "purchase_apr", percentage: 22 }])), false, "only purchase and special APRs signal a promo on spending");
});

test("a bank is missing only the access it offers but hasn't allowed", () => {
  const all = ["liabilities", "statements", "transactions"];
  assert.deepEqual(missingAccess({ access: ["liabilities"], offered: all }), ["statements", "transactions"]);
  assert.deepEqual(missingAccess({ access: ["liabilities", "transactions"], offered: all }), ["statements"]);
  assert.deepEqual(missingAccess({ access: ["liabilities"], offered: ["liabilities", "transactions", "investments"] }), ["transactions"], "statements not offered; unrelated products ignored");
  assert.deepEqual(missingAccess({ access: all, offered: all }), []);
  assert.deepEqual(missingAccess({ access: [], offered: [] }), [], "nothing known yet means nothing to ask for");
});

test("a card with nothing owed doesn't need its statement", () => {
  for (const balance of [0, -12.5, null]) assert.equal(needsStatement({ ...card([{ type: "purchase_apr", percentage: 0 }]), balance }), false);
  assert.equal(needsStatement({ ...card([]), balance: 0 }), false);
});
