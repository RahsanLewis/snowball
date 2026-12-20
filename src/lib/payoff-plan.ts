import type { Card, Connection, PayoffPlan, PlanPayment, SavedProjectionPoint, StatementFacts } from "./types";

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
  // The total owed at the end of each month, for the payoff projection.
  const monthEndCents: number[] = [];
  // The interest posted so far at the end of each month.
  const monthEndInterestCents: number[] = [];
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
    monthEndCents.push(debts.reduce((sum, _debt, card) => sum + owed(card), 0));
    monthEndInterestCents.push(interestCents);
    if (!safeCents(interestCents) || !safeCents(totalPaidCents) || cards.some((rates) => rates.some((rate) => !safeCents(rate.cents)))) return null;
    if (month === 1) initialPayments = debts.map(({ minimumCents: _minimum, dueDay: _due, closeDay: _close, statement: _statement, rates, ...debt }, card) => ({
      ...debt, rates: rates.map(({ type, apr, cents }) => ({ type, apr, balanceCents: cents })), paymentCents: paid[card] }));
    // Paid off once nothing is owed and no interest is waiting to post (a card in grace has its waived).
    if (cards.every((rates, card) => rates.every((rate) => rate.cents === 0 && (states[card].grace || Math.round(rate.accrued) === 0)))) {
      return { interestCents, totalPaidCents, initialPayments, payoffMonths: month, monthEndCents, monthEndInterestCents };
    }
  }
  return null;
}

const MAX_MONTHS = 1200;
export type Estimate = Omit<PayoffPlan, "sourceFingerprint" | "projection" | "journey">;
type Outcome = NonNullable<ReturnType<typeof simulate>>;

// Paying every balance plus up to 62 days of daily interest always covers whatever can be paid off.
function payInFull(debts: Debt[]): number {
  const cents = debts.reduce((sum, debt) => sum + debt.rates.reduce((total, rate) => total + Math.ceil(rate.cents * Math.pow(1 + rate.apr / 36500, 62)), 0), 0);
  if (!safeCents(cents)) throw new Error("The required payment is outside the supported calculation range.");
  return cents;
}

// The lowest payment, in multiples of `step` cents, that pays everything off within `months` for at
// most `interestCents`. `high` must be a multiple of `step` that does.
function lowestPayment(debts: Debt[], months: number, now: Date, step: number, low: number, high: number, interestCents = Infinity): number {
  let from = low / step;
  let to = high / step;
  while (from < to) {
    const middle = from + Math.floor((to - from) / 2);
    const outcome = simulate(debts, middle * step, months, now);
    if (outcome && outcome.interestCents <= interestCents) to = middle;
    else from = middle + 1;
  }
  return to * step;
}

function toEstimate(outcome: Outcome, paymentCents: number, duration: number, now: Date): Estimate {
  const startMonth = monthKey(now);
  return { version: 4, years: Math.floor(duration / 12), months: duration % 12, startMonth, targetMonth: addMonths(startMonth, duration),
    estimatedPayoffMonth: addMonths(startMonth, outcome.payoffMonths), monthlyBudgetCents: paymentCents,
    interestCents: outcome.interestCents, totalPaidCents: outcome.totalPaidCents,
    method: "avalanche", initialPayments: outcome.initialPayments };
}

// The lowest payment, to the cent, that clears every card within a number of months.
export function calculatePlan(connections: Connection[], duration: number, now = new Date()): Estimate {
  if (!Number.isInteger(duration) || duration < 1 || duration > MAX_MONTHS) throw new Error("Choose a payoff timeframe from 1 month to 100 years.");
  const debts = debtsForCalculation(connections);
  const high = payInFull(debts);
  if (!simulate(debts, high, duration, now)) {
    throw new Error("Your cards can’t be fully paid off by then: interest that builds up before each card’s last payment posts on its next statement. Choose a later month.");
  }
  const payment = lowestPayment(debts, duration, now, 1, 0, high);
  const outcome = simulate(debts, payment, duration, now);
  if (!outcome) throw new Error("Could not calculate a payoff plan within the supported range.");
  return toEstimate(outcome, payment, duration, now);
}

