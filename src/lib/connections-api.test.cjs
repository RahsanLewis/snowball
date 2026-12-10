const assert = require("node:assert/strict");
const { after, before, test } = require("node:test");
const { registerHooks } = require("node:module");
const { pathToFileURL } = require("node:url");
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const { createTestDb, dbClientModule } = require("./test-db.cjs");

// Supabase and Plaid are faked at their module boundaries; routes, store, and SQL run for real.
let user;
globalThis.__connectionsTestAuth = { getClaims: async () => ({ data: user ? { claims: { sub: user } } : null, error: null }) };
const plaid = {
  removed: [],
  exchange: async () => ({ item_id: "item-1", access_token: "access-sandbox-synthetic-1" }),
  fetchCards: async () => ({ cards: [{ id: "card-1", name: "Test card", mask: "1234", balance: 500, creditLimit: 1000, currency: "USD", minimumPayment: 25, dueDate: "2026-12-15", aprs: [{ percentage: 19.9, type: "purchase_apr" }] }], fetchedAt: "2026-11-27T12:00:00.000Z" }),
  remove: async (token) => { plaid.removed.push(token); },
  access: async () => ({ allowed: ["liabilities", "transactions"], offered: ["liabilities", "statements", "transactions"] }),
  transactions: async () => [],
};
globalThis.__connectionsTestPlaid = {
  itemPublicTokenExchange: async () => ({ data: await plaid.exchange() }),
  itemRemove: async ({ access_token }) => plaid.remove(access_token),
  linkTokenCreate: async (options) => { plaid.linkTokenOptions = options; return { data: { link_token: "link-production-synthetic" } }; },
};
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@/db/client") return { url: dbClientModule, shortCircuit: true };
    if (specifier === "@/lib/supabase/server") return { url: "data:text/javascript,export async function createClient(){return {auth:globalThis.__connectionsTestAuth}}", shortCircuit: true };
    if (specifier === "@/lib/plaid") return { url: "data:text/javascript,export function plaid(){return globalThis.__connectionsTestPlaid} export function fetchCards(token){return globalThis.__connectionsTestCards(token)} export function fetchAccess(token){return globalThis.__connectionsTestAccess(token)} export function fetchTransactions(...args){return globalThis.__connectionsTestTransactions(...args)}", shortCircuit: true };
    if (specifier === "next/server") return nextResolve("next/server.js", context);
    if (specifier.startsWith("@/")) return nextResolve(pathToFileURL(path.join(__dirname, "..", specifier.slice(2)) + ".ts").href, context);
    return nextResolve(specifier, context);
  },
});
globalThis.__connectionsTestCards = (token) => plaid.fetchCards(token);
globalThis.__connectionsTestAccess = (token) => plaid.access(token);
globalThis.__connectionsTestTransactions = (...args) => plaid.transactions(...args);
const connections = require("../app/api/connections/route.ts");
const exchange = require("../app/api/plaid/exchange/route.ts");
const linkToken = require("../app/api/plaid/link-token/route.ts");
const accessRoute = require("../app/api/connections/access/route.ts");
hooks.deregister();

const origin = "http://127.0.0.1:3000";
const request = (url, method, body, extra = {}) => new Request(`${origin}${url}`, {
  method, headers: { origin, host: "127.0.0.1:3000", "content-type": "application/json", ...extra }, body: JSON.stringify(body),
});
const link = (institution = "Test Bank") => exchange.POST(request("/api/plaid/exchange", "POST", { publicToken: "public-production-synthetic", institution }));
const updateLink = (connectionId) => linkToken.POST(request("/api/plaid/link-token", "POST", { connectionId }));
// The statement range Link asks for: the last 3 calendar months up to today (UTC).
const lastThreeMonths = () => {
  const today = new Date();
  const start = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 3, today.getUTCDate()));
  return { start_date: start.toISOString().slice(0, 10), end_date: today.toISOString().slice(0, 10) };
};
const list = async () => (await (await connections.GET()).json()).connections;
const users = Array.from({ length: 12 }, (_, index) => `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`);
let testDb;

