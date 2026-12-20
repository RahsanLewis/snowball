import "server-only";
import { randomBytes } from "node:crypto";
import { and, asc, eq, lt, sql } from "drizzle-orm";
import { authUsers } from "drizzle-orm/supabase";
import { db } from "@/db/client";
import { accountLocks, accountSettings, balanceHistory, paceEmails, payoffPlans, plaidItems } from "@/db/schema";
import { cents, rebuildBalances, utcDay, type HistoryDay } from "@/lib/balance-history";
import { decryptSecret, encryptSecret } from "@/lib/crypto";
import { statementClose, type CardTransaction } from "@/lib/derived-apr";
import type { Card, Connection, PayoffPlan } from "@/lib/types";

// Account data: each person's connections and payoff plan, stored in Postgres. Every
// query is scoped to one user's id, except the scheduled pace check's list of plan holders. Access tokens are encrypted, bound to their
// user and Plaid Item, and decrypted only when a Plaid call needs them.

const tokenContext = (userId: string, connectionId: string) => `${userId}:${connectionId}`;

export async function addConnection(userId: string, connection: { id: string; institution: string; accessToken: string }) {
  await db().insert(plaidItems).values({
    userId, plaidItemId: connection.id, institution: connection.institution, refreshAttemptedAt: new Date(),
    accessTokenCiphertext: encryptSecret(connection.accessToken, tokenContext(userId, connection.id)),
  });
}

// Public connection data only; tokens never leave the store. Oldest first, so card order
// (and equal-APR tie-breaking in plans) stays stable.
export async function listConnections(userId: string): Promise<Connection[]> {
  const rows = await db().select({
    id: plaidItems.plaidItemId, institution: plaidItems.institution, cards: plaidItems.cards,
    fetchedAt: plaidItems.fetchedAt, refreshAttemptedAt: plaidItems.refreshAttemptedAt, error: plaidItems.error, access: plaidItems.access, offered: plaidItems.offered,
  }).from(plaidItems).where(eq(plaidItems.userId, userId)).orderBy(asc(plaidItems.createdAt), asc(plaidItems.plaidItemId));
  return rows.map((row) => ({ ...row, fetchedAt: row.fetchedAt?.toISOString() ?? null, refreshAttemptedAt: row.refreshAttemptedAt?.toISOString() ?? null }));
}

// Records that a refresh of all this person's connections has started, so a failed one still
// waits before the next automatic refresh.
export async function markRefreshAttempted(userId: string, at = new Date()) {
  await db().update(plaidItems).set({ refreshAttemptedAt: at }).where(eq(plaidItems.userId, userId));
}

export async function saveCards(userId: string, connectionId: string, fetched: { cards: Card[]; fetchedAt: string }) {
  await db().update(plaidItems).set({ cards: fetched.cards, fetchedAt: new Date(fetched.fetchedAt), error: null })
    .where(and(eq(plaidItems.userId, userId), eq(plaidItems.plaidItemId, connectionId)));
}

// Records what this person has allowed Snowball to read from the connection, and what its
// institution offers, as Plaid reports them.
export async function saveAccess(userId: string, connectionId: string, access: { allowed: string[]; offered: string[] }) {
  await db().update(plaidItems).set({ access: access.allowed, offered: access.offered })
    .where(and(eq(plaidItems.userId, userId), eq(plaidItems.plaidItemId, connectionId)));
}

// Keeps previously fetched cards, so a failed refresh doesn't hide the last known details.
export async function markConnectionError(userId: string, connectionId: string, error: string) {
  await db().update(plaidItems).set({ error })
    .where(and(eq(plaidItems.userId, userId), eq(plaidItems.plaidItemId, connectionId)));
}

