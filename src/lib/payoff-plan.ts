import type { Card, Connection, PayoffPlan, PlanPayment, StatementFacts } from "./types";

export function monthKey(date: Date): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function addMonths(start: string, months: number): string {
  const [year, month] = start.split("-").map(Number);
  return monthKey(new Date(Date.UTC(year, month - 1 + months, 1)));
}

// Use calendar months in UTC, matching stored plan dates and the simulation start.
export function monthsUntilTarget(target: unknown, now = new Date()): number | null {
  if (typeof target !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(target)) return null;
  const [year, month] = target.split("-").map(Number);
  const duration = (year - now.getUTCFullYear()) * 12 + month - now.getUTCMonth() - 1;
  return Number.isInteger(duration) && duration >= 1 && duration <= 1200 ? duration : null;
}

const maxCents = 1_000_000_000_000;
const safeCents = (value: number) => Number.isSafeInteger(value) && value >= 0 && value <= maxCents;
const validApr = (value: number) => Number.isFinite(value) && value >= 0 && value <= 1000;

// One rate balance: cents owed at this APR, plus interest accrued since it was last posted.
type Rate = { type: string; apr: number; cents: number; accrued: number };
type Debt = Omit<PlanPayment, "paymentCents" | "rates"> & {
  minimumCents: number; dueDay: number | null; closeDay: number | null; statement: StatementFacts | null; rates: Rate[];
};

// Splits a card's balance into rate balances, or explains why it can't be done without guessing.
// A reported APR, a 0% promo included, is kept until the bank reports a different one.
// Plaid's per-APR amounts are used only when they add up to the current balance; otherwise the
// whole balance is charged the purchase APR (or the only APR the card has).
function rateBalances(card: Card, balanceCents: number): Rate[] | string {
  if (!card.aprs.length) {
    const derived = card.derivedApr;
    if (derived && validApr(derived.percentage)) return [{ type: "derived_apr", apr: derived.percentage, cents: balanceCents, accrued: 0 }];
    return "APR not reported, and it couldn’t be worked out from interest charges";
  }
  if (card.aprs.some((apr) => !validApr(apr.percentage))) return "APR missing or invalid";
  const amounts = card.aprs.map((apr) => apr.balance);
  if (amounts.every((amount): amount is number => typeof amount === "number" && Number.isFinite(amount) && amount >= 0)) {
    const parts = amounts.map((amount) => Math.round(amount * 100));
    const difference = balanceCents - parts.reduce((sum, cents) => sum + cents, 0);
    if (Math.abs(difference) <= 1 && parts.every(safeCents)) {
      // A one-cent rounding difference goes to the largest part.
      parts[parts.indexOf(Math.max(...parts))] += difference;
      const rates = card.aprs.map((apr, i) => ({ type: apr.type, apr: apr.percentage, cents: parts[i], accrued: 0 })).filter((rate) => rate.cents > 0);
      return rates;
    }
  }
  const purchase = card.aprs.find((apr) => apr.type === "purchase_apr") ?? (card.aprs.length === 1 ? card.aprs[0] : null);
  if (!purchase) return "its balance can’t be matched to one of its APRs";
  return [{ type: purchase.type, apr: purchase.percentage, cents: balanceCents, accrued: 0 }];
}

// The APR a plan ranks the card by: the highest one charged on its balance. With nothing owed, or
// an unknown balance, it's the purchase APR (or the only one). Null when plans couldn't tell either.
export function plannedApr(card: Card): number | null {
  const cents = card.balance !== null && Number.isFinite(card.balance) ? Math.round(card.balance * 100) : 0;
  const rates = cents > 0 ? rateBalances(card, cents)
    : rateBalances({ ...card, aprs: card.aprs.map((apr) => ({ ...apr, balance: null })) }, 0);
  return typeof rates === "string" ? null : Math.max(...rates.map((rate) => rate.apr));
}

function dayOfMonth(date: string | null | undefined): number | null {
  const day = date && /^\d{4}-\d{2}-(\d{2})$/.exec(date)?.[1];
  return day && Number(day) >= 1 && Number(day) <= 31 ? Number(day) : null;
}