export type ProjectionPoint = { month: string; cents: number };
export type PayoffModel = {
  // The payments a plan can have, in whole dollars (as cents): from the least that covers every
  // minimum and still clears the debt within 100 years, to the most that helps: beyond it, paying
  // more saves neither time nor interest.
  lowestCents: number; highestCents: number;
  // The payment from which at least half goes to the debt, at a slider stop. Null when the lowest
  // payment already does that, or when it isn't below the highest.
  goodValueCents: number | null;
  // The payoff months at the lowest and highest payments.
  latestMonth: string; earliestMonth: string;
  // The estimate at any payment in that range, to the cent.
  estimate: (paymentCents: number) => Estimate;
  // The payoff projection at any payment in that range: today's total owed under the start month,
  // then the total owed at the end of each month, down to zero in the payoff month.
  projection: (paymentCents: number) => ProjectionPoint[];
  // The same projection with the interest posted by each month's end, as a saved plan keeps it.
  savedProjection: (paymentCents: number) => SavedProjectionPoint[];
  // The lowest whole-dollar payment that finishes in exactly this month, or null when none does.
  paymentFor: (month: string) => number | null;
};

// Twice a month's interest on today's balances, rounded up to a slider stop. Cards in a grace period
// count too: at this payment they'd usually carry a balance, which ends grace.
function goodValuePayment(debts: Debt[], lowestCents: number, highestCents: number): number | null {
  const interest = debts.reduce((sum, debt) => sum + debt.rates.reduce((total, rate) => total + rate.cents * rate.apr / 1200, 0), 0);
  const step = stepAt(2 * interest);
  const cents = Math.ceil(2 * interest / step) * step;
  return cents > lowestCents && cents < highestCents ? cents : null;
}

// Everything the payment slider and the month picker need, for one set of cards on one day.
export function payoffModel(connections: Connection[], now = new Date()): PayoffModel {
  const debts = debtsForCalculation(connections);
  const most = Math.ceil(payInFull(debts) / 100) * 100;
  const soonest = simulate(debts, most, MAX_MONTHS, now);
  if (!soonest) throw new Error("Could not calculate a payoff plan within the supported range.");
  const highestCents = lowestPayment(debts, soonest.payoffMonths, now, 100, 0, most, soonest.interestCents);
  const lowestCents = lowestPayment(debts, MAX_MONTHS, now, 100, 0, highestCents);

  const outcomeAt = (paymentCents: number) => {
    if (!Number.isSafeInteger(paymentCents) || paymentCents < lowestCents || paymentCents > highestCents) {
      throw new Error("Choose a monthly payment within the range your cards allow.");
    }
    const outcome = simulate(debts, paymentCents, MAX_MONTHS, now);
    if (!outcome) throw new Error("Could not calculate a payoff plan within the supported range.");
    return outcome;
  };
  const estimate = (paymentCents: number) => {
    const outcome = outcomeAt(paymentCents);
    return toEstimate(outcome, paymentCents, outcome.payoffMonths, now);
  };
  const startMonth = monthKey(now);
  const owedToday = debts.reduce((sum, debt) => sum + debt.rates.reduce((total, rate) => total + rate.cents, 0), 0);
  const projection = (paymentCents: number) => [
    { month: startMonth, cents: owedToday },
    ...outcomeAt(paymentCents).monthEndCents.map((cents, index) => ({ month: addMonths(startMonth, index + 1), cents })),
  ];
  const savedProjection = (paymentCents: number) => {
    const outcome = outcomeAt(paymentCents);
    return [{ month: startMonth, cents: owedToday, interestCents: 0 },
      ...outcome.monthEndCents.map((cents, index) => ({ month: addMonths(startMonth, index + 1), cents, interestCents: outcome.monthEndInterestCents[index] }))];
  };
  const latestMonth = estimate(lowestCents).estimatedPayoffMonth;
  const earliestMonth = estimate(highestCents).estimatedPayoffMonth;

  const payments = new Map<string, number | null>();
  const paymentFor = (month: string) => {
    const known = payments.get(month);
    if (known !== undefined) return known;
    const duration = monthsUntilTarget(month, now);
    let payment: number | null = null;
    if (duration !== null && month >= earliestMonth && month <= latestMonth) {
      const lowest = lowestPayment(debts, duration, now, 100, lowestCents, highestCents);
      if (simulate(debts, lowest, duration, now)?.payoffMonths === duration) payment = lowest;
    }
    payments.set(month, payment);
    return payment;
  };
  return { lowestCents, highestCents, goodValueCents: goodValuePayment(debts, lowestCents, highestCents), latestMonth, earliestMonth, estimate, projection, savedProjection, paymentFor };
}