// Saves a connection's balance history after a successful fetch: each card's balance as recorded
// on the fetch day, and, when its transactions were read, the earlier days rebuilt from them.
// A recorded day is never replaced by a rebuilt one.
export async function saveBalanceHistory(userId: string, connectionId: string, fetched: {
  cards: Card[]; fetchedAt: string; transactions: CardTransaction[] | null; from: string;
}) {
  const today = utcDay(new Date(fetched.fetchedAt));
  const withBalance = fetched.cards.filter((card) => card.balance !== null && Number.isFinite(card.balance));
  const recorded = withBalance.map((card) => ({ userId, plaidItemId: connectionId, cardId: card.id, day: today, balanceCents: cents(card.balance!), source: "recorded" as const }));
  if (recorded.length) {
    await db().insert(balanceHistory).values(recorded).onConflictDoUpdate({
      target: [balanceHistory.plaidItemId, balanceHistory.cardId, balanceHistory.day],
      set: { balanceCents: sql`excluded.balance_cents`, source: sql`excluded.source` },
    });
  }
  if (!fetched.transactions) return;
  const transactions = fetched.transactions;
  const rebuilt = withBalance.flatMap((card) => {
    const own = transactions.filter((transaction) => transaction.accountId === card.id);
    // Days up to the latest statement's close come from the statement balance itself.
    return rebuildBalances(cents(card.balance!), own, fetched.from, today, statementClose(card, own))
      .map((entry) => ({ userId, plaidItemId: connectionId, cardId: card.id, day: entry.day, balanceCents: entry.cents, source: "rebuilt" as const }));
  });
  for (let start = 0; start < rebuilt.length; start += 1000) {
    await db().insert(balanceHistory).values(rebuilt.slice(start, start + 1000)).onConflictDoUpdate({
      target: [balanceHistory.plaidItemId, balanceHistory.cardId, balanceHistory.day],
      set: { balanceCents: sql`excluded.balance_cents` },
      setWhere: eq(balanceHistory.source, "rebuilt"),
    });
  }
}

// Every saved day of this person's balance history.
export async function listBalanceHistory(userId: string): Promise<HistoryDay[]> {
  const rows = await db().select({
    connectionId: balanceHistory.plaidItemId, cardId: balanceHistory.cardId, day: balanceHistory.day,
    cents: balanceHistory.balanceCents, source: balanceHistory.source,
  }).from(balanceHistory).where(eq(balanceHistory.userId, userId)).orderBy(asc(balanceHistory.day));
  return rows;
}

export async function removeConnection(userId: string, connectionId: string) {
  await db().delete(plaidItems).where(and(eq(plaidItems.userId, userId), eq(plaidItems.plaidItemId, connectionId)));
}

// Null when this user has no such connection. Throws TOKEN_UNREADABLE when the stored
// token can't be decrypted (for example, TOKEN_ENCRYPTION_KEY changed).
export async function accessTokenFor(userId: string, connectionId: string): Promise<string | null> {
  const [row] = await db().select({ ciphertext: plaidItems.accessTokenCiphertext }).from(plaidItems)
    .where(and(eq(plaidItems.userId, userId), eq(plaidItems.plaidItemId, connectionId)));
  if (!row) return null;
  try { return decryptSecret(row.ciphertext, tokenContext(userId, connectionId)); }
  catch { throw new Error("TOKEN_UNREADABLE"); }
}

// The saved payoff plan, exactly as saved. Older saved shapes are possible; callers check `version`.
export async function getPayoffPlan(userId: string): Promise<PayoffPlan | null> {
  const [row] = await db().select({ plan: payoffPlans.plan }).from(payoffPlans).where(eq(payoffPlans.userId, userId));
  return row?.plan ?? null;
}

// Each person has at most one payoff plan; saving replaces it.
export async function savePayoffPlan(userId: string, plan: PayoffPlan) {
  const updatedAt = new Date();
  await db().insert(payoffPlans).values({ userId, plan, updatedAt })
    .onConflictDoUpdate({ target: payoffPlans.userId, set: { plan, updatedAt } });
}

