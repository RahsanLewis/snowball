import { requireUser } from "@/lib/auth";
import { failure, json, RequestError } from "@/lib/http";
import { listStatements } from "@/lib/plaid";
import { statementToken } from "@/lib/statement-access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/statements?connection=<id>&card=<id>: statements for one of the person's cards.
export async function GET(request: Request) {
  try {
    const user = await requireUser();
    const params = new URL(request.url).searchParams;
    const cardId = params.get("card");
    if (!cardId) throw new RequestError("Card not found.", 404);
    const token = await statementToken(user.id, params.get("connection"), cardId);
    return json({ statements: await listStatements(token, cardId) });
  } catch (error) { return failure(error); }
}