// Where each monthly payment sits on the slider. Positions follow 1 ÷ payment, much as the time to
// pay off does, so an extra dollar moves the thumb less as it matters less, and the largest payments
// share a small part of the track. Payments are cents; positions run from 0 to SLIDER_MAX.

export const SLIDER_MAX = 1000;
export type PaymentRange = { lowestCents: number; highestCents: number };

// Stops are round amounts: every $5 up to $1,000, every $10 up to $5,000, then every $50.
const stepAt = (cents: number) => cents < 100_000 ? 500 : cents < 500_000 ? 1_000 : 5_000;

export function clampPayment(cents: number, { lowestCents, highestCents }: PaymentRange): number {
  return Math.min(highestCents, Math.max(lowestCents, cents));
}

export function positionFor(cents: number, { lowestCents, highestCents }: PaymentRange): number {
  if (highestCents <= lowestCents) return 0;
  return SLIDER_MAX * ((1 / lowestCents - 1 / clampPayment(cents, { lowestCents, highestCents })) / (1 / lowestCents - 1 / highestCents));
}

// The nearest stop to a position. The two ends are the range's exact payments.
export function paymentAt(position: number, range: PaymentRange): number {
  if (position <= 0) return range.lowestCents;
  if (position >= SLIDER_MAX) return range.highestCents;
  const cents = 1 / (1 / range.lowestCents - position / SLIDER_MAX * (1 / range.lowestCents - 1 / range.highestCents));
  const step = stepAt(cents);
  return clampPayment(Math.round(cents / step) * step, range);
}

// Moves a number of stops up (positive) or down, for the keyboard.
export function movePayment(cents: number, stops: number, range: PaymentRange): number {
  let next = cents;
  for (let left = Math.abs(stops); left > 0; left--) {
    const step = stepAt(stops > 0 ? next : next - 1);
    next = clampPayment(stops > 0 ? (Math.floor(next / step) + 1) * step : (Math.ceil(next / step) - 1) * step, range);
  }
  return next;
}

// A typed amount in cents, rounded up to the next dollar; null when it isn't an amount.
export function parsePayment(text: string): number | null {
  const plain = text.replace(/[$,\s]/g, "");
  if (!/^\d{1,12}(\.\d*)?$/.test(plain)) return null;
  return Math.ceil(Number(plain)) * 100;
}

// The figures a person reviewed before saving. The server saves only when its own calculation matches.
export function reviewedFigures(plan: Estimate) {
  return { startMonth: plan.startMonth, payoffMonth: plan.estimatedPayoffMonth, interestCents: plan.interestCents, totalPaidCents: plan.totalPaidCents,
    firstMonthCents: plan.initialPayments.map((payment) => payment.paymentCents) };
}

// The catch-up payment: the lowest whole-dollar payment that, from today's balances, still finishes
// by the planned payoff month. `month` is where it finishes: the planned month, or the nearest
// earlier one a whole-dollar payment lands in. When even the highest payment finishes later than
// planned, that payment and its month are returned with reachable false.
export type CatchUp = { cents: number; month: string; reachable: boolean };
export function catchUpPayment(model: PayoffModel, plannedMonth: string): CatchUp {
  if (plannedMonth < model.earliestMonth) return { cents: model.highestCents, month: model.earliestMonth, reachable: false };
  for (let month = plannedMonth < model.latestMonth ? plannedMonth : model.latestMonth; month >= model.earliestMonth; month = addMonths(month, -1)) {
    const cents = model.paymentFor(month);
    if (cents !== null) return { cents, month, reachable: true };
  }
  return { cents: model.highestCents, month: model.earliestMonth, reachable: true };
}