// Everyone with a saved payoff plan, with the email address they sign in with, for the scheduled
// pace check. The only query that reads across users.
export async function listPlanHolders(): Promise<{ userId: string; email: string | null }[]> {
  return db().select({ userId: payoffPlans.userId, email: authUsers.email }).from(payoffPlans)
    .innerJoin(authUsers, eq(authUsers.id, payoffPlans.userId)).orderBy(asc(payoffPlans.userId));
}

type PaceEmailKind = "behind" | "milestone";

// Marks a pace email as sent before sending it. False when it was already sent, so each goes out once.
export async function claimPaceEmail(userId: string, kind: PaceEmailKind, key: string): Promise<boolean> {
  const rows = await db().insert(paceEmails).values({ userId, kind, key }).onConflictDoNothing().returning({ key: paceEmails.key });
  return rows.length > 0;
}

// Undoes a claim when sending failed, so the next pace check tries again.
export async function releasePaceEmail(userId: string, kind: PaceEmailKind, key: string) {
  await db().delete(paceEmails).where(and(eq(paceEmails.userId, userId), eq(paceEmails.kind, kind), eq(paceEmails.key, key)));
}

// Forgets the pace emails sent: only the behind ones (a newly saved plan starts over), or all of
// them (a new journey).
export async function clearPaceEmails(userId: string, only?: "behind") {
  await db().delete(paceEmails).where(only ? and(eq(paceEmails.userId, userId), eq(paceEmails.kind, only)) : eq(paceEmails.userId, userId));
}

// Pace emails are on until a person turns them off.
export async function paceEmailsEnabled(userId: string): Promise<boolean> {
  const [row] = await db().select({ enabled: accountSettings.paceEmails }).from(accountSettings).where(eq(accountSettings.userId, userId));
  return row?.enabled ?? true;
}

export async function setPaceEmailsEnabled(userId: string, enabled: boolean) {
  await db().insert(accountSettings).values({ userId, paceEmails: enabled })
    .onConflictDoUpdate({ target: accountSettings.userId, set: { paceEmails: enabled } });
}

// The secret in this person's unsubscribe links, created the first time it's needed.
export async function unsubscribeTokenFor(userId: string): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  const [row] = await db().insert(accountSettings).values({ userId, unsubscribeToken: token })
    .onConflictDoUpdate({ target: accountSettings.userId, set: { unsubscribeToken: sql`coalesce(${accountSettings.unsubscribeToken}, excluded.unsubscribe_token)` } })
    .returning({ token: accountSettings.unsubscribeToken });
  return row.token!;
}

// Turns pace emails off for whoever holds this unsubscribe token. False when nobody does.
export async function unsubscribeByToken(token: string): Promise<boolean> {
  const rows = await db().update(accountSettings).set({ paceEmails: false }).where(eq(accountSettings.unsubscribeToken, token)).returning({ userId: accountSettings.userId });
  return rows.length > 0;
}

// Long enough for a Plaid token exchange plus a card fetch (20-second timeout each).
const LOCK_MS = 90_000;

// Runs one account action at a time per user, across restarts and server instances.
// The lock expires on its own, so a crash can't block the account for long.
export async function withAccountLock<T>(userId: string, action: () => Promise<T>, now = new Date()): Promise<T> {
  const lockedUntil = new Date(now.getTime() + LOCK_MS);
  const [lock] = await db().insert(accountLocks).values({ userId, lockedUntil })
    .onConflictDoUpdate({ target: accountLocks.userId, set: { lockedUntil }, setWhere: lt(accountLocks.lockedUntil, now) })
    .returning({ lockedUntil: accountLocks.lockedUntil });
  if (!lock) throw new Error("ACCOUNT_BUSY");
  try { return await action(); }
  finally {
    // Only release our own lock: if it expired and someone else took over, theirs stays.
    await db().delete(accountLocks).where(and(eq(accountLocks.userId, userId), eq(accountLocks.lockedUntil, lockedUntil)));
  }
}
