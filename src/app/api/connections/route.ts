import { requireUser } from "@/lib/auth";
import { assertSameOrigin, errorMessage, failure, json, readBody, RequestError } from "@/lib/http";
import { addDerivedAprs, type CardTransaction } from "@/lib/derived-apr";
import { fetchAccess, fetchCards, fetchTransactions, plaid } from "@/lib/plaid";
import { anyDueForRefresh } from "@/lib/refresh";
import { accessTokenFor, listConnections, markConnectionError, markRefreshAttempted, removeConnection, saveAccess, saveBalanceHistory, saveCards, withAccountLock } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try { return json({ connections: await listConnections((await requireUser()).id) }); }
  catch (error) { return failure(error); }
}

// Refreshes every connection. With { automatic: true }, it does so only when at least one connection
// is due for refresh, and otherwise returns the saved connections without calling Plaid.
export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const user = await requireUser();
    // The Refresh button sends no body; automatic refreshes send { automatic: true }.
    const automatic = request.headers.get("content-type")?.startsWith("application/json")
      ? (await readBody(request)).automatic === true : false;
    return await withAccountLock(user.id, async () => {
      const current = await listConnections(user.id);
      if (automatic && !anyDueForRefresh(current)) return json({ connections: current, refreshed: false });
      await markRefreshAttempted(user.id);
      await Promise.all(current.map(async ({ id, cards: previous, access: saved }) => {
        let token: string;
        let fetched: Awaited<ReturnType<typeof fetchCards>>;
        try {
          token = (await accessTokenFor(user.id, id))!;
          fetched = await fetchCards(token);
        } catch (error) { await markConnectionError(user.id, id, errorMessage(error)); return; }
        // Access decides which prompts to show and whether transactions can be read; keep the last known value on failure.
        let allowed = saved;
        try { const access = await fetchAccess(token); allowed = access.allowed; await saveAccess(user.id, id, access); } catch {}
        // The transactions read for derived APRs also rebuild balance history.
        const read: { transactions?: CardTransaction[]; from?: string } = {};
        const cards = await addDerivedAprs(fetched.cards, allowed, previous, async (accountIds, from, to) => {
          read.from = from;
          return read.transactions = await fetchTransactions(token, accountIds, from, to);
        });
        try { await saveCards(user.id, id, { ...fetched, cards }); }
        catch (error) { await markConnectionError(user.id, id, errorMessage(error)); return; }
        // Balance history is secondary: if saving it fails, the refresh still succeeded and the next one fills it in.
        try { await saveBalanceHistory(user.id, id, { cards, fetchedAt: fetched.fetchedAt, transactions: read.transactions ?? null, from: read.from ?? fetched.fetchedAt }); }
        catch {}
      }));
      return json({ connections: await listConnections(user.id), refreshed: true });
    });
  } catch (error) { return failure(error); }
}

export async function DELETE(request: Request) {
  try {
    assertSameOrigin(request);
    const user = await requireUser();
    const { id } = await readBody(request);
    if (typeof id !== "string") throw new RequestError("Connection not found.", 404);
    return await withAccountLock(user.id, async () => {
      let token: string | null;
      try { token = await accessTokenFor(user.id, id); }
      catch (error) {
        if (!(error instanceof Error && error.message === "TOKEN_UNREADABLE")) throw error;
        // Without the token it can't be revoked at Plaid; removing it beats leaving it stuck.
        await removeConnection(user.id, id);
        return json({
          connections: await listConnections(user.id),
          notice: "Institution removed from Snowball, but it couldn’t be revoked at Plaid. It may remain there until it’s cleaned up.",
        });
      }
      if (token === null) throw new RequestError("Connection not found.", 404);
      await plaid().itemRemove({ access_token: token });
      await removeConnection(user.id, id);
      return json({ connections: await listConnections(user.id) });
    });
  } catch (error) { return failure(error); }
}