before(async () => {
  process.env.APP_ORIGIN = origin;
  process.env.TOKEN_ENCRYPTION_KEY = randomBytes(32).toString("base64");
  testDb = await createTestDb();
  for (const id of users) await testDb.addUser(id);
});
after(async () => {
  await testDb.close();
  delete globalThis.__connectionsTestAuth; delete globalThis.__connectionsTestPlaid; delete globalThis.__connectionsTestCards; delete globalThis.__connectionsTestAccess; delete globalThis.__connectionsTestTransactions;
});

test("linking a bank saves the connection and its cards to the signed-in person's account data", async () => {
  user = users[0];
  const response = await link();
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.connections.length, 1);
  assert.equal(body.connections[0].id, "item-1");
  assert.equal(body.connections[0].institution, "Test Bank");
  assert.equal(body.connections[0].cards[0].balance, 500);
  assert.equal(body.connections[0].fetchedAt, "2026-11-27T12:00:00.000Z");
  assert.equal(body.connections[0].error, null);
  assert.deepEqual(body.connections[0].access, ["liabilities", "transactions"], "the access Plaid reports is saved");
  assert.deepEqual(body.connections[0].offered, ["liabilities", "statements", "transactions"]);
  assert.deepEqual(await list(), body.connections, "reading back returns the saved connection");
  assert.equal(JSON.stringify(body).includes("access-sandbox"), false, "tokens never leave the server");
});

test("refresh updates every connection, and a failed one keeps its last cards with an error", async (t) => {
  user = users[1];
  let next = 1;
  plaid.exchange = async () => ({ item_id: `item-r${next}`, access_token: `access-sandbox-r${next++}` });
  t.after(() => { plaid.exchange = async () => ({ item_id: "item-1", access_token: "access-sandbox-synthetic-1" }); });
  await link("Bank A");
  await link("Bank B");
  const original = plaid.fetchCards;
  t.after(() => { plaid.fetchCards = original; });
  plaid.fetchCards = async (token) => {
    if (token === "access-sandbox-r2") throw new Error("institution down");
    return { cards: [{ ...(await original()).cards[0], balance: 750 }], fetchedAt: "2026-11-28T09:00:00.000Z" };
  };
  const response = await connections.POST(request("/api/connections", "POST", {}));
  assert.equal(response.status, 200);
  const [a, b] = (await response.json()).connections;
  assert.equal(a.cards[0].balance, 750);
  assert.equal(a.fetchedAt, "2026-11-28T09:00:00.000Z");
  assert.equal(a.error, null);
  assert.equal(b.cards[0].balance, 500, "the failed connection keeps its last known cards");
  assert.equal(b.fetchedAt, "2026-11-27T12:00:00.000Z");
  assert.equal(b.error, "We couldn’t reach your card details. Please try again.");
});

test("a connection whose token can no longer be decrypted says so on refresh", async (t) => {
  user = users[2];
  plaid.exchange = async () => ({ item_id: "item-k", access_token: "access-sandbox-k" });
  t.after(() => { plaid.exchange = async () => ({ item_id: "item-1", access_token: "access-sandbox-synthetic-1" }); });
  await link();
  const key = process.env.TOKEN_ENCRYPTION_KEY;
  process.env.TOKEN_ENCRYPTION_KEY = randomBytes(32).toString("base64");
  t.after(() => { process.env.TOKEN_ENCRYPTION_KEY = key; });
  const [connection] = (await (await connections.POST(request("/api/connections", "POST", {}))).json()).connections;
  assert.equal(connection.error, "This connection can’t be read anymore. Disconnect it, then connect again.");
});

test("disconnecting revokes the connection at Plaid, then removes it; other people can't touch it", async () => {
  user = users[3];
  plaid.exchange = async () => ({ item_id: "item-d", access_token: "access-sandbox-d" });
  await link();
  user = users[4];
  const foreign = await connections.DELETE(request("/api/connections", "DELETE", { id: "item-d" }));
  assert.equal(foreign.status, 404);
  assert.equal(plaid.removed.includes("access-sandbox-d"), false);
  user = users[3];
  assert.equal((await list()).length, 1, "the owner still has it");
  const response = await connections.DELETE(request("/api/connections", "DELETE", { id: "item-d" }));
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).connections, []);
  assert.equal(plaid.removed.at(-1), "access-sandbox-d", "revoked with the decrypted token");
  assert.deepEqual(await list(), []);
  assert.equal((await connections.DELETE(request("/api/connections", "DELETE", { id: "item-d" }))).status, 404);
});

