const assert = require("node:assert/strict");
const { after, before, test } = require("node:test");
const { registerHooks } = require("node:module");
const { pathToFileURL } = require("node:url");
const path = require("node:path");
const { createTestDb, dbClientModule } = require("./test-db.cjs");

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@/db/client") return { url: dbClientModule, shortCircuit: true };
    if (specifier.startsWith("@/")) return nextResolve(pathToFileURL(path.join(__dirname, "..", specifier.slice(2)) + ".ts").href, context);
    return nextResolve(specifier, context);
  },
});
const store = require("./store.ts");
hooks.deregister();

process.env.TOKEN_ENCRYPTION_KEY = require("node:crypto").randomBytes(32).toString("base64");
const userA = "00000000-0000-4000-8000-00000000000a";
const userB = "00000000-0000-4000-8000-00000000000b";
let testDb;

before(async () => {
  testDb = await createTestDb();
  await testDb.addUser(userA);
  await testDb.addUser(userB);
});
after(() => testDb.close());

test("a second account action is refused while the first runs, and allowed after", async () => {
  await store.withAccountLock(userA, async () => {
    await assert.rejects(store.withAccountLock(userA, async () => "overlap"), /ACCOUNT_BUSY/);
    assert.equal(await store.withAccountLock(userB, async () => "other user"), "other user", "another account is unaffected");
  });
  assert.equal(await store.withAccountLock(userA, async () => "next"), "next");
});

test("an expired lock can be taken over, and its old holder can't release the new one", async () => {
  let started, finishNew, newHolder;
  const newLockHeld = new Promise((resolve) => { started = resolve; });
  // This action began two minutes ago, so its 90-second lock has already run out.
  await store.withAccountLock(userA, async () => {
    newHolder = store.withAccountLock(userA, () => { started(); return new Promise((resolve) => { finishNew = resolve; }); });
    await Promise.race([newLockHeld, newHolder]);
  }, new Date(Date.now() - 120_000));
  // The old action has finished and tried to release; the new lock must still hold.
  await assert.rejects(store.withAccountLock(userA, async () => "overlap"), /ACCOUNT_BUSY/);
  finishNew();
  await newHolder;
  assert.equal(await store.withAccountLock(userA, async () => "free"), "free");
});

test("access tokens are stored encrypted and readable only through their owner's connection", async () => {
  const token = "access-sandbox-synthetic-a";
  await store.addConnection(userA, { id: "item-a", institution: "Test Bank", accessToken: token });
  // Deliberate side-channel check: encryption at rest is only visible in the raw row.
  const { rows } = await testDb.client.query("select access_token_ciphertext from plaid_items where plaid_item_id = $1", ["item-a"]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].access_token_ciphertext.includes(token), false);
  assert.equal(await store.accessTokenFor(userA, "item-a"), token);
  assert.equal(await store.accessTokenFor(userB, "item-a"), null, "another user can't reach it");
});

test("the lock is released when the action fails", async () => {
  await assert.rejects(store.withAccountLock(userA, async () => { throw new Error("boom"); }), /boom/);
  assert.equal(await store.withAccountLock(userA, async () => "free"), "free");
});

test("the Sandbox cleanup migration removes every saved connection and payoff plan", async () => {
  await store.addConnection(userA, { id: "item-sandbox-a", institution: "Test Bank", accessToken: "access-sandbox-old-a" });
  await store.addConnection(userB, { id: "item-sandbox-b", institution: "Test Bank", accessToken: "access-sandbox-old-b" });
  await store.savePayoffPlan(userA, { monthlyPayment: 100 });
  assert.equal((await store.listConnections(userA)).length > 0, true);
  await testDb.applyMigration("0001_remove_sandbox_data");
  assert.deepEqual(await store.listConnections(userA), []);
  assert.deepEqual(await store.listConnections(userB), []);
  assert.equal(await store.getPayoffPlan(userA), null);
});

test("a connection starts with no recorded access, and saving access replaces it for that person only", async () => {
  // access: what the person allowed; offered: what Plaid offers for that bank.
  await store.addConnection(userA, { id: "item-access-a", institution: "Chase", accessToken: "access-production-a" });
  await store.addConnection(userB, { id: "item-access-b", institution: "Chase", accessToken: "access-production-b" });
  const find = async (user, id) => (await store.listConnections(user)).find((connection) => connection.id === id);
  assert.deepEqual((await find(userA, "item-access-a")).access, []);
  assert.deepEqual((await find(userA, "item-access-a")).offered, []);
  await store.saveAccess(userA, "item-access-a", { allowed: ["liabilities", "transactions"], offered: ["liabilities", "statements", "transactions"] });
  assert.deepEqual((await find(userA, "item-access-a")).access, ["liabilities", "transactions"]);
  assert.deepEqual((await find(userA, "item-access-a")).offered, ["liabilities", "statements", "transactions"]);
  await store.saveAccess(userA, "item-access-b", { allowed: ["statements"], offered: ["statements"] });
  assert.deepEqual((await find(userB, "item-access-b")).access, [], "another person's connection is untouched");
  assert.deepEqual((await find(userB, "item-access-b")).offered, []);
});

test("balance history has row-level security and is read only for its owner", async () => {
  const [{ relrowsecurity }] = (await testDb.client.query("select relrowsecurity from pg_class where relname = 'balance_history'")).rows;
  assert.equal(relrowsecurity, true);
  await store.addConnection(userA, { id: "item-history-a", institution: "Chase", accessToken: "access-production-history-a" });
  const fetchedAt = "2026-12-10T15:00:00.000Z";
  await store.saveBalanceHistory(userA, "item-history-a", { cards: [{ id: "card-1", balance: 12.34 }, { id: "card-2", balance: null }], fetchedAt, transactions: null, from: fetchedAt });
  assert.deepEqual(await store.listBalanceHistory(userA), [{ connectionId: "item-history-a", cardId: "card-1", day: "2026-12-10", cents: 1234, source: "recorded" }], "cards without a balance aren't saved");
  assert.deepEqual(await store.listBalanceHistory(userB), []);
});
