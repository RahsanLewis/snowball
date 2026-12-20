const assert = require("node:assert/strict");
const { test } = require("node:test");
const { registerHooks } = require("node:module");
const { pathToFileURL } = require("node:url");
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const { createTestDb, dbClientModule } = require("./test-db.cjs");

// The signed-in user is faked at the Supabase client; auth.ts, store.ts, and SQL run for real.
let user;
globalThis.__payoffTestAuth = { getClaims: async () => ({ data: user ? { claims: { sub: user } } : null, error: null }) };
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@/db/client") return { url: dbClientModule, shortCircuit: true };
    if (specifier === "@/lib/supabase/server") return { url: "data:text/javascript,export async function createClient(){return {auth:globalThis.__payoffTestAuth}}", shortCircuit: true };
    if (specifier === "next/server") return nextResolve("next/server.js", context);
    if (specifier.startsWith("@/")) return nextResolve(pathToFileURL(path.join(__dirname, "..", specifier.slice(2)) + ".ts").href, context);
    return nextResolve(specifier, context);
  },
});
const route = require("../app/api/payoff-plan/route.ts");
const { monthKey, payoffModel, reviewedFigures } = require("./payoff-plan.ts");
const store = require("./store.ts");
hooks.deregister();

const userA = "00000000-0000-4000-8000-0000000000a1";
const userB = "00000000-0000-4000-8000-0000000000b1";

