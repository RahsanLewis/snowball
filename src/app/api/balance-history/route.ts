import { requireUser } from "@/lib/auth";
import { balanceChanges, balanceSeries, utcDay } from "@/lib/balance-history";
import { failure, json } from "@/lib/http";
import { listBalanceHistory, listConnections } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The signed-in person's balance changes for every card and the total, against a month back, and
// the balance history series their charts draw.
export async function GET() {
  try {
    const user = await requireUser();
    const [connections, history] = await Promise.all([listConnections(user.id), listBalanceHistory(user.id)]);
    const today = utcDay(new Date());
    return json({ ...balanceChanges(connections, history, today), series: balanceSeries(connections, history, today) });
  } catch (error) { return failure(error); }
}
