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
const { sortCards, sortDetail, parseSort, formatSort } = require("./sort-cards.ts");
hooks.deregister();

const TODAY = "2026-12-17";
const purchase = (percentage, balance) => ({ type: "purchase_apr", percentage, balance });
const cash = (percentage, balance) => ({ type: "cash_apr", percentage, balance });
const card = (id, fields = {}) => ({ id, name: id, mask: null, balance: 100, creditLimit: null, currency: "USD", minimumPayment: 25, dueDate: null, aprs: [], ...fields });
const connection = (id, cards) => ({ id, institution: id, cards, fetchedAt: null, refreshAttemptedAt: null, error: null, access: [], offered: [] });
const order = (connections, key, reversed = false) => sortCards(connections, { key, reversed }, TODAY).map((item) => item.card.id);

test("balance ranks across banks, with unknown and non-USD balances last both ways", () => {
  const banks = [
    connection("a", [card("unknown", { balance: null }), card("low", { balance: 5 }), card("euro", { balance: 9000, currency: "EUR" })]),
    connection("b", [card("high", { balance: 900 }), card("credit", { balance: -20 }), card("zero", { balance: 0 })]),
  ];
  assert.deepEqual(order(banks, "balance"), ["high", "low", "zero", "credit", "unknown", "euro"]);
  assert.deepEqual(order(banks, "balance", true), ["credit", "zero", "low", "high", "unknown", "euro"]);
  assert.equal(sortCards(banks, { key: "balance", reversed: false }, TODAY)[0].connection.id, "b");
});

test("apr uses the rate the plan charges, not a higher rate with nothing owed", () => {
  const banks = [connection("a", [
    card("unused-cash", { aprs: [purchase(20, 100), cash(29.99, 0)] }),
    card("used-cash", { aprs: [purchase(18, 60), cash(28, 40)] }),
    card("unsplit", { aprs: [purchase(22, null), cash(30, null)] }),
    card("promo", { aprs: [purchase(0, 100)] }),
    card("derived", { derivedApr: { percentage: 25, cycleEnds: [], matchesPlaid: null } }),
    card("none"),
    card("invalid", { aprs: [purchase(-1, 100)] }),
  ])];
  assert.deepEqual(order(banks, "apr"), ["used-cash", "derived", "unsplit", "unused-cash", "promo", "none", "invalid"]);
  assert.deepEqual(order(banks, "apr", true), ["promo", "unused-cash", "unsplit", "derived", "used-cash", "none", "invalid"]);
});

test("apr falls back to the purchase rate when nothing is owed or the balance is unknown", () => {
  const aprs = [cash(29.99, 0), purchase(21.5, 0)];
  for (const balance of [0, -5, null]) assert.equal(sortDetail(card("paid", { balance, aprs }), "apr", TODAY), "21.5% APR");
});

test("due date runs soonest first, counts today, and leaves past, paid, and missing dates last both ways", () => {
  const banks = [
    connection("a", [card("past", { dueDate: "2026-12-16" }), card("later", { dueDate: "2027-01-05" }), card("paid", { dueDate: "2026-12-20", balance: 0 })]),
    connection("b", [card("missing"), card("today", { dueDate: TODAY }), card("malformed", { dueDate: "12/19/2026" }), card("impossible", { dueDate: "2026-13-40" })]),
  ];
  const last = ["past", "paid", "missing", "malformed", "impossible"];
  assert.deepEqual(order(banks, "due"), ["today", "later", ...last]);
  assert.deepEqual(order(banks, "due", true), ["later", "today", ...last]);
});

test("ties keep bank and card order both ways, and the connections are left untouched", () => {
  const banks = [connection("a", [card("first"), card("second")]), connection("b", [card("third")])];
  const before = structuredClone(banks);
  assert.deepEqual(order(banks, "balance"), ["first", "second", "third"]);
  assert.deepEqual(order(banks, "balance", true), ["first", "second", "third"]);
  assert.deepEqual(banks, before);
  assert.deepEqual(order([], "apr"), []);
  assert.deepEqual(order([connection("empty", [])], "due"), []);
});

test("rows show the sorted value, or say why there is none", () => {
  assert.equal(sortDetail(card("a"), "bank", TODAY), null);
  assert.equal(sortDetail(card("a"), "balance", TODAY), null);
  assert.equal(sortDetail(card("a", { aprs: [purchase(0, 100)] }), "apr", TODAY), "0% APR");
  assert.equal(sortDetail(card("a"), "apr", TODAY), "APR unknown");
  assert.equal(sortDetail(card("a", { dueDate: "2027-01-05" }), "due", TODAY), "Due Jan 5, 2027");
  assert.equal(sortDetail(card("a", { dueDate: "2026-12-16" }), "due", TODAY), "Was due Dec 16, 2026");
  assert.equal(sortDetail(card("a", { dueDate: "2026-12-20", balance: 0 }), "due", TODAY), "No payment due");
  assert.equal(sortDetail(card("a", { dueDate: "2026-13-40" }), "due", TODAY), "Due date unknown");
});

test("a remembered sort round-trips, and an unreadable one means grouped by bank", () => {
  for (const key of ["balance", "apr", "due"]) {
    for (const reversed of [false, true]) assert.deepEqual(parseSort(formatSort({ key, reversed })), { key, reversed });
  }
  for (const raw of [null, "", "bank", "bank:reversed", "name", "apr:up", "apr:reversed:x", "{}"]) {
    assert.deepEqual(parseSort(raw), { key: "bank", reversed: false });
  }
});
