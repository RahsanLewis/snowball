import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { assertSameOrigin, failure, json, readBody, RequestError } from "@/lib/http";
import { monthKey, payoffModel, reviewedFigures } from "@/lib/payoff-plan";
import { requireUser } from "@/lib/auth";
import { getPayoffPlan, listConnections, savePayoffPlan, withAccountLock } from "@/lib/store";
import type { Connection } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function fingerprint(connections: Connection[]) {
  return createHash("sha256").update(JSON.stringify(connections.map(({ id, institution, error, cards }) => ({
    id, institution, unavailable: !cards.length && !!error,
    cards: cards.map(({ id, name, mask, balance, currency, minimumPayment, dueDate, aprs, derivedApr, statement }) =>
      ({ id, name, mask, balance, currency, minimumPayment, dueDate, aprs, derivedApr: derivedApr?.percentage ?? null, statement: statement ?? null })),
  })))).digest("hex");
}

export async function GET() {
  try {
    const user = await requireUser();
    const saved = await getPayoffPlan(user.id);
    // Plans from earlier calculators (manual entry, then monthly interest) must be recalculated, not treated as forecasts.
    if (!saved || saved.version !== 3) return json({ plan: null, needsRecalculation: !!saved, stale: false });
    return json({ plan: saved, needsRecalculation: false,
      stale: saved.sourceFingerprint !== fingerprint(await listConnections(user.id)) || saved.startMonth !== monthKey(new Date()) });
  } catch (error) { return failure(error); }
}

// Saves a plan at the chosen monthly payment. Everything saved is calculated here, from the saved
// cards; the figures the person reviewed only have to match it.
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
      let estimate;
      try { estimate = payoffModel(connections, new Date()).estimate(payment); }
      catch (error) { throw new RequestError(error instanceof Error ? error.message : "Couldn’t calculate your plan."); }
      if (!isDeepStrictEqual(body.reviewed, reviewedFigures(estimate))) {
        throw new RequestError("Your card details or the date changed since this page loaded. Reload the page and review the updated plan before saving.", 409);
      }
      const plan = { ...estimate, sourceFingerprint: fingerprint(connections) };
      await savePayoffPlan(user.id, plan);
      return json({ plan, stale: false, needsRecalculation: false });
    });
  } catch (error) { return failure(error); }
}
