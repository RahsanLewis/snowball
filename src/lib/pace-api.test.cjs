const assert = require("node:assert/strict");
const { test } = require("node:test");
const { registerHooks } = require("node:module");
const { pathToFileURL } = require("node:url");
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const { createTestDb, dbClientModule } = require("./test-db.cjs");

// The signed-in user is faked at the Supabase client; routes, store, and SQL run for real.
let user;
globalThis.__paceTestAuth = { getClaims: async () => ({ data: user ? { claims: { sub: user } } : null, error: null }) };
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@/db/client") return { url: dbClientModule, shortCircuit: true };
    if (specifier === "@/lib/supabase/server") return { url: "data:text/javascript,export async function createClient(){return {auth:globalThis.__paceTestAuth}}", shortCircuit: true };
    if (specifier === "next/server") return nextResolve("next/server.js", context);
    if (specifier.startsWith("@/")) return nextResolve(pathToFileURL(path.join(__dirname, "..", specifier.slice(2)) + ".ts").href, context);
    return nextResolve(specifier, context);
  },
});
const paceRoute = require("../app/api/pace/route.ts");
const planRoute = require("../app/api/payoff-plan/route.ts");
const { paceFor } = require("./pace-check.ts");
const { lastDayOf } = require("./pace.ts");
const { addMonths, monthKey, payoffModel, reviewedFigures } = require("./payoff-plan.ts");
const store = require("./store.ts");
hooks.deregister();

const userA = "00000000-0000-4000-8000-0000000000a1";
const userB = "00000000-0000-4000-8000-0000000000b1";
const untracked = { state: "untracked", toleranceCents: 0, months: [], next: null, milestones: [] };

test("pace API serves the signed-in person's pace, pauses it when cards change, and keeps the journey", async (t) => {
  const previous = process.env.APP_ORIGIN;
  process.env.APP_ORIGIN = "http://127.0.0.1:3000";
  process.env.TOKEN_ENCRYPTION_KEY = randomBytes(32).toString("base64");
  const testDb = await createTestDb();
  await testDb.addUser(userA);
  await testDb.addUser(userB);
  t.after(async () => { if (previous === undefined) delete process.env.APP_ORIGIN; else process.env.APP_ORIGIN = previous; delete globalThis.__paceTestAuth; await testDb.close(); });
  const card = (id, balance) => ({ id, name: `Card ${id}`, mask: null, balance, currency: "USD", creditLimit: 5000, minimumPayment: 25, dueDate: null, aprs: [{ percentage: 24, type: "purchase_apr" }] });
  const setCards = (cards) => store.saveCards(userA, "bank", { cards, fetchedAt: new Date().toISOString() });
  const save = async (monthlyBudgetCents) => {
    const estimate = payoffModel(await store.listConnections(user)).estimate(monthlyBudgetCents);
    const response = await planRoute.POST(new Request("http://127.0.0.1:3000/api/payoff-plan", { method: "POST",
      headers: { origin: "http://127.0.0.1:3000", host: "127.0.0.1:3000", "content-type": "application/json" },
      body: JSON.stringify({ monthlyBudgetCents, reviewed: reviewedFigures(estimate) }) }));
    assert.equal(response.status, 200);
    return (await response.json()).plan;
  };
  const balance = (cardId, day, cents) => testDb.client.query(
    "insert into balance_history (user_id, plaid_item_id, card_id, day, balance_cents, source) values ($1, 'bank', $2, $3, $4, 'rebuilt') on conflict (plaid_item_id, card_id, day) do update set balance_cents = excluded.balance_cents",
    [userA, cardId, day, cents]);

  const signedOut = await paceRoute.GET();
  assert.equal(signedOut.status, 401);
  assert.equal(JSON.stringify(await signedOut.json()).includes("months"), false);

  user = userA;
  assert.deepEqual(await (await paceRoute.GET()).json(), untracked, "no plan, no pace");
  await store.addConnection(userA, { id: "bank", institution: "Bank", accessToken: "synthetic-private-token" });
  await setCards([card("a", 1000), card("b", 1000)]);
  assert.deepEqual(await (await paceRoute.GET()).json(), untracked);

  const plan = await save(20000);
  const start = monthKey(new Date());
  const first = addMonths(start, 1);
  const response = await paceRoute.GET();
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), { state: "tracked", toleranceCents: 1000, months: [], milestones: [],
    next: { month: first, plannedCents: plan.projection[1].cents } }, "tracked from the save, with the first check a month out");
  assert.equal(JSON.stringify(await (await paceRoute.GET()).json()).includes("synthetic-private-token"), false);

  // Two months on: the first payment month ended $500 over the plan, with card a paid off.
  const later = new Date(`${addMonths(start, 2)}-10T12:00:00Z`);
  await balance("a", lastDayOf(first), 0);
  await balance("b", lastDayOf(first), plan.projection[1].cents + 50000);
  const behind = (await paceFor(userA, later)).view;
  assert.deepEqual(behind.months, [{ month: first, plannedCents: plan.projection[1].cents, status: "behind", owedCents: plan.projection[1].cents + 50000, missing: 0 }]);
  assert.deepEqual(behind.milestones, [{ key: "card:bank/a", month: first, kind: "card", cardName: "Card a" }]);
  assert.deepEqual(behind.next, { month: addMonths(start, 2), plannedCents: plan.projection[2].cents });
  assert.deepEqual((await paceFor(userB, later)).view, untracked, "another user has no pace from these cards");

  // Balance changes leave the plan and its pace as they are; a new card pauses pace.
  await setCards([card("a", 0), card("b", 1500)]);
  assert.equal((await paceFor(userA, later)).view.state, "tracked");
  await setCards([card("a", 0), card("b", 1500), card("c", 200)]);
  assert.deepEqual((await paceFor(userA, later)).view, { ...untracked, state: "paused" }, "paused until the plan is saved again");

  // Saving again clears the behind emails already sent; a new journey clears the milestone ones too.
  await setCards([card("a", 1000), card("b", 1000)]);
  assert.equal(await store.claimPaceEmail(userA, "behind", first), true);
  assert.equal(await store.claimPaceEmail(userA, "behind", first), false, "each email is claimed once");
  assert.equal(await store.claimPaceEmail(userA, "milestone", "share:25"), true);
  const again = await save(25000);
  assert.deepEqual(again.journey, plan.journey, "the same cards keep the journey");
  assert.equal(await store.claimPaceEmail(userA, "behind", first), true, "a newly saved plan can report a slip again");
  assert.equal(await store.claimPaceEmail(userA, "milestone", "share:25"), false, "milestones aren't earned twice in one journey");
  await setCards([card("a", 1000), card("b", 1000), card("c", 200)]);
  const wider = await save(25000);
  assert.deepEqual(wider.journey.cards, ["bank/a", "bank/b", "bank/c"]);
  assert.equal(wider.journey.startingTotalCents, 220000);
  assert.equal(await store.claimPaceEmail(userA, "milestone", "share:25"), true, "a new journey has new milestones");

  // Once everything was paid off, the next plan starts a new journey even for the same cards.
  await store.savePayoffPlan(userA, { ...wider, journey: { ...wider.journey, startedOn: "2020-01-15" } });
  for (const id of ["a", "b", "c"]) await balance(id, "2020-01-31", 0);
  await setCards([card("a", 400), card("b", 0), card("c", 0)]);
  const fresh = await save(10000);
  assert.deepEqual(fresh.journey, { startedOn: new Date().toISOString().slice(0, 10), startingTotalCents: 40000, cards: ["bank/a"] });

  user = undefined;
  assert.equal((await paceRoute.GET()).status, 401);
});