function debtsForCalculation(connections: Connection[]): Debt[] {
  const debts: Debt[] = [];
  const issues: string[] = [];
  for (const connection of connections) {
    for (const card of connection.cards) {
      const label = `${card.name} (${connection.institution})`;
      if (card.balance === null || !Number.isFinite(card.balance)) { issues.push(`${label}: balance missing or invalid`); continue; }
      if (card.balance <= 0) continue;
      if (card.currency !== "USD") { issues.push(`${label}: a USD balance is required`); continue; }
      const balanceCents = Math.round(card.balance * 100);
      if (!safeCents(balanceCents) || balanceCents === 0) { issues.push(`${label}: balance is outside the supported range`); continue; }
      const rates = rateBalances(card, balanceCents);
      if (typeof rates === "string") { issues.push(`${label}: ${rates}`); continue; }
      if (card.minimumPayment === null || !Number.isFinite(card.minimumPayment) || card.minimumPayment < 0 || !safeCents(Math.round(card.minimumPayment * 100))) {
        issues.push(`${label}: minimum payment missing or invalid`); continue;
      }
      debts.push({ connectionId: connection.id, cardId: card.id, name: card.name, mask: card.mask, institution: connection.institution,
        apr: Math.max(...rates.map((rate) => rate.apr)), minimumCents: Math.round(card.minimumPayment * 100), dueDay: dayOfMonth(card.dueDate),
        closeDay: dayOfMonth(card.statement?.closedOn), statement: card.statement ?? null, rates });
    }
    if (!connection.cards.length && connection.error) issues.push(`${connection.institution}: card details unavailable`);
  }
  if (issues.length) throw new Error(`A complete estimate needs more card information. ${issues.join("; ")}. Refresh card details, or open each card for what’s missing.`);
  if (!debts.length) throw new Error("Connect a card with a positive USD balance to calculate a payoff plan. There is no debt to model yet.");
  if (!safeCents(debts.reduce((sum, debt) => sum + debt.rates.reduce((total, rate) => total + rate.cents, 0), 0))) {
    throw new Error("The combined balance is outside the supported calculation range.");
  }
  // Stable sort: equal APRs keep institution/card order.
  return debts.sort((a, b) => b.apr - a.apr);
}

const daysInMonth = (key: string) => { const [year, month] = key.split("-").map(Number); return new Date(Date.UTC(year, month, 0)).getUTCDate(); };

// Grace period at the start of a plan. A card starts in grace only on evidence: its latest statement
// charged no interest, and its balance is paid in full by the due date (payments and credits since
// the close count; when the due date is still ahead, the plan's payments by then count too).
// fullInARow counts statements paid in full in a row; two restore grace after a carried balance.
// statementOwedCents is what's left to pay of the latest statement when its due date is ahead.
export type GraceState = { grace: boolean; fullInARow: number; awaitingDue: boolean; statementOwedCents: number };
export function graceAtStart(statement: StatementFacts | null | undefined, now: Date): GraceState {
  const none = { grace: false, fullInARow: 0, awaitingDue: false, statementOwedCents: 0 };
  if (!statement?.closedOn || statement.balance === null || !Number.isFinite(statement.balance) || !statement.dueOn) return none;
  const paidSince = statement.paidSince;
  const remaining = Math.round(statement.balance * 100) - Math.round((paidSince ?? 0) * 100);
  const evidence = statement.interestCharged === false && paidSince !== null;
  if (statement.dueOn > now.toISOString().slice(0, 10)) {
    return { grace: evidence, fullInARow: evidence ? 1 : 0, awaitingDue: true, statementOwedCents: Math.max(0, remaining) };
  }
  const paid = paidSince !== null && remaining <= 0;
  return { ...none, grace: evidence && paid, fullInARow: paid ? (evidence ? 2 : 1) : 0 };
}

