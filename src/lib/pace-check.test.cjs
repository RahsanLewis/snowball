const assert = require("node:assert/strict");
const { test } = require("node:test");
const { registerHooks } = require("node:module");
const { pathToFileURL } = require("node:url");
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const { createTestDb, dbClientModule } = require("./test-db.cjs");

// Supabase sign-in, Plaid, and SMTP are faked at their module boundaries; routes, store, and SQL run for real.
let user;
globalThis.__paceCheckTestAuth = { getClaims: async () => ({ data: user ? { claims: { sub: user } } : null, error: null }) };
const smtp = { sent: [], fail: false, transports: [] };
globalThis.__paceCheckTestMailer = { createTransport: (options) => { smtp.transports.push(options); return {
  sendMail: async (message) => { if (smtp.fail) throw new Error("smtp refused: password hunter2"); smtp.sent.push(message); },
  close() {},
}; } };
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@/db/client") return { url: dbClientModule, shortCircuit: true };
    if (specifier === "@/lib/supabase/server") return { url: "data:text/javascript,export async function createClient(){return {auth:globalThis.__paceCheckTestAuth}}", shortCircuit: true };
    if (specifier === "@/lib/plaid") return { url: "data:text/javascript,export function plaid(){throw new Error('no plaid in this test')} export function fetchCards(){throw new Error('no plaid in this test')} export function fetchAccess(){throw new Error('no plaid in this test')} export function fetchTransactions(){throw new Error('no plaid in this test')}", shortCircuit: true };
    if (specifier === "nodemailer") return { url: "data:text/javascript,export default globalThis.__paceCheckTestMailer", shortCircuit: true };
    if (specifier === "next/server") return nextResolve("next/server.js", context);
    if (specifier.startsWith("@/")) return nextResolve(pathToFileURL(path.join(__dirname, "..", specifier.slice(2)) + ".ts").href, context);
    return nextResolve(specifier, context);
  },
});
const cronRoute = require("../app/api/cron/pace/route.ts");
const preferencesRoute = require("../app/api/email-preferences/route.ts");
const planRoute = require("../app/api/payoff-plan/route.ts");
const { behindEmail, emailConfigured, milestoneEmail, sendEmail } = require("./email.ts");
const { runPaceChecks } = require("./pace-check.ts");
const { lastDayOf } = require("./pace.ts");
const { addMonths, monthKey, payoffModel, reviewedFigures } = require("./payoff-plan.ts");
const store = require("./store.ts");
hooks.deregister();

const userA = "00000000-0000-4000-8000-0000000000a1";
const userB = "00000000-0000-4000-8000-0000000000b1";
const smtpKeys = ["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASSWORD", "EMAIL_FROM", "CRON_SECRET", "APP_ORIGIN"];

test("pace emails carry no amounts, card names, or bank names", () => {
  const url = "https://snowball.example/plan";
  const behind = behindEmail(url);
  assert.match(behind.subject, /behind/);
  assert.ok(behind.text.includes(url));
  const milestones = [
    { key: "card:bank/a", month: "2027-01", kind: "card", cardName: "Sapphire Secret" },
    { key: "card:bank/b", month: "2027-01", kind: "card", cardName: "Other Secret" },
    { key: "share:25", month: "2027-01", kind: "share", paidOff: 25 },
    { key: "share:50", month: "2027-01", kind: "share", paidOff: 50 },
  ];
  const reached = milestoneEmail(milestones, url);
  assert.equal(reached.text, `Your debt is down by half.\nYour debt is down by a quarter.\nYou’ve paid off a card.\n\nOpen your plan: ${url}`, "biggest news first, and two cards read once");
  const debtFree = milestoneEmail([...milestones, { key: "debt_free", month: "2027-01", kind: "debt_free" }], url);
  assert.equal(debtFree.subject, "You’re debt-free");
  assert.equal(debtFree.text, `You’re debt-free. Every card is paid off.\n\nOpen your plan: ${url}`, "debt-free says it all");
  for (const email of [behind, reached, debtFree]) {
    const words = `${email.subject} ${email.text}`.replace(url, "");
    assert.equal(/[$\d]|Secret|bank/i.test(words), false, words);
  }
});

