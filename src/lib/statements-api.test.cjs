const assert = require("node:assert/strict");
const { after, before, test } = require("node:test");
const { registerHooks } = require("node:module");
const { pathToFileURL } = require("node:url");
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const { createTestDb, dbClientModule } = require("./test-db.cjs");

// Supabase and Plaid are faked at their module boundaries; routes, store, and SQL run for real.
let user;
globalThis.__statementsTestAuth = { getClaims: async () => ({ data: user ? { claims: { sub: user } } : null, error: null }) };
const plaid = {
  listed: [],
  downloaded: [],
  list: async (token, accountId) => { plaid.listed.push([token, accountId]); return [{ id: "stmt-nov", year: 2026, month: 11, datePosted: "2026-11-20" }, { id: "stmt-oct", year: 2026, month: 10, datePosted: null }]; },
  download: async (token, id) => { plaid.downloaded.push([token, id]); return Buffer.from("%PDF-1.7 synthetic"); },
};
globalThis.__statementsTestPlaid = plaid;
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@/db/client") return { url: dbClientModule, shortCircuit: true };
    if (specifier === "@/lib/supabase/server") return { url: "data:text/javascript,export async function createClient(){return {auth:globalThis.__statementsTestAuth}}", shortCircuit: true };
    if (specifier === "@/lib/plaid") return { url: "data:text/javascript,export function listStatements(t,a){return globalThis.__statementsTestPlaid.list(t,a)} export function downloadStatement(t,i){return globalThis.__statementsTestPlaid.download(t,i)}", shortCircuit: true };
    if (specifier === "next/server") return nextResolve("next/server.js", context);
    if (specifier.startsWith("@/")) return nextResolve(pathToFileURL(path.join(__dirname, "..", specifier.slice(2)) + ".ts").href, context);
    return nextResolve(specifier, context);
  },
});
const list = require("../app/api/statements/route.ts");
const download = require("../app/api/statements/[connectionId]/[statementId]/route.ts");
const store = require("./store.ts");
hooks.deregister();

const origin = "https://127.0.0.1:3000";
const owner = "00000000-0000-4000-8000-0000000000c1";
const stranger = "00000000-0000-4000-8000-0000000000c2";
const card = { id: "acct-card", name: "Sapphire", mask: "1234", balance: 500, creditLimit: 1000, currency: "USD", minimumPayment: 25, dueDate: "2026-12-15", aprs: [] };
const listFor = (connection, cardId) => list.GET(new Request(`${origin}/api/statements?connection=${encodeURIComponent(connection)}&card=${encodeURIComponent(cardId)}`));
const pdf = (connectionId, statementId) => download.GET(new Request(`${origin}/api/statements/${connectionId}/${statementId}`), { params: Promise.resolve({ connectionId, statementId }) });
let testDb;

before(async () => {
  process.env.APP_ORIGIN = origin;
  process.env.TOKEN_ENCRYPTION_KEY = randomBytes(32).toString("base64");
  testDb = await createTestDb();
  for (const id of [owner, stranger]) await testDb.addUser(id);
  await store.addConnection(owner, { id: "item-chase", institution: "Chase", accessToken: "access-production-chase" });
  await store.saveCards(owner, "item-chase", { cards: [card], fetchedAt: "2026-11-28T12:00:00.000Z" });
  await store.addConnection(owner, { id: "item-citi", institution: "Citi", accessToken: "access-production-citi" });
  await store.saveCards(owner, "item-citi", { cards: [{ ...card, id: "acct-citi" }], fetchedAt: "2026-11-28T12:00:00.000Z" });
});
after(async () => {
  await testDb.close();
  delete globalThis.__statementsTestAuth; delete globalThis.__statementsTestPlaid;
});

test("statements are listed for one card once statement access is allowed", async () => {
  user = owner;
  const before = await listFor("item-chase", "acct-card");
  assert.equal(before.status, 409);
  assert.equal((await before.json()).error, "Allow statement access for this bank first.");
  assert.equal(plaid.listed.length, 0, "Plaid isn't asked without access");
  await store.saveAccess(owner, "item-chase", { allowed: ["liabilities", "statements"], offered: ["liabilities", "statements"] });
  const response = await listFor("item-chase", "acct-card");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual((await response.json()).statements, [
    { id: "stmt-nov", year: 2026, month: 11, datePosted: "2026-11-20" },
    { id: "stmt-oct", year: 2026, month: 10, datePosted: null },
  ]);
  assert.deepEqual(plaid.listed.at(-1), ["access-production-chase", "acct-card"], "only that card's account, with that connection's token");
});

test("statements can't be listed for someone else's connection or a card from another connection", async () => {
  const listedBefore = plaid.listed.length;
  user = stranger;
  assert.equal((await listFor("item-chase", "acct-card")).status, 404);
  user = owner;
  assert.equal((await listFor("item-chase", "acct-citi")).status, 404, "card belongs to a different connection");
  assert.equal((await listFor("item-missing", "acct-card")).status, 404);
  assert.equal((await list.GET(new Request(`${origin}/api/statements?connection=item-chase`))).status, 404);
  assert.equal(plaid.listed.length, listedBefore);
});

test("a statement opens as a PDF that is never cached, only for the connection's owner", async () => {
  user = owner;
  const response = await pdf("item-chase", "stmt-nov");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "application/pdf");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("content-disposition"), "inline");
  assert.equal(Buffer.from(await response.arrayBuffer()).toString(), "%PDF-1.7 synthetic");
  assert.deepEqual(plaid.downloaded.at(-1), ["access-production-chase", "stmt-nov"]);
  const downloadedBefore = plaid.downloaded.length;
  user = stranger;
  assert.equal((await pdf("item-chase", "stmt-nov")).status, 404);
  user = owner;
  assert.equal((await pdf("item-citi", "stmt-nov")).status, 409, "no statement access on that connection");
  assert.equal(plaid.downloaded.length, downloadedBefore);
});

test("signed-out requests are refused", async () => {
  user = undefined;
  assert.equal((await listFor("item-chase", "acct-card")).status, 401);
  assert.equal((await pdf("item-chase", "stmt-nov")).status, 401);
});