test("if Plaid can't revoke a connection, it stays", async (t) => {
  user = users[5];
  plaid.exchange = async () => ({ item_id: "item-p", access_token: "access-sandbox-p" });
  await link();
  const original = plaid.remove;
  plaid.remove = async () => { throw new Error("plaid down"); };
  t.after(() => { plaid.remove = original; });
  assert.equal((await connections.DELETE(request("/api/connections", "DELETE", { id: "item-p" }))).status, 502);
  assert.equal((await list()).length, 1);
});

test("disconnecting a connection whose token can't be decrypted removes it with a warning", async (t) => {
  user = users[6];
  plaid.exchange = async () => ({ item_id: "item-u", access_token: "access-sandbox-u" });
  await link();
  const key = process.env.TOKEN_ENCRYPTION_KEY;
  process.env.TOKEN_ENCRYPTION_KEY = randomBytes(32).toString("base64");
  t.after(() => { process.env.TOKEN_ENCRYPTION_KEY = key; });
  const removedBefore = plaid.removed.length;
  const response = await connections.DELETE(request("/api/connections", "DELETE", { id: "item-u" }));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.connections, []);
  assert.match(body.notice, /couldn’t be revoked at Plaid/);
  assert.equal(plaid.removed.length, removedBefore, "nothing could be sent to Plaid");
});

test("if saving a new connection fails, it is revoked at Plaid and nothing is saved", async () => {
  user = users[7];
  // item-1 already belongs to another person, so saving it again violates the unique Plaid Item id.
  plaid.exchange = async () => ({ item_id: "item-1", access_token: "access-sandbox-duplicate" });
  const response = await link();
  assert.equal(response.status, 500);
  assert.equal((await response.json()).error, "We couldn’t save this connection. Please try again.");
  assert.equal(plaid.removed.at(-1), "access-sandbox-duplicate");
  assert.deepEqual(await list(), []);
  user = users[0];
  assert.equal((await list())[0].id, "item-1", "the original owner's connection is untouched");
});

test("only Production connections are accepted; a Sandbox token is refused before reaching Plaid", async (t) => {
  user = users[0];
  let exchanged = false;
  const original = plaid.exchange;
  plaid.exchange = async () => { exchanged = true; return original(); };
  t.after(() => { plaid.exchange = original; });
  for (const publicToken of ["public-sandbox-synthetic", "public-development-synthetic", "public-production-", "not-a-token", 42]) {
    const response = await exchange.POST(request("/api/plaid/exchange", "POST", { publicToken, institution: "Test Bank" }));
    assert.equal(response.status, 400, `refuses ${publicToken}`);
    assert.equal((await response.json()).error, "A valid bank connection is required.");
  }
  assert.equal(exchanged, false);
  assert.equal((await list()).length, 1, "nothing was added");
});

test("Link is opened with Snowball's OAuth return page as the redirect URI", async () => {
  user = users[0];
  const response = await linkToken.POST(request("/api/plaid/link-token", "POST", {}));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).linkToken, "link-production-synthetic");
  assert.equal(plaid.linkTokenOptions.redirect_uri, `${origin}/oauth`);
  assert.equal(plaid.linkTokenOptions.user.client_user_id, users[0]);
  assert.deepEqual(plaid.linkTokenOptions.products, ["liabilities"]);
  assert.deepEqual(plaid.linkTokenOptions.optional_products, ["statements"], "statements are asked once, at link, without failing the connection when they can't be fetched");
  assert.equal(plaid.linkTokenOptions.required_if_supported_products, undefined);
  assert.deepEqual(plaid.linkTokenOptions.statements, lastThreeMonths());
  assert.deepEqual(plaid.linkTokenOptions.additional_consented_products, ["transactions"], "transactions consent is asked up front, billed only on use");
  assert.deepEqual(plaid.linkTokenOptions.transactions, { days_requested: 730 }, "Plaid's maximum history, which can't be raised later");
  assert.equal(plaid.linkTokenOptions.access_token, undefined);
});


