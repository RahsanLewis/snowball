import { requireUser } from "@/lib/auth";
import { balanceChanges, utcDay } from "@/lib/balance-history";
import { failure, json } from "@/lib/http";
import { listBalanceHistory, listConnections } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The signed-in person's balance changes for every card and the total, for every time frame.
export async function GET() {
  try {
    const user = await requireUser();
    const [connections, history] = await Promise.all([listConnections(user.id), listBalanceHistory(user.id)]);
    return json(balanceChanges(connections, history, utcDay(new Date())));
  } catch (error) { return failure(error); }
}
