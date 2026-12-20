import "server-only";
import { addDerivedAprs, type CardTransaction } from "@/lib/derived-apr";
import { errorMessage } from "@/lib/http";
import { fetchAccess, fetchCards, fetchTransactions } from "@/lib/plaid";
import { accessTokenFor, markConnectionError, markRefreshAttempted, saveAccess, saveBalanceHistory, saveCards } from "@/lib/store";
import type { Connection } from "@/lib/types";

// Refreshes every one of a person's connections from Plaid: cards, access, derived APRs, and
// balance history. A connection that can't be read keeps its earlier cards and is marked with the
// error. Callers hold the account lock.
export async function refreshConnections(userId: string, current: Connection[]) {
  await markRefreshAttempted(userId);
  await Promise.all(current.map(async ({ id, cards: previous, access: saved }) => {
    let token: string;
    let fetched: Awaited<ReturnType<typeof fetchCards>>;
    try {
      token = (await accessTokenFor(userId, id))!;
      fetched = await fetchCards(token);
    } catch (error) { await markConnectionError(userId, id, errorMessage(error)); return; }
    // Access decides which prompts to show and whether transactions can be read; keep the last known value on failure.
    let allowed = saved;
    try { const access = await fetchAccess(token); allowed = access.allowed; await saveAccess(userId, id, access); } catch {}
    // The transactions read for derived APRs also rebuild balance history.
    const read: { transactions?: CardTransaction[]; from?: string } = {};
    const cards = await addDerivedAprs(fetched.cards, allowed, previous, async (accountIds, from, to) => {
      read.from = from;
      return read.transactions = await fetchTransactions(token, accountIds, from, to);
    });
    try { await saveCards(userId, id, { ...fetched, cards }); }
    catch (error) { await markConnectionError(userId, id, errorMessage(error)); return; }
    // Balance history is secondary: if saving it fails, the refresh still succeeded and the next one fills it in.
    try { await saveBalanceHistory(userId, id, { cards, fetchedAt: fetched.fetchedAt, transactions: read.transactions ?? null, from: read.from ?? fetched.fetchedAt }); }
    catch {}
  }));
}