test("updating a bank reopens Link once for everything it offers but hasn't allowed", async (t) => {
  user = users[0];
  const original = plaid.access;
  t.after(() => { plaid.access = original; });
  plaid.access = async () => ({ allowed: ["liabilities"], offered: ["liabilities", "statements", "transactions"] });
  assert.equal((await updateLink("item-1")).status, 200);
  let options = plaid.linkTokenOptions;
  assert.equal(options.access_token, "access-sandbox-synthetic-1", "update mode uses the connection's own token");
  assert.deepEqual(options.products, ["statements"]);
  assert.deepEqual(options.statements, lastThreeMonths());
  assert.deepEqual(options.additional_consented_products, ["transactions"]);
  assert.deepEqual(options.transactions, { days_requested: 730 });
  assert.equal(options.redirect_uri, `${origin}/oauth`);

  plaid.access = async () => ({ allowed: ["liabilities"], offered: ["liabilities", "transactions"] });
  assert.equal((await updateLink("item-1")).status, 200);
  options = plaid.linkTokenOptions;
  assert.equal(options.products, undefined, "statements aren't requested from a bank that doesn't offer them");
  assert.equal(options.statements, undefined);
  assert.deepEqual(options.additional_consented_products, ["transactions"]);

  plaid.access = async () => ({ allowed: ["liabilities", "transactions"], offered: ["liabilities", "statements", "transactions"] });
  assert.equal((await updateLink("item-1")).status, 200);
  options = plaid.linkTokenOptions;
  assert.deepEqual(options.products, ["statements"]);
  assert.equal(options.additional_consented_products, undefined, "transactions already allowed");
  assert.equal(options.transactions, undefined, "no history setting when transactions aren't being asked for");
});

test("a bank with nothing left to allow, someone else's bank, or a bad request gets no Link token", async (t) => {
  let created = 0;
  const original = globalThis.__connectionsTestPlaid.linkTokenCreate;
  globalThis.__connectionsTestPlaid.linkTokenCreate = async (options) => { created++; return original(options); };
  const originalAccess = plaid.access;
  plaid.access = async () => ({ allowed: ["liabilities", "statements", "transactions"], offered: ["liabilities", "statements", "transactions"] });
  t.after(() => { globalThis.__connectionsTestPlaid.linkTokenCreate = original; plaid.access = originalAccess; });
  user = users[0];
  const complete = await updateLink("item-1");
  assert.equal(complete.status, 409);
  assert.equal((await complete.json()).error, "This bank already has all the access it offers.");
  user = users[4];
  assert.equal((await updateLink("item-1")).status, 404, "someone else's connection");
  user = users[0];
  assert.equal((await updateLink("item-missing")).status, 404);
  assert.equal((await updateLink(7)).status, 400);
  assert.equal(created, 0, "Plaid was never asked for a token");
});

test("refresh updates each connection's saved access", async (t) => {
  user = users[0];
  const original = plaid.access;
  plaid.access = async () => ({ allowed: ["liabilities", "statements", "transactions"], offered: ["liabilities", "statements", "transactions"] });
  t.after(() => { plaid.access = original; });
  const [connection] = (await (await connections.POST(request("/api/connections", "POST", {}))).json()).connections;
  assert.deepEqual(connection.access, ["liabilities", "statements", "transactions"]);
  assert.deepEqual(connection.offered, ["liabilities", "statements", "transactions"]);
});

test("if Plaid can't report access while linking, the connection is still saved", async (t) => {
  user = users[5];
  const original = plaid.access;
  plaid.access = async () => { throw new Error("plaid down"); };
  t.after(() => { plaid.access = original; });
  plaid.exchange = async () => ({ item_id: "item-a", access_token: "access-sandbox-a" });
  t.after(() => { plaid.exchange = async () => ({ item_id: "item-1", access_token: "access-sandbox-synthetic-1" }); });
  const response = await link();
  assert.equal(response.status, 200);
  const saved = (await response.json()).connections.find((connection) => connection.id === "item-a");
  assert.deepEqual(saved.access, []);
  assert.deepEqual(saved.offered, []);
  assert.equal(saved.cards.length, 1);
});

const recordAccess = (id) => accessRoute.POST(request("/api/connections/access", "POST", { id }));

test("after a consent step, the connection's new access is saved; only for the owner", async (t) => {
  const original = plaid.access;
  plaid.access = async (token) => token === "access-sandbox-synthetic-1"
    ? { allowed: ["liabilities", "statements", "transactions"], offered: ["liabilities", "statements", "transactions"] }
    : { allowed: [], offered: [] };
  t.after(() => { plaid.access = original; });
  user = users[4];
  assert.equal((await recordAccess("item-1")).status, 404, "someone else's connection");
  user = users[0];
  assert.equal((await recordAccess("item-missing")).status, 404);
  assert.equal((await recordAccess(42)).status, 404);
  const response = await recordAccess("item-1");
  assert.equal(response.status, 200);
  const connection = (await response.json()).connections.find((item) => item.id === "item-1");
  assert.deepEqual(connection.access, ["liabilities", "statements", "transactions"]);
});

