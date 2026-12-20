import "server-only";
import { createHash } from "node:crypto";
import { appUrl } from "@/lib/auth";
import { cardKey, utcDay } from "@/lib/balance-history";
import { behindEmail, milestoneEmail, type Email, type OutgoingEmail } from "@/lib/email";
import { paceView, slipStart, type Milestone, type PaceView } from "@/lib/pace";
import { addMonths, monthKey } from "@/lib/payoff-plan";
import { anyDueForRefresh } from "@/lib/refresh";
import { claimPaceEmail, getPayoffPlan, listBalanceHistory, listConnections, listPlanHolders, paceEmailsEnabled, releasePaceEmail, unsubscribeTokenFor, withAccountLock } from "@/lib/store";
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

// The scheduled pace check: for everyone with a saved plan, refresh their connections when one is
// due, work out their pace, and send the emails that are due. Runs with nobody signed in.
//
// A behind email goes out once per slip, and only when the month that just ended is behind. A
// milestone email goes out for milestones reached in the month that just ended. Neither is sent
// when that month couldn't be checked, when pace is paused, or when the person turned emails off.
export type PaceCheckDeps = {
  refresh: (userId: string, connections: Connection[]) => Promise<void>;
  send: (email: OutgoingEmail) => Promise<void>;
};
export type PaceCheckSummary = { accounts: number; refreshed: number; emails: number; skipped: number; failed: number };

export async function runPaceChecks(now: Date, deps: PaceCheckDeps): Promise<PaceCheckSummary> {
  const summary: PaceCheckSummary = { accounts: 0, refreshed: 0, emails: 0, skipped: 0, failed: 0 };
  for (const { userId, email } of await listPlanHolders()) {
    summary.accounts++;
    try {
      await withAccountLock(userId, async () => {
        const connections = await listConnections(userId);
        if (connections.length && anyDueForRefresh(connections, now)) { await deps.refresh(userId, connections); summary.refreshed++; }
        const { view } = await paceFor(userId, now);
        if (view.state !== "tracked" || !email || !(await paceEmailsEnabled(userId))) return;
        const lastMonth = addMonths(monthKey(now), -1);
        const planUrl = appUrl("/plan");
        // Each email is claimed before it's sent, so it can't go out twice.
        const outgoing: { email: Email; claims: { kind: "behind" | "milestone"; key: string }[] }[] = [];
        const slip = view.months.at(-1)?.month === lastMonth ? slipStart(view.months) : null;
        if (slip && await claimPaceEmail(userId, "behind", slip)) outgoing.push({ email: behindEmail(planUrl), claims: [{ kind: "behind", key: slip }] });
        const reached: Milestone[] = [];
        for (const milestone of view.milestones) {
          if (milestone.month === lastMonth && await claimPaceEmail(userId, "milestone", milestone.key)) reached.push(milestone);
        }
        if (reached.length) outgoing.push({ email: milestoneEmail(reached, planUrl), claims: reached.map(({ key }) => ({ kind: "milestone", key })) });
        if (!outgoing.length) return;
        const unsubscribeUrl = appUrl(`/api/email-preferences?token=${encodeURIComponent(await unsubscribeTokenFor(userId))}`);
        let unsent = 0;
        for (const { email: message, claims } of outgoing) {
          try { await deps.send({ ...message, to: email, unsubscribeUrl }); summary.emails++; }
          catch {
            // Released so the next check tries again.
            for (const { kind, key } of claims) await releasePaceEmail(userId, kind, key);
            unsent++;
          }
        }
        if (unsent) throw new Error("EMAIL_NOT_SENT");
      }, now);
    } catch (error) {
      if (error instanceof Error && error.message === "ACCOUNT_BUSY") summary.skipped++; else summary.failed++;
    }
  }
  return summary;
}
