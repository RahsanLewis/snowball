import { requireUser } from "@/lib/auth";
import { failure } from "@/lib/http";
import { downloadStatement } from "@/lib/plaid";
import { statementToken } from "@/lib/statement-access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Streams one statement PDF from Plaid to the person who owns the connection. Plaid only
// returns statements for the Item its token belongs to; nothing is stored or cached.
export async function GET(_request: Request, { params }: { params: Promise<{ connectionId: string; statementId: string }> }) {
  try {
    const user = await requireUser();
    const { connectionId, statementId } = await params;
    const pdf = await downloadStatement(await statementToken(user.id, connectionId), statementId);
    return new Response(new Uint8Array(pdf), {
      headers: { "Content-Type": "application/pdf", "Content-Disposition": "inline", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
    });
  } catch (error) { return failure(error); }
}