test("transactions give each card a derived APR on link and refresh, only with transaction access", async (t) => {
  user = users[8];
  const originals = { exchange: plaid.exchange, fetchCards: plaid.fetchCards, transactions: plaid.transactions, access: plaid.access };
  t.after(() => Object.assign(plaid, originals));
  // Three interest charges 30 days apart on $1,000 at 24%, each cycle compounding daily on the balance
  // so far. Each posts the day after its statement closes; the newest statement closed 6 days ago.
  const day = (offset) => new Date(Date.now() - offset * 86_400_000).toISOString().slice(0, 10);
  let balance = 100000;
  const charges = [65, 35, 5].map((offset) => {
    const cents = Math.round(balance * (Math.pow(1 + 0.24 / 365, 30) - 1));
    balance += cents;
    return { accountId: "card-t", date: day(offset), amount: cents / 100, pending: false, category: "BANK_FEES_INTEREST_CHARGE", name: "Interest charge" };
  });
  const calls = [];
  plaid.exchange = async () => ({ item_id: "item-t", access_token: "access-sandbox-t" });
  plaid.fetchCards = async () => ({ cards: [{ id: "card-t", name: "No APR card", mask: null, balance: balance / 100, creditLimit: null, currency: "USD", minimumPayment: 25, dueDate: null, aprs: [],
    statement: { closedOn: day(6), balance: balance / 100, dueOn: day(-20), paidSince: null, interestCharged: null } }], fetchedAt: "2026-11-27T12:00:00.000Z" });
  plaid.transactions = async (...args) => { calls.push(args); return charges; };
  const linked = (await (await link()).json()).connections[0].cards[0];
  assert.ok(Math.abs(linked.derivedApr.percentage - 24) <= 0.02, String(linked.derivedApr.percentage));
  assert.equal(linked.derivedApr.matchesPlaid, null);
  assert.deepEqual(calls[0].slice(0, 2), ["access-sandbox-t", ["card-t"]]);
  assert.deepEqual(calls[0].slice(2), [day(730), day(0)]);
  assert.deepEqual(linked.derivedApr.cycleEnds, [day(6), day(36)]);
  assert.deepEqual(linked.statement, { closedOn: day(6), balance: balance / 100, dueOn: day(-20), paidSince: 0, interestCharged: true }, "statement activity is saved");
  assert.equal(JSON.stringify(await list()).includes("Interest charge"), false, "transactions aren't saved");

  plaid.transactions = async () => { throw new Error("PRODUCT_NOT_READY"); };
  const kept = (await (await connections.POST(request("/api/connections", "POST", {}))).json()).connections[0];
  assert.equal(kept.error, null, "a failed transactions read doesn't fail the refresh");
  assert.deepEqual(kept.cards[0].derivedApr, linked.derivedApr, "the earlier derived APR is kept");

  plaid.access = async () => ({ allowed: ["liabilities"], offered: ["liabilities", "transactions"] });
  plaid.transactions = async (...args) => { calls.push(args); return charges; };
  const withoutAccess = (await (await connections.POST(request("/api/connections", "POST", {}))).json()).connections[0];
  assert.equal(calls.length, 1, "transactions aren't read without access");
  assert.equal(withoutAccess.cards[0].derivedApr ?? null, null);
});

const automaticRefresh = () => connections.POST(request("/api/connections", "POST", { automatic: true }));
// Moves a connection's last refresh attempt into the past, as if time had passed.
const attemptedAgo = (id, hours) => testDb.client.query(
  "update plaid_items set refresh_attempted_at = $1 where plaid_item_id = $2", [new Date(Date.now() - hours * 3_600_000), id]);
