import { balanceOn, cardKey, type HistoryDay } from "@/lib/balance-history";
import { addMonths } from "@/lib/payoff-plan";
import type { Connection, Journey, PayoffPlan } from "@/lib/types";

// Pace: whether a person is behind, on pace, or ahead of their payoff plan. The total owed on a
// month's last day is compared with the projection the plan had when it was saved. Months and days
// are calendar dates in UTC, like balance history and saved plans.

export type PaceStatus = "behind" | "on_pace" | "ahead";

// On pace means within this share of one monthly payment of the projection.
export const PACE_TOLERANCE = 0.05;
export const toleranceCents = (monthlyPaymentCents: number) => Math.round(monthlyPaymentCents * PACE_TOLERANCE);

export function paceStatus(owedCents: number, plannedCents: number, monthlyPaymentCents: number): PaceStatus {
  const gap = owedCents - plannedCents;
  const tolerance = toleranceCents(monthlyPaymentCents);
  return gap > tolerance ? "behind" : gap < -tolerance ? "ahead" : "on_pace";
}

export function lastDayOf(month: string): string {
  const [year, number] = month.split("-").map(Number);
  return `${month}-${String(new Date(Date.UTC(year, number, 0)).getUTCDate()).padStart(2, "0")}`;
}

function historyByCard(history: HistoryDay[]): Map<string, HistoryDay[]> {
  const byCard = new Map<string, HistoryDay[]>();
  for (const entry of [...history].sort((a, b) => a.day.localeCompare(b.day))) {
    const key = cardKey(entry.connectionId, entry.cardId);
    const list = byCard.get(key);
    if (list) list.push(entry); else byCard.set(key, [entry]);
  }
  return byCard;
}

// Every USD card's balance on a month's last day, keyed by cardKey. A card without one is counted in
// `missing`. A credit balance counts as nothing owed, as it does in a plan.
function monthEndBalances(connections: Connection[], byCard: Map<string, HistoryDay[]>, month: string) {
  const day = lastDayOf(month);
  const cards = new Map<string, number>();
  let missing = 0;
  for (const connection of connections) {
    for (const card of connection.cards) {
      if (card.currency !== "USD") continue;
      const key = cardKey(connection.id, card.id);
      const entry = balanceOn(byCard.get(key) ?? [], day);
      if (entry) cards.set(key, Math.max(0, entry.cents)); else missing++;
    }
  }
  return { cards, missing, totalCents: [...cards.values()].reduce((sum, cents) => sum + cents, 0) };
}

// One pace check. Without a balance for every card on the month's last day there is no status,
// and `missing` says how many cards had none.
export type MonthCheck = { month: string; plannedCents: number }
  & ({ status: PaceStatus; owedCents: number; missing: 0 } | { status: null; owedCents: null; missing: number });

// The pace check of every month that has ended since the plan's first payment month.
export function paceMonths(plan: PayoffPlan, connections: Connection[], history: HistoryDay[], today: string): MonthCheck[] {
  if (!plan.projection) return [];
  const byCard = historyByCard(history);
  const planned = new Map(plan.projection.map((point) => [point.month, point.cents]));
  const checks: MonthCheck[] = [];
  for (let month = addMonths(plan.startMonth, 1); month < today.slice(0, 7); month = addMonths(month, 1)) {
    // After the planned payoff month, the plan has nothing owed.
    const plannedCents = planned.get(month) ?? 0;
    const { missing, totalCents } = monthEndBalances(connections, byCard, month);
    checks.push(missing ? { month, plannedCents, status: null, owedCents: null, missing }
      : { month, plannedCents, status: paceStatus(totalCents, plannedCents, plan.monthlyBudgetCents), owedCents: totalCents, missing: 0 });
  }
  return checks;
}

