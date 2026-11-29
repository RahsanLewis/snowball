import "server-only";
import { RequestError } from "@/lib/http";
import { accessTokenFor, listConnections } from "@/lib/store";

// The token for one of the person's own connections, once statement access is allowed for it.
// Unknown or someone else's connections (or a card not on that connection) are "not found";
// missing statement access is a 409.
export async function statementToken(userId: string, connectionId: string | null, cardId?: string | null): Promise<string> {
  const connection = connectionId ? (await listConnections(userId)).find((item) => item.id === connectionId) : undefined;
  if (!connection) throw new RequestError("Connection not found.", 404);
  if (cardId !== undefined && !connection.cards.some((card) => card.id === cardId)) throw new RequestError("Card not found.", 404);
  if (!connection.access.includes("statements")) throw new RequestError("Allow statement access for this bank first.", 409);
  const token = await accessTokenFor(userId, connection.id);
  if (token === null) throw new RequestError("Connection not found.", 404);
  return token;
}
