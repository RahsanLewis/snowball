import { requireUser } from "@/lib/auth";
import { assertSameOrigin, errorMessage, failure, json, readBody, RequestError } from "@/lib/http";
import { addDerivedAprs, type CardTransaction } from "@/lib/derived-apr";
import { fetchAccess, fetchCards, fetchTransactions, plaid } from "@/lib/plaid";
import { addConnection, listConnections, markConnectionError, saveAccess, saveBalanceHistory, saveCards, withAccountLock } from "@/lib/store";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const user = await requireUser();
    const body = await readBody(request);
    if (typeof body.publicToken !== "string" || !/^public-production-[a-zA-Z0-9-]+$/.test(body.publicToken)) {
      throw new RequestError("A valid bank connection is required.");
    }
    const publicToken = body.publicToken;
    return await withAccountLock(user.id, async () => {
      const { data } = await plaid().itemPublicTokenExchange({ public_token: publicToken });
      const institution = typeof body.institution === "string" ? body.institution.slice(0, 150) : "Connected institution";
      // Save before fetching so temporary data errors do not lose the connection.
      try { await addConnection(user.id, { id: data.item_id, institution, accessToken: data.access_token }); }
      catch {
        // Plaid already created the Item; revoke it so nothing is left behind unsaved.
        await plaid().itemRemove({ access_token: data.access_token }).catch(() => {});
        throw new RequestError("We couldn’t save this connection. Please try again.", 500);
      }
      // Access decides which prompts to show and whether transactions can be read; a refresh records it if this fails.
      let allowed: string[] = [];
      try { const access = await fetchAccess(data.access_token); allowed = access.allowed; await saveAccess(user.id, data.item_id, access); } catch {}
      try {
        const fetched = await fetchCards(data.access_token);
        // The transactions read for derived APRs also rebuild balance history.
        const read: { transactions?: CardTransaction[]; from?: string } = {};
        const cards = await addDerivedAprs(fetched.cards, allowed, [], async (accountIds, from, to) => {
          read.from = from;
          return read.transactions = await fetchTransactions(data.access_token, accountIds, from, to);
        });
        await saveCards(user.id, data.item_id, { ...fetched, cards });
        // Balance history is secondary: if saving it fails, the connection is still saved and the next refresh fills it in.
        try { await saveBalanceHistory(user.id, data.item_id, { cards, fetchedAt: fetched.fetchedAt, transactions: read.transactions ?? null, from: read.from ?? fetched.fetchedAt }); }
        catch {}
      } catch (error) { await markConnectionError(user.id, data.item_id, errorMessage(error)); }
      return json({ connections: await listConnections(user.id) });
    });
  } catch (error) { return failure(error); }
}
