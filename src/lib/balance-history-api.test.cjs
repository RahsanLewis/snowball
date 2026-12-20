const assert = require("node:assert/strict");
const { after, before, test } = require("node:test");
const { registerHooks } = require("node:module");
const { pathToFileURL } = require("node:url");
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const { createTestDb, dbClientModule } = require("./test-db.cjs");

// Supabase and Plaid are faked at their module boundaries; routes, store, and SQL run for real.
let user;
globalThis.__historyTestAuth = { getClaims: async () => ({ data: user ? { claims: { sub: user } } : null, error: null }) };
const DAY = 86_400_000;
const today = new Date().toISOString().slice(0, 10);
const daysAgo = (days) => new Date(Date.parse(`${today}T00:00:00Z`) - days * DAY).toISOString().slice(0, 10);
const plaid = {
  item: "item-h", token: "access-sandbox-h",
  balance: 500,
  access: { allowed: ["liabilities", "transactions"], offered: ["liabilities", "transactions"] },
  // A $100 charge 10 days ago and a $300 payment 40 days ago.
  transactions: [
    { accountId: "card-h", date: daysAgo(10), amount: 100, pending: false, category: null, name: "Store" },
    { accountId: "card-h", date: daysAgo(40), amount: -300, pending: false, category: null, name: "Payment" },
  ],
};
globalThis.__historyTestPlaid = {
  itemPublicTokenExchange: async () => ({ data: { item_id: plaid.item, access_token: plaid.token } }),
  itemRemove: async () => {},
};
globalThis.__historyTestCards = async () => ({
  cards: [{ id: "card-h", name: "History card", mask: "4321", balance: plaid.balance, creditLimit: 2000, currency: "USD", minimumPayment: 25, dueDate: null, aprs: [{ percentage: 20, type: "purchase_apr" }] }],
  fetchedAt: new Date().toISOString(),
});
globalThis.__historyTestAccess = async () => plaid.access;
globalThis.__historyTestTransactions = async () => plaid.transactions;
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@/db/client") return { url: dbClientModule, shortCircuit: true };
    if (specifier === "@/lib/supabase/server") return { url: "data:text/javascript,export async function createClient(){return {auth:globalThis.__historyTestAuth}}", shortCircuit: true };
    if (specifier === "@/lib/plaid") return { url: "data:text/javascript,export function plaid(){return globalThis.__historyTestPlaid} export function fetchCards(token){return globalThis.__historyTestCards(token)} export function fetchAccess(token){return globalThis.__historyTestAccess(token)} export function fetchTransactions(...args){return globalThis.__historyTestTransactions(...args)}", shortCircuit: true };
    if (specifier === "next/server") return nextResolve("next/server.js", context);
    if (specifier.startsWith("@/")) return nextResolve(pathToFileURL(path.join(__dirname, "..", specifier.slice(2)) + ".ts").href, context);
    return nextResolve(specifier, context);
  },
});
const connections = require("../app/api/connections/route.ts");
const exchange = require("../app/api/plaid/exchange/route.ts");
const history = require("../app/api/balance-history/route.ts");
hooks.deregister();

const origin = "http://127.0.0.1:3000";
const request = (url, method, body) => new Request(`${origin}${url}`, {
  method, headers: { origin, host: "127.0.0.1:3000", "content-type": "application/json" }, body: JSON.stringify(body),
});
const link = () => exchange.POST(request("/api/plaid/exchange", "POST", { publicToken: "public-production-synthetic", institution: "Test Bank" }));
const refresh = () => connections.POST(request("/api/connections", "POST", {}));
const changes = async () => (await history.GET()).json();
const userA = "00000000-0000-4000-8000-0000000000a1";
const userB = "00000000-0000-4000-8000-0000000000b1";
let testDb;
const rows = async (item) => (await testDb.client.query("select day::text as day, balance_cents::int as cents, source from balance_history where plaid_item_id = $1 order by day", [item])).rows;

before(async () => {
  process.env.APP_ORIGIN = origin;
  process.env.TOKEN_ENCRYPTION_KEY = randomBytes(32).toString("base64");
  testDb = await createTestDb();
  await testDb.addUser(userA);
  await testDb.addUser(userB);
});
after(async () => {
  await testDb.close();
  for (const name of ["Auth", "Plaid", "Cards", "Access", "Transactions"]) delete globalThis[`__historyTest${name}`];
});

test("linking records today's balance and rebuilds earlier days from transactions", async () => {
  user = userA;
  assert.equal((await link()).status, 200);
  const saved = await rows("item-h");
  assert.deepEqual(saved.at(-1), { day: today, cents: 50000, source: "recorded" });
  assert.deepEqual(saved[0], { day: daysAgo(41), cents: 70000, source: "rebuilt" }, "the day before the earliest transaction: before the $300 payment");
  assert.deepEqual(saved.find((row) => row.day === daysAgo(20)), { day: daysAgo(20), cents: 40000, source: "rebuilt" });
  assert.deepEqual(saved.find((row) => row.day === daysAgo(5)), { day: daysAgo(5), cents: 50000, source: "rebuilt" });
  assert.equal(saved.length, 42, "one row per day, today included");
});

