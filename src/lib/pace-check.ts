import "server-only";
import { createHash } from "node:crypto";
import { cardKey, utcDay } from "@/lib/balance-history";
import { paceView, type PaceView } from "@/lib/pace";
import { getPayoffPlan, listBalanceHistory, listConnections } from "@/lib/store";
import type { Connection, PayoffPlan } from "@/lib/types";

// Identifies the set of cards a plan was saved with. Balances, rates, and dates aren't part of it:
// those changes are what pace measures.
export function cardSetFingerprint(connections: Connection[]): string {
  return createHash("sha256").update(JSON.stringify(connections.flatMap(({ id, cards }) => cards.map((card) => cardKey(id, card.id))).sort())).digest("hex");
}

// Plans from earlier calculators (manual entry, then monthly interest) must be recalculated.
export const isCurrentPlan = (plan: PayoffPlan | null): plan is PayoffPlan => !!plan && (plan.version === 3 || plan.version === 4);

// One person's pace on a day, from their saved plan, cards, and balance history.
export async function paceFor(userId: string, now: Date): Promise<{ plan: PayoffPlan | null; view: PaceView }> {
  const [saved, connections, history] = await Promise.all([getPayoffPlan(userId), listConnections(userId), listBalanceHistory(userId)]);
  const plan = isCurrentPlan(saved) ? saved : null;
  const outOfDate = !!plan && plan.sourceFingerprint !== cardSetFingerprint(connections);
  return { plan, view: paceView(plan, outOfDate, connections, history, utcDay(now)) };
}
