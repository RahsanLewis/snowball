import { requireUser } from "@/lib/auth";
import { assertSameOrigin, failure, json, readBody, RequestError } from "@/lib/http";
import { fetchAccess } from "@/lib/plaid";
import { accessTokenFor, listConnections, saveAccess, withAccountLock } from "@/lib/store";

export const runtime = "nodejs";

// Called after a person finishes a consent step in Link (update mode), so the connection's
// saved access matches what Plaid now allows.
export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const user = await requireUser();
    const { id } = await readBody(request);
    if (typeof id !== "string") throw new RequestError("Connection not found.", 404);
    return await withAccountLock(user.id, async () => {
      const token = await accessTokenFor(user.id, id);
      if (token === null) throw new RequestError("Connection not found.", 404);
      await saveAccess(user.id, id, await fetchAccess(token));
      return json({ connections: await listConnections(user.id) });
    });
  } catch (error) { return failure(error); }
}