test("calculator API computes server-side, protects review, and isolates users", async (t) => {
  const previous = process.env.APP_ORIGIN;
  process.env.APP_ORIGIN = "http://127.0.0.1:3000";
  process.env.TOKEN_ENCRYPTION_KEY = randomBytes(32).toString("base64");
  const testDb = await createTestDb();
  await testDb.addUser(userA);
  await testDb.addUser(userB);
  t.after(async () => { if (previous === undefined) delete process.env.APP_ORIGIN; else process.env.APP_ORIGIN = previous; delete globalThis.__payoffTestAuth; await testDb.close(); });
  // What the Plan page does: calculate from the signed-in user's cards, then send the payment and the figures reviewed.
  const review = async (monthlyBudgetCents = 9000) => {
    const estimate = payoffModel(await store.listConnections(user)).estimate(monthlyBudgetCents);
    return { estimate, body: { monthlyBudgetCents, reviewed: reviewedFigures(estimate) } };
  };
  const input = { monthlyBudgetCents: 9000, reviewed: {} };
  const request = (body = input, extra = {}) => new Request("http://127.0.0.1:3000/api/payoff-plan", { method: "POST", headers: { origin: "http://127.0.0.1:3000", host: "127.0.0.1:3000", "content-type": "application/json", ...extra }, body: JSON.stringify(body) });
  const debt = { id: "card", name: "Test card", mask: "1234", balance: 1000, currency: "USD", creditLimit: 2000, minimumPayment: 25, aprs: [{ percentage: 0, type: "purchase_apr" }] };
  const setDebt = (changes) => store.saveCards(userA, "bank", { cards: [{ ...debt, ...changes }], fetchedAt: "2026-11-27T12:00:00.000Z" });
  const setInterestDebt = (changes) => setDebt({ aprs: [{ percentage: 12, type: "purchase_apr" }], ...changes });
  const signedOutGet = await route.GET();
  assert.equal(signedOutGet.status, 401);
  assert.equal(JSON.stringify(await signedOutGet.json()).includes("plan"), false);
  assert.equal((await route.POST(request(input, { origin: "https://foreign.example" }))).status, 403);
  assert.equal((await route.POST(request({ ...input, monthlyBudgetCents: "9000" }))).status, 400);
  assert.equal((await route.POST(request(input, { "content-type": "text/plain" }))).status, 400);
  assert.equal((await route.POST(request())).status, 401);
  user = userA;
  assert.deepEqual(await (await route.GET()).json(), { plan: null, stale: false, needsRecalculation: false }, "rejected and signed-out requests never write account data");
  assert.deepEqual(await store.listConnections(userA), []);
  await store.addConnection(userA, { id: "bank", institution: "Bank", accessToken: "synthetic-private-token" });
  await setDebt({});
  const zero = await route.POST(request((await review()).body));
  assert.equal(zero.status, 200, "a reported 0% purchase APR is planned like any other APR");
  assert.equal((await zero.json()).plan.interestCents, 0);
  await setInterestDebt({});
  const { estimate, body: save } = await review();
  const before = await store.getPayoffPlan(userA);
  for (const payment of [0, -9000, 90.5, 2 ** 53, null, "9000", undefined]) {
    assert.equal((await route.POST(request({ ...save, monthlyBudgetCents: payment }))).status, 400);
  }
  for (const payment of [2400, 200000]) assert.equal((await route.POST(request({ ...save, monthlyBudgetCents: payment }))).status, 400, "outside the payments a plan can have");
  for (const field of [{ method: "thaw" }, { interestCents: 1 }, { sourceFingerprint: "forged" }, { action: "save" }, { targetMonth: "2027-12" }]) assert.equal((await route.POST(request({ ...save, ...field }))).status, 400);
  assert.equal((await route.POST(request({ ...save, monthlyBudgetCents: 9500 }))).status, 409, "a payment other than the one reviewed");
  for (const forged of [{ interestCents: 1 }, { totalPaidCents: 1 }, { payoffMonth: "2027-01" }, { startMonth: "2020-01" }, { firstMonthCents: [1] }, { extra: 1 }]) {
    assert.equal((await route.POST(request({ ...save, reviewed: { ...save.reviewed, ...forged } }))).status, 409);
  }
  for (const reviewed of [undefined, null, "forged", {}]) assert.equal((await route.POST(request({ ...save, reviewed }))).status, 409);
  assert.deepEqual(await store.getPayoffPlan(userA), before, "a refused save never changes the plan");
  const response = await route.POST(request(save));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const result = await response.json();
  assert.equal(result.stale, false);
  const { sourceFingerprint, projection, journey, ...savedEstimate } = result.plan;
  assert.deepEqual(savedEstimate, estimate, "the server's own calculation is what's saved");
  assert.ok(sourceFingerprint);
  assert.equal(result.plan.version, 4);
  assert.deepEqual(projection, payoffModel(await store.listConnections(user)).savedProjection(9000), "the payoff projection is frozen with the plan");
  assert.equal(projection.at(-1).month, result.plan.estimatedPayoffMonth);
  assert.deepEqual(journey, { startedOn: new Date().toISOString().slice(0, 10), startingTotalCents: 100000, cards: ["bank/card"] }, "the journey began with the first plan saved for these cards");
  assert.equal(result.plan.method, "avalanche");
  assert.equal(result.plan.monthlyBudgetCents, 9000);
  assert.equal(result.plan.startMonth, monthKey(new Date()));
  assert.equal(JSON.stringify(result).includes("synthetic-private-token"), false);
  const saved = await (await route.GET()).json();
  assert.deepEqual(saved.plan, result.plan);
  assert.equal(saved.stale, false);
  await store.savePayoffPlan(userA, { ...saved.plan, startMonth: "2020-01" });
  const oldEstimate = await (await route.GET()).json();
  assert.equal(oldEstimate.stale, false, "a new month doesn't put a plan out of date");
  assert.equal(oldEstimate.plan.estimatedPayoffMonth, saved.plan.estimatedPayoffMonth, "reading an older plan never moves its payoff month");
  await store.savePayoffPlan(userA, saved.plan);
  await store.withAccountLock(userA, async () => {
    assert.equal((await route.POST(request(save))).status, 409);
  });
  await setInterestDebt({ balance: 1200 });
  const moved = await (await route.GET()).json();
  assert.equal(moved.stale, false, "a balance change doesn't put a plan out of date: pace measures it");
  assert.deepEqual(moved.plan, saved.plan, "the saved plan and its projection stay as they were");
  await setInterestDebt({ balance: 1200, minimumPayment: 30, dueDate: "2027-01-09", aprs: [{ percentage: 19, type: "purchase_apr" }] });
  assert.equal((await (await route.GET()).json()).stale, false, "nor do rate, minimum, or due date changes");
  await setInterestDebt({ balance: 1200 });
  assert.equal((await route.POST(request(save))).status, 409);
  assert.deepEqual(await store.getPayoffPlan(userA), saved.plan, "a save reviewed with earlier balances preserves the existing plan");
  const { body: updatedSave } = await review();
  const updated = await (await route.POST(request(updatedSave))).json();
  assert.equal(updated.plan.monthlyBudgetCents, saved.plan.monthlyBudgetCents, "updating a plan keeps its payment");
  assert.ok(updated.plan.estimatedPayoffMonth > saved.plan.estimatedPayoffMonth, "a higher balance moves the payoff month later");
  assert.equal(updated.plan.projection[0].cents, 120000, "saving again freezes a new projection");
  assert.deepEqual(updated.plan.journey, saved.plan.journey, "saving again for the same cards keeps the journey");
  // Only a change to the set of cards puts a plan out of date.
  const second = { ...debt, id: "second", name: "Second card", balance: 300, aprs: [{ percentage: 12, type: "purchase_apr" }] };
  await store.saveCards(userA, "bank", { cards: [{ ...debt, balance: 1200, aprs: [{ percentage: 12, type: "purchase_apr" }] }, second], fetchedAt: "2026-11-27T12:00:00.000Z" });
  assert.equal((await (await route.GET()).json()).stale, true, "a new card puts the plan out of date");
  const widened = await (await route.POST(request((await review()).body))).json();
  assert.equal(widened.stale, false);
  assert.deepEqual(widened.plan.journey, { startedOn: new Date().toISOString().slice(0, 10), startingTotalCents: 150000, cards: ["bank/card", "bank/second"] }, "a different set of cards starts a new journey");
  await setInterestDebt({ balance: 1200 });
  assert.equal((await (await route.GET()).json()).stale, true, "a removed card puts the plan out of date");
  assert.equal((await (await route.POST(request(updatedSave))).json()).stale, false);
  const legacy = { ...updated.plan, version: 3, sourceFingerprint: "saved-before-pace" };
  delete legacy.projection; delete legacy.journey;
  await store.savePayoffPlan(userA, legacy);
  assert.deepEqual(await (await route.GET()).json(), { plan: legacy, needsRecalculation: false, stale: true }, "a plan saved before pace existed stays readable and asks to be saved again");
  await store.savePayoffPlan(userA, updated.plan);
  await setInterestDebt({ balance: 1200, minimumPayment: null });
  assert.equal((await route.POST(request(updatedSave))).status, 400);
  assert.deepEqual(await store.getPayoffPlan(userA), updated.plan);
  await setInterestDebt({ balance: 1200 });
  user = undefined;
  assert.equal((await route.GET()).status, 401);
  assert.equal((await route.POST(request())).status, 401);
  user = userB;
  assert.deepEqual(await store.listConnections(userB), [], "another user never sees these cards");
  assert.equal(await store.getPayoffPlan(userB), null);
  assert.equal((await (await route.GET()).json()).plan, null, "another user never sees this plan");
  assert.equal((await route.POST(request())).status, 400);
  user = userA;
  assert.deepEqual((await (await route.GET()).json()).plan, updated.plan, "signing back in returns the same user's data");
  await store.savePayoffPlan(userA, { years: 2, months: 0, method: "snowball", monthlyBudgetCents: 1 });
  assert.deepEqual(await (await route.GET()).json(), { plan: null, stale: false, needsRecalculation: true });
  await store.savePayoffPlan(userA, { ...updated.plan, version: 2 });
  assert.deepEqual(await (await route.GET()).json(), { plan: null, stale: false, needsRecalculation: true }, "a plan from the monthly-interest calculator asks to be recalculated");
  assert.equal(await store.accessTokenFor(userA, "bank"), "synthetic-private-token");
});