// Counts Plaid card fetches while a test runs.
const countFetches = (t) => {
  const original = plaid.fetchCards;
  const counter = { calls: 0 };
  plaid.fetchCards = async (token) => { counter.calls++; return original(token); };
  t.after(() => { plaid.fetchCards = original; });
  return counter;
};
const linkTwo = async (t, prefix) => {
  let next = 1;
  plaid.exchange = async () => ({ item_id: `item-${prefix}${next}`, access_token: `access-sandbox-${prefix}${next++}` });
  t.after(() => { plaid.exchange = async () => ({ item_id: "item-1", access_token: "access-sandbox-synthetic-1" }); });
  await link("Bank A");
  await link("Bank B");
};

test("linking records a refresh attempt, so a new connection isn't due for refresh", async (t) => {
  user = users[9];
  await linkTwo(t, "n");
  const fetches = countFetches(t);
  for (const connection of await list()) assert.ok(Date.now() - Date.parse(connection.refreshAttemptedAt) < 60_000);
  const response = await automaticRefresh();
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.refreshed, false);
  assert.equal(body.connections.length, 2);
  assert.equal(fetches.calls, 0, "Plaid isn't called when nothing is due");
});

test("an automatic refresh refreshes every connection once any one is due", async (t) => {
  user = users[10];
  await linkTwo(t, "a");
  await attemptedAgo("item-a1", 13);
  const fetches = countFetches(t);
  const body = await (await automaticRefresh()).json();
  assert.equal(body.refreshed, true);
  assert.equal(fetches.calls, 2, "both connections, not just the due one");
  for (const connection of body.connections) assert.ok(Date.now() - Date.parse(connection.refreshAttemptedAt) < 60_000);
  assert.equal((await (await automaticRefresh()).json()).refreshed, false, "and then none is due");
  assert.equal(fetches.calls, 2);
});

test("a failed automatic refresh still counts, so it isn't retried within 12 hours", async (t) => {
  user = users[11];
  await linkTwo(t, "f");
  await attemptedAgo("item-f1", 13);
  await attemptedAgo("item-f2", 13);
  const original = plaid.fetchCards;
  let calls = 0;
  plaid.fetchCards = async () => { calls++; throw new Error("institution down"); };
  t.after(() => { plaid.fetchCards = original; });
  const failed = await (await automaticRefresh()).json();
  assert.equal(failed.refreshed, true);
  assert.equal(calls, 2);
  assert.ok(failed.connections.every((connection) => connection.error), "each failure is reported");
  const again = await (await automaticRefresh()).json();
  assert.equal(again.refreshed, false);
  assert.equal(calls, 2, "no retry yet");
  assert.ok(again.connections.every((connection) => connection.error), "the errors stay visible");
  await attemptedAgo("item-f1", 12.5);
  await (await automaticRefresh()).json();
  assert.equal(calls, 4, "retried once 12 hours have passed");
});

test("the Refresh button refreshes even when nothing is due", async (t) => {
  user = users[9];
  const fetches = countFetches(t);
  const body = await (await connections.POST(request("/api/connections", "POST", {}))).json();
  assert.equal(body.refreshed, true);
  assert.equal(fetches.calls, 2);
  const noBody = await connections.POST(new Request(`${origin}/api/connections`, { method: "POST", headers: { origin, host: "127.0.0.1:3000" } }));
  assert.equal(noBody.status, 200, "the button sends no body");
  assert.equal(fetches.calls, 4);
});

test("account actions are refused while another is in progress", async () => {
  user = users[0];
  const store = require("./store.ts");
  await store.withAccountLock(users[0], async () => {
    for (const response of [
      await link(),
      await connections.POST(request("/api/connections", "POST", {})),
      await connections.DELETE(request("/api/connections", "DELETE", { id: "item-1" })),
      await recordAccess("item-1"),
      await automaticRefresh(),
    ]) {
      assert.equal(response.status, 409);
      assert.equal((await response.json()).error, "Another account action is in progress. Please try again shortly.");
    }
  });
});

test("signed-out requests are refused and change nothing", async () => {
  user = undefined;
  assert.equal((await connections.GET()).status, 401);
  assert.equal((await link()).status, 401);
  assert.equal((await connections.POST(request("/api/connections", "POST", {}))).status, 401);
  assert.equal((await connections.DELETE(request("/api/connections", "DELETE", { id: "item-1" }))).status, 401);
  assert.equal((await recordAccess("item-1")).status, 401);
  assert.equal((await updateLink("item-1")).status, 401);
  user = users[0];
  assert.equal((await list()).length, 1);
});