// Simulates the plan day by day, as issuers charge interest: each rate balance accrues APR ÷ 365
// daily, compounding, from tomorrow. Payments start next month on each card's due day (the 1st
// when unknown; the month's last day when it's shorter). Interest posts, rounded to the cent, at
// each card's statement close (its closing day from Plaid, or the month's end when unknown), so a
// payoff leaves trailing interest for the next statement. Each card's minimum goes to its
// lowest-APR rate balance first; the rest of the budget goes to the highest-APR rate balance across
// all cards, paid on that card's due day.
//
// Grace (cards with a known closing day only): while a card is in grace, the interest accrued in a
// cycle is waived at its close. A statement not paid in full by its due date ends grace; two
// statements in a row paid in full restore it.
function simulate(debts: Debt[], budget: number, months: number, now: Date) {
  const cards = debts.map((debt) => debt.rates.map((rate) => ({ ...rate })));
  const states = debts.map((debt) => debt.closeDay === null ? graceAtStart(null, now) : graceAtStart(debt.statement, now));
  // Every rate balance, highest APR first, for the extra payment.
  const byApr = cards.flatMap((rates, card) => rates.map((rate) => ({ card, rate }))).sort((a, b) => b.rate.apr - a.rate.apr);
  let interestCents = 0;
  let totalPaidCents = 0;
  let initialPayments: PlanPayment[] = [];
  const accrue = () => { for (const rates of cards) for (const rate of rates) rate.accrued += (rate.cents + rate.accrued) * rate.apr / 36500; };
  const owed = (card: number) => cards[card].reduce((sum, rate) => sum + rate.cents, 0);
  const pay = (card: number, rates: Rate[], cents: number) => {
    let paid = 0;
    for (const rate of rates) { const part = Math.min(cents - paid, rate.cents); rate.cents -= part; paid += part; }
    states[card].statementOwedCents -= paid;
    return paid;
  };
  const close = (card: number) => {
    for (const rate of cards[card]) {
      const cents = states[card].grace ? 0 : Math.round(rate.accrued);
      rate.cents += cents; rate.accrued = 0; interestCents += cents;
    }
    if (debts[card].closeDay !== null) Object.assign(states[card], { statementOwedCents: owed(card), awaitingDue: true });
  };
  const dueCheck = (card: number) => {
    const state = states[card];
    if (debts[card].closeDay === null || !state.awaitingDue) return;
    state.awaitingDue = false;
    if (state.statementOwedCents <= 0) { state.fullInARow++; if (state.fullInARow >= 2) state.grace = true; }
    else { state.fullInARow = 0; state.grace = false; }
  };
  // The end of one day: due-date checks, a day of interest, then statements that close today.
  const endDay = (day: number, days: number, due: number[]) => {
    for (let card = 0; card < debts.length; card++) if (due[card] === day) dueCheck(card);
    accrue();
    for (let card = 0; card < debts.length; card++) if (Math.min(debts[card].closeDay ?? days, days) === day) close(card);
  };
  const dueDays = (days: number) => debts.map((debt) => Math.min(debt.dueDay ?? 1, days));

  const startMonth = monthKey(now);
  const firstDays = daysInMonth(startMonth);
  for (let day = now.getUTCDate() + 1; day <= firstDays; day++) endDay(day, firstDays, dueDays(firstDays));
  for (let month = 1; month <= months; month++) {
    const days = daysInMonth(addMonths(startMonth, month));
    const due = dueDays(days);
    if (debts.reduce((sum, debt, card) => sum + Math.min(debt.minimumCents, owed(card)), 0) > budget) return null;
    const target = byApr.find(({ rate }) => rate.cents > 0);
    const extraDay = target ? due[target.card] : 0;
    const paid = debts.map(() => 0);
    let left = budget;
    for (let day = 1; day <= days; day++) {
      for (let card = 0; card < debts.length; card++) {
        if (due[card] !== day) continue;
        const minimum = pay(card, [...cards[card]].sort((a, b) => a.apr - b.apr), Math.min(debts[card].minimumCents, left));
        paid[card] += minimum; left -= minimum;
      }
      if (day === extraDay) {
        // Keep enough for the minimums still due later this month.
        let extra = left - debts.reduce((sum, debt, card) => due[card] > day ? sum + Math.min(debt.minimumCents, owed(card)) : sum, 0);
        for (const { card, rate } of byApr) {
          if (extra <= 0) break;
          const part = pay(card, [rate], extra);
          paid[card] += part; left -= part; extra -= part;
        }
      }
      endDay(day, days, due);
    }
    totalPaidCents += budget - left;
    if (!safeCents(interestCents) || !safeCents(totalPaidCents) || cards.some((rates) => rates.some((rate) => !safeCents(rate.cents)))) return null;
    if (month === 1) initialPayments = debts.map(({ minimumCents: _minimum, dueDay: _due, closeDay: _close, statement: _statement, rates, ...debt }, card) => ({
      ...debt, rates: rates.map(({ type, apr, cents }) => ({ type, apr, balanceCents: cents })), paymentCents: paid[card] }));
    // Paid off once nothing is owed and no interest is waiting to post (a card in grace has its waived).
    if (cards.every((rates, card) => rates.every((rate) => rate.cents === 0 && (states[card].grace || Math.round(rate.accrued) === 0)))) {
      return { interestCents, totalPaidCents, initialPayments, payoffMonths: month };
    }
  }
  return null;
}

export function calculatePlan(connections: Connection[], duration: number, now = new Date()): Omit<PayoffPlan, "sourceFingerprint"> {
  if (!Number.isInteger(duration) || duration < 1 || duration > 1200) throw new Error("Choose a payoff timeframe from 1 month to 100 years.");
  const debts = debtsForCalculation(connections);
  let low = 0;
  // Paying every balance plus up to 62 days of daily interest is a guaranteed feasible upper bound.
  let high = debts.reduce((sum, debt) => sum + debt.rates.reduce((total, rate) => total + Math.ceil(rate.cents * Math.pow(1 + rate.apr / 36500, 62)), 0), 0);
  if (!safeCents(high)) throw new Error("The required payment is outside the supported calculation range.");
  if (!simulate(debts, high, duration, now)) {
    throw new Error("Your cards can’t be fully paid off by then: interest that builds up before each card’s last payment posts on its next statement. Choose a later month.");
  }
  while (low < high) {
    const middle = low + Math.floor((high - low) / 2);
    if (simulate(debts, middle, duration, now)) high = middle;
    else low = middle + 1;
  }
  const result = simulate(debts, low, duration, now);
  if (!result) throw new Error("Could not calculate a payoff plan within the supported range.");
  const startMonth = monthKey(now);
  return { version: 3, years: Math.floor(duration / 12), months: duration % 12, startMonth, targetMonth: addMonths(startMonth, duration),
    estimatedPayoffMonth: addMonths(startMonth, result.payoffMonths), monthlyBudgetCents: low,
    interestCents: result.interestCents, totalPaidCents: result.totalPaidCents,
    method: "avalanche", initialPayments: result.initialPayments };
}