test("the balance history API compares today's balance with the same day a month back", async () => {
  user = userA;
  const body = await changes();
  assert.equal(body.today, today);
  const card = body.cards["item-h/card-h"];
  // A month back is 28 to 31 days ago: after the payment 40 days ago, before the charge 10 days ago.
  assert.ok(card.day >= daysAgo(31) && card.day <= daysAgo(28), card.day);
  assert.equal(card.thenCents, 40000);
  assert.equal(card.nowCents, 50000);
  assert.deepEqual(body.total, { ...card, included: 1, count: 1 });
});

test("the balance history API serves each card's and the total's series for charts", async () => {
  user = userA;
  const { series } = await changes();
  const points = series.cards["item-h/card-h"];
  assert.deepEqual(points[0], { day: daysAgo(41), cents: 70000 }, "from the day before the earliest transaction");
  assert.deepEqual(points.find((point) => point.day === daysAgo(20)), { day: daysAgo(20), cents: 40000 });
  assert.deepEqual(points.at(-1), { day: today, cents: 50000 }, "to today's balance");
  assert.equal(points.length, 42, "one point a day");
  assert.deepEqual(series.total, { points, included: 1, count: 1 });
});

test("a refresh never replaces a recorded day with a rebuilt one", async () => {
  user = userA;
  await testDb.client.query("update balance_history set balance_cents = 12345, source = 'recorded' where plaid_item_id = 'item-h' and day = $1", [daysAgo(20)]);
  plaid.balance = 600;
  assert.equal((await refresh()).status, 200);
  const saved = await rows("item-h");
  assert.deepEqual(saved.find((row) => row.day === daysAgo(20)), { day: daysAgo(20), cents: 12345, source: "recorded" }, "kept");
  assert.deepEqual(saved.find((row) => row.day === daysAgo(21)), { day: daysAgo(21), cents: 50000, source: "rebuilt" }, "rebuilt days follow the new balance");
  assert.deepEqual(saved.at(-1), { day: today, cents: 60000, source: "recorded" }, "today's recorded day takes the latest balance");
});

test("without transaction access, only the recorded day is saved", async (t) => {
  user = userB;
  const original = { item: plaid.item, token: plaid.token, access: plaid.access };
  t.after(() => Object.assign(plaid, original));
  Object.assign(plaid, { item: "item-r", token: "access-sandbox-r", access: { allowed: ["liabilities"], offered: ["liabilities"] } });
  assert.equal((await link()).status, 200);
  assert.deepEqual(await rows("item-r"), [{ day: today, cents: 60000, source: "recorded" }]);
  const body = await changes();
  assert.deepEqual(Object.keys(body.cards), ["item-r/card-h"], "only this person's own cards");
  assert.equal(body.cards["item-r/card-h"], null);
});

test("disconnecting a bank deletes its balance history", async () => {
  user = userB;
  assert.equal((await connections.DELETE(request("/api/connections", "DELETE", { id: "item-r" }))).status, 200);
  assert.deepEqual(await rows("item-r"), []);
  assert.ok((await rows("item-h")).length > 0, "another person's history is untouched");
});

test("signed-out requests for balance history are refused", async () => {
  user = undefined;
  assert.equal((await history.GET()).status, 401);
});

test("rebuilt days up to the statement close come from the statement balance", async () => {
  const userC = "00000000-0000-4000-8000-0000000000c1";
  await testDb.addUser(userC);
  user = userC;
  const cards = globalThis.__historyTestCards, item = plaid.item;
  plaid.item = "item-s";
  // The bank's balance is $83.58 ahead of the transactions sent so far; the statement closed 20 days ago at $400.00.
  globalThis.__historyTestCards = async () => ({
    cards: [{ id: "card-h", name: "History card", mask: "4321", balance: 583.58, creditLimit: 2000, currency: "USD", minimumPayment: 25, dueDate: null, aprs: [],
      statement: { closedOn: daysAgo(20), balance: 400, dueOn: null, paidSince: null, interestCharged: null } }],
    fetchedAt: new Date().toISOString(),
  });
  try {
    assert.equal((await link()).status, 200);
    const saved = await rows("item-s");
    assert.deepEqual(saved.find((row) => row.day === daysAgo(20)), { day: daysAgo(20), cents: 40000, source: "rebuilt" }, "the statement's own balance");
    assert.deepEqual(saved[0], { day: daysAgo(41), cents: 70000, source: "rebuilt" }, "before the $300 payment, from the statement");
    assert.deepEqual(saved.find((row) => row.day === daysAgo(5)), { day: daysAgo(5), cents: 58358, source: "rebuilt" }, "after the close, from the current balance");
    assert.deepEqual(saved.at(-1), { day: today, cents: 58358, source: "recorded" });
  } finally {
    globalThis.__historyTestCards = cards;
    plaid.item = item;
  }
});