// A slip is a run of months behind. When the newest check is behind, this is the month the slip
// began: months that couldn't be checked neither start nor end one. Null when the newest check
// isn't behind, including when it couldn't be made.
export function slipStart(checks: MonthCheck[]): string | null {
  if (checks.at(-1)?.status !== "behind") return null;
  let start: string | null = null;
  for (let index = checks.length - 1; index >= 0; index--) {
    const { status, month } = checks[index];
    if (status === "behind") start = month;
    else if (status !== null) break;
  }
  return start;
}

export type Milestone = { key: string; month: string }
  & ({ kind: "card"; cardName: string } | { kind: "share"; paidOff: 25 | 50 | 75 } | { kind: "debt_free" });

// The milestones reached at a month's end since the journey began, each in the first month it was
// true. Months missing a card's balance are skipped, so a milestone is never guessed.
export function milestones(journey: Journey, connections: Connection[], history: HistoryDay[], today: string): Milestone[] {
  const byCard = historyByCard(history);
  const names = new Map(connections.flatMap((connection) => connection.cards.map((card) => [cardKey(connection.id, card.id), card.name] as const)));
  const reached = new Map<string, Milestone>();
  const reach = (milestone: Milestone) => { if (!reached.has(milestone.key)) reached.set(milestone.key, milestone); };
  for (let month = journey.startedOn.slice(0, 7); month < today.slice(0, 7); month = addMonths(month, 1)) {
    const { cards, missing, totalCents } = monthEndBalances(connections, byCard, month);
    if (missing) continue;
    for (const key of journey.cards) {
      if (cards.get(key) === 0) reach({ key: `card:${key}`, month, kind: "card", cardName: names.get(key) ?? "A card" });
    }
    for (const paidOff of [25, 50, 75] as const) {
      if (totalCents * 100 <= journey.startingTotalCents * (100 - paidOff)) reach({ key: `share:${paidOff}`, month, kind: "share", paidOff });
    }
    if (totalCents === 0) reach({ key: "debt_free", month, kind: "debt_free" });
  }
  return [...reached.values()];
}

// What the pace API serves. untracked: no plan, or one saved before pace existed. paused: the plan
// is out of date, so there is nothing to compare until it is saved again.
export type PaceView = {
  state: "untracked" | "paused" | "tracked";
  toleranceCents: number;
  months: MonthCheck[];
  // The next pace check: the month it covers and what the plan has owed at its end. Null once the
  // plan's projection has run out.
  next: { month: string; plannedCents: number } | null;
  milestones: Milestone[];
};

export function paceView(plan: PayoffPlan | null, outOfDate: boolean, connections: Connection[], history: HistoryDay[], today: string): PaceView {
  const none: PaceView = { state: "untracked", toleranceCents: 0, months: [], next: null, milestones: [] };
  if (!plan?.projection || !plan.journey) return none;
  if (outOfDate) return { ...none, state: "paused" };
  const thisMonth = today.slice(0, 7);
  const nextMonth = thisMonth > plan.startMonth ? thisMonth : addMonths(plan.startMonth, 1);
  const point = plan.projection.find((item) => item.month === nextMonth);
  return {
    state: "tracked",
    toleranceCents: toleranceCents(plan.monthlyBudgetCents),
    months: paceMonths(plan, connections, history, today),
    next: point ? { month: point.month, plannedCents: point.cents } : null,
    milestones: milestones(plan.journey, connections, history, today),
  };
}

// The interest the saved plan still had ahead of it on a day, spread evenly within the month.
export function plannedInterestLeft(plan: PayoffPlan, today: string): number | null {
  const points = plan.projection;
  if (!points) return null;
  const month = today.slice(0, 7);
  const at = (key: string) => points.find((point) => point.month === key);
  const end = at(month);
  if (!end) return month < plan.startMonth ? plan.interestCents : 0;
  const start = at(addMonths(month, -1)) ?? end;
  const days = Number(lastDayOf(month).slice(8));
  const posted = start.interestCents + (end.interestCents - start.interestCents) * Number(today.slice(8, 10)) / days;
  return Math.max(0, Math.round(plan.interestCents - posted));
}
