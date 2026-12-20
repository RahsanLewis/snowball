import { isDeepStrictEqual } from "node:util";
import { assertSameOrigin, failure, json, readBody, RequestError } from "@/lib/http";
import { cardKey, utcDay } from "@/lib/balance-history";
import { milestones } from "@/lib/pace";
import { cardSetFingerprint, isCurrentPlan } from "@/lib/pace-check";
import { payoffModel, reviewedFigures } from "@/lib/payoff-plan";
import { requireUser } from "@/lib/auth";
import { clearPaceEmails, getPayoffPlan, listBalanceHistory, listConnections, savePayoffPlan, withAccountLock } from "@/lib/store";
import type { PayoffPlan } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const user = await requireUser();
    const saved = await getPayoffPlan(user.id);
    if (!isCurrentPlan(saved)) return json({ plan: null, needsRecalculation: !!saved, stale: false });
    // Out of date when the set of cards changed. Plans saved before pace existed read as out of
    // date too, so saving them again starts their pace.
    return json({ plan: saved, needsRecalculation: false, stale: saved.sourceFingerprint !== cardSetFingerprint(await listConnections(user.id)) });
  } catch (error) { return failure(error); }
}

// Saves a plan at the chosen monthly payment. Everything saved is calculated here, from the saved
// cards; the figures the person reviewed only have to match it. The plan keeps its payoff
// projection as calculated now, which pace is measured against until a plan is saved again.
export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const body = await readBody(request);
    const payment = body.monthlyBudgetCents;
    if (!Object.keys(body).every((key) => ["monthlyBudgetCents", "reviewed"].includes(key))
      || typeof payment !== "number" || !Number.isSafeInteger(payment) || payment <= 0) {
      throw new RequestError("Choose a monthly payment. If this page has been open a while, reload it first.");
    }
    const user = await requireUser();
    return await withAccountLock(user.id, async () => {
      const connections = await listConnections(user.id);
      const now = new Date();
      let estimate;
      let projection;
      try {
        const model = payoffModel(connections, now);
        estimate = model.estimate(payment);
        projection = model.savedProjection(payment);
      } catch (error) { throw new RequestError(error instanceof Error ? error.message : "Couldn’t calculate your plan."); }
      if (!isDeepStrictEqual(body.reviewed, reviewedFigures(estimate))) {
        throw new RequestError("Your card details or the date changed since this page loaded. Reload the page and review the updated plan before saving.", 409);
      }
      const sourceFingerprint = cardSetFingerprint(connections);
      const today = utcDay(now);
      // The journey carries on through saves for the same cards, so milestones can't be earned
      // twice. It starts over when the cards change or once everything has been paid off.
      const earlier = await getPayoffPlan(user.id);
      const kept = isCurrentPlan(earlier) && earlier.journey && earlier.sourceFingerprint === sourceFingerprint
        && !milestones(earlier.journey, connections, await listBalanceHistory(user.id), today).some((milestone) => milestone.kind === "debt_free")
        ? earlier.journey : null;
      const journey = kept ?? { startedOn: today, startingTotalCents: projection[0].cents,
        cards: estimate.initialPayments.map((card) => cardKey(card.connectionId, card.cardId)) };
      const plan: PayoffPlan = { ...estimate, sourceFingerprint, projection, journey };
      await savePayoffPlan(user.id, plan);
      // A newly saved plan is a new line to fall behind, and a new journey has new milestones.
      await clearPaceEmails(user.id, kept ? "behind" : undefined);
      return json({ plan, stale: false, needsRecalculation: false });
    });
  } catch (error) { return failure(error); }
}