test("the scheduled pace check refreshes, emails once per slip and milestone, and respects the switch", async (t) => {
  const previous = Object.fromEntries(smtpKeys.map((key) => [key, process.env[key]]));
  for (const key of smtpKeys) delete process.env[key];
  process.env.APP_ORIGIN = "http://127.0.0.1:3000";
  process.env.TOKEN_ENCRYPTION_KEY = randomBytes(32).toString("base64");
  const testDb = await createTestDb();
  // Supabase's auth.users has the email address; the test table needs the column.
  await testDb.client.exec("alter table auth.users add column email text");
  await testDb.addUser(userA);
  await testDb.addUser(userB);
  await testDb.client.query("update auth.users set email = $2 where id = $1", [userA, "a@example.com"]);
  await testDb.client.query("update auth.users set email = $2 where id = $1", [userB, "b@example.com"]);
  t.after(async () => {
    for (const key of smtpKeys) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]; }
    delete globalThis.__paceCheckTestAuth; delete globalThis.__paceCheckTestMailer; await testDb.close();
  });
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
  const balance = (cardId, month, cents) => testDb.client.query(
    "insert into balance_history (user_id, plaid_item_id, card_id, day, balance_cents, source) values ($1, 'bank', $2, $3, $4, 'rebuilt') on conflict (plaid_item_id, card_id, day) do update set balance_cents = excluded.balance_cents",
    [userA, cardId, lastDayOf(month), cents]);
  // A month ends with this total owed: card a keeps $100 and card b has the rest.
  const monthEnds = async (offset, total) => { await balance("a", month(offset), 10000); await balance("b", month(offset), total - 10000); };
  const sent = [];
  const refreshed = [];
  let sendFails = false;
  const deps = {
    refresh: async (userId, connections) => { refreshed.push([userId, connections.map((connection) => connection.id)]); await store.markRefreshAttempted(userId, new Date("2100-01-01T00:00:00Z")); },
    send: async (email) => { if (sendFails) throw new Error("EMAIL_NOT_SENT"); sent.push(email); },
  };
  const start = monthKey(new Date());
  const month = (offset) => addMonths(start, offset);
  // The check runs on the 2nd of a month, so the month before is the one that just ended.
  const run = (offset) => runPaceChecks(new Date(`${month(offset)}-02T06:00:00Z`), deps);

  assert.deepEqual(await run(2), { accounts: 0, refreshed: 0, emails: 0, skipped: 0, failed: 0 }, "nobody has a plan yet");

  user = userA;
  await store.addConnection(userA, { id: "bank", institution: "Private Bank", accessToken: "synthetic-private-token" });
  await setCards([card("a", 1000), card("b", 1000)]);
  await testDb.client.query("update plaid_items set refresh_attempted_at = '2020-01-01', fetched_at = '2020-01-01'");
  const plan = await save(20000);
  user = undefined;
  const planned = (offset) => plan.projection[offset].cents;

  // Month 1 ends on pace: the due connection is refreshed, and nothing is sent.
  await monthEnds(1, planned(1));
  assert.deepEqual(await run(2), { accounts: 1, refreshed: 1, emails: 0, skipped: 0, failed: 0 });
  assert.deepEqual(refreshed, [[userA, ["bank"]]], "a connection due for refresh is refreshed first");
  assert.deepEqual(sent, [], "being on pace sends nothing");
  assert.equal((await run(2)).refreshed, 0, "a connection refreshed within 12 hours isn't refreshed again");

  // Month 2 ends $500 over the plan: one behind email, however often the check runs.
  await monthEnds(2, planned(2) + 50000);
  assert.deepEqual(await run(3), { accounts: 1, refreshed: 0, emails: 1, skipped: 0, failed: 0 });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, "a@example.com");
  assert.match(sent[0].subject, /behind/);
  assert.match(sent[0].unsubscribeUrl, /^http:\/\/127\.0\.0\.1:3000\/api\/email-preferences\?token=[\w-]{43}$/);
  assert.equal(/[$\d]|Card a|Private Bank/.test(`${sent[0].subject} ${sent[0].text}`.replace("http://127.0.0.1:3000/plan", "")), false, "no figures, card names, or bank names");
  assert.equal((await run(3)).emails, 0, "the same check on a later day sends nothing more");
  // Month 3 still behind: the same slip, so no second email.
  await monthEnds(3, planned(3) + 50000);
  assert.equal((await run(4)).emails, 0, "once per slip");
  // Month 4 back on pace, and the debt is down by a quarter: only the milestone is emailed.
  assert.ok(planned(3) + 50000 > 150000 && planned(4) <= 150000 && planned(4) > 100000, "the plan passes three quarters of the starting total in month 4");
  await monthEnds(4, planned(4));
  assert.equal((await run(5)).emails, 1);
  assert.equal(sent.length, 2);
  assert.equal(sent[1].text, "Your debt is down by a quarter.\n\nOpen your plan: http://127.0.0.1:3000/plan");
  // Month 5 behind again: a new slip.
  await monthEnds(5, planned(5) + 50000);
  assert.equal((await run(6)).emails, 1, "a later slip emails again");
  assert.equal(sent.length, 3);
  assert.match(sent[2].subject, /behind/);
  // A milestone from a month that ended earlier isn't emailed late.
  await testDb.client.query("delete from pace_emails where kind = 'milestone'");
  assert.equal((await run(6)).emails, 0, "only milestones reached in the month that just ended are emailed");

  // Month 6 can't be checked (card b has no balance): no pace, no email.
  await balance("a", month(6), 10000);
  assert.equal((await run(7)).emails, 0, "a month that couldn't be checked sends nothing");

  // Month 7: down by half, still behind in the same slip. The milestone email goes out; a failed send is retried.
  assert.ok(planned(7) + 1000 < 100000);
  await monthEnds(7, 100000);
  sendFails = true;
  assert.deepEqual(await run(8), { accounts: 1, refreshed: 0, emails: 0, skipped: 0, failed: 1 });
  sendFails = false;
  assert.deepEqual(await run(8), { accounts: 1, refreshed: 0, emails: 1, skipped: 0, failed: 0 }, "an email that couldn't be sent goes out at the next check");
  assert.equal(sent.at(-1).subject, "You’ve reached a milestone on your payoff plan");
  assert.equal(sent.at(-1).text, "Your debt is down by half.\n\nOpen your plan: http://127.0.0.1:3000/plan");
  assert.equal((await run(8)).emails, 0, "each milestone is emailed once");

  // Pace emails turned off through the unsubscribe link: nothing more is sent.
  const link = sent.at(-1).unsubscribeUrl;
  assert.equal((await preferencesRoute.GET(new Request("http://127.0.0.1:3000/api/email-preferences"))).status, 404);
  assert.equal((await preferencesRoute.GET(new Request("http://127.0.0.1:3000/api/email-preferences?token=wrong"))).status, 404);
  assert.equal(await store.paceEmailsEnabled(userA), true, "a wrong token changes nothing");
  const off = await preferencesRoute.GET(new Request(link));
  assert.equal(off.status, 200);
  assert.match(await off.text(), /Pace emails are off/);
  assert.equal(await store.paceEmailsEnabled(userA), false);
  assert.equal(await store.paceEmailsEnabled(userB), true, "only the token's owner is unsubscribed");
  await balance("a", month(8), 0); await balance("b", month(8), 0);
  assert.equal((await run(9)).emails, 0, "nothing is sent while pace emails are off");
  // Turned back on (as the Account page does), and one-click unsubscribe works by POST.
  await store.setPaceEmailsEnabled(userA, true);
  assert.equal(await store.unsubscribeTokenFor(userA), new URL(link).searchParams.get("token"), "the unsubscribe token stays the same");
  assert.equal((await run(9)).emails, 1);
  assert.equal(sent.at(-1).subject, "You’re debt-free");
  assert.equal((await preferencesRoute.POST(new Request(link, { method: "POST" }))).status, 200);
  assert.equal(await store.paceEmailsEnabled(userA), false);
  await store.setPaceEmailsEnabled(userA, true);

  // A plan that's out of date is paused: no emails. So is an account that's busy.
  const before = sent.length;
  await setCards([card("a", 0), card("b", 0), card("c", 900)]);
  await monthEnds(9, 90000);
  assert.equal((await run(10)).emails, 0, "paused while the plan is out of date");
  await store.withAccountLock(userA, async () => {
    assert.deepEqual(await runPaceChecks(new Date(), deps), { accounts: 1, refreshed: 0, emails: 0, skipped: 1, failed: 0 }, "an account in the middle of another action is skipped");
  });
  assert.equal(sent.length, before);

  // The route answers only with the secret, and reports counts only.
  const cron = (headers = {}) => cronRoute.POST(new Request("http://127.0.0.1:3000/api/cron/pace", { method: "POST", headers }));
  const secret = randomBytes(32).toString("base64url");
  assert.equal((await cron({ authorization: `Bearer ${secret}` })).status, 404, "without a configured secret the route answers nobody");
  process.env.CRON_SECRET = "short";
  assert.equal((await cron({ authorization: "Bearer short" })).status, 404, "a short secret is refused");
  process.env.CRON_SECRET = secret;
  for (const headers of [{}, { authorization: secret }, { authorization: `Bearer ${secret}x` }, { authorization: `Bearer ${secret.slice(1)}` }, { "x-cron-secret": secret }]) {
    assert.equal((await cron(headers)).status, 404);
  }
  const ok = await cron({ authorization: `Bearer ${secret}` });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("cache-control"), "no-store");
  assert.deepEqual(Object.keys(await ok.json()).sort(), ["accounts", "emails", "failed", "refreshed", "skipped"]);

  // SMTP: refused without settings; with them, the message and its unsubscribe headers go out, and errors hide details.
  const message = { to: "a@example.com", subject: "Subject", text: "Body", unsubscribeUrl: link };
  assert.equal(emailConfigured(), false);
  await assert.rejects(sendEmail(message), /EMAIL_NOT_CONFIGURED/);
  Object.assign(process.env, { SMTP_HOST: "smtp.example.com", SMTP_USER: "mailer", SMTP_PASSWORD: "hunter2", EMAIL_FROM: "Snowball <pace@example.com>" });
  assert.equal(emailConfigured(), true);
  await sendEmail(message);
  assert.deepEqual(smtp.transports.at(-1), { host: "smtp.example.com", port: 587, secure: false, requireTLS: true, auth: { user: "mailer", pass: "hunter2" }, connectionTimeout: 20000, socketTimeout: 20000 });
  assert.deepEqual(smtp.sent.at(-1), { from: "Snowball <pace@example.com>", to: "a@example.com", subject: "Subject", text: `Body\n\nTo stop these emails: ${link}`,
    headers: { "List-Unsubscribe": `<${link}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } });
  process.env.SMTP_PORT = "465";
  await sendEmail(message);
  assert.equal(smtp.transports.at(-1).secure, true, "port 465 uses TLS from the start");
  smtp.fail = true;
  await assert.rejects(sendEmail(message), (error) => error.message === "EMAIL_NOT_SENT", "SMTP errors never carry server details");
});
