import type { Card } from "./types";

// A card transaction as Plaid reports it. amount is positive for charges (purchases, fees,
// interest) and negative for payments and credits; date is the posted date.
export type CardTransaction = { accountId: string; date: string; amount: number; pending: boolean; category: string | null; name: string };

// Plaid's category for interest charged on a card balance.
export const INTEREST_CATEGORY = "BANK_FEES_INTEREST_CHARGE";
// How far apart, in APR points, two cycles (or a derived and a reported APR) may be and still agree.
export const AGREEMENT = 0.03;
// Days of transactions read: everything Plaid can hold for a new connection (about 24 months).
export const HISTORY_DAYS = 730;
// Interest can post a few days after a statement closes (Capital One: 1 day).
const MAX_POSTING_GAP = 5;
// A billing cycle runs about a month; anything else means a cycle without interest is in between.
const CYCLE_DAYS = { min: 25, max: 35 };

const DAY = 86_400_000;
const toDay = (date: string) => Date.parse(`${date}T00:00:00Z`) / DAY;
const toDate = (day: number) => new Date(day * DAY).toISOString().slice(0, 10);

function isInterestCharge(transaction: CardTransaction) {
  return transaction.amount > 0 && (transaction.category === INTEREST_CATEGORY || /\binterest charge/i.test(transaction.name));
}

// Interest that daily compounding at apr produces over the given end-of-day balances, in cents.
function interestFor(balances: number[], apr: number) {
  let accrued = 0;
  for (const balance of balances) accrued += (balance + accrued) * apr / 36500;
  return accrued;
}

// The APR whose daily-compounded interest over balances equals charged; null when no APR up to
// 100% could have produced it.
function solveApr(balances: number[], charged: number): number | null {
  if (balances.every((balance) => balance <= 0) || interestFor(balances, 100) < charged) return null;
  let low = 0, high = 100;
  for (let i = 0; i < 60; i++) {
    const middle = (low + high) / 2;
    if (interestFor(balances, middle) < charged) low = middle; else high = middle;
  }
  return (low + high) / 2;
}

type Statement = { balance: number | null; statement?: { closedOn: string | null; balance: number | null } | null };
export type Derivation =
  | { kind: "derived"; percentage: number; cycleEnds: string[]; newerCycleDisagrees: boolean }
  // No two back-to-back cycles agree. newest: the newest cycle's APR under each timing that could
  // work it out, to tell whether it disagrees with an APR confirmed earlier.
  | { kind: "unconfirmed"; newest: number[] }
  // The newest statement charged no interest, so there is nothing to verify against.
  | { kind: "no-interest" };

// When a purchase starts accruing interest: on its own date, or from the next day (Capital One).
// Payments and credits always count on their own date.
const TIMINGS = ["same-day", "next-day"] as const;

// True when the newest cycle's APR, under every timing that works it out, differs from percentage.
const newestDisagrees = (newest: number[], percentage: number) => newest.length > 0 && newest.every((rate) => Math.abs(rate - percentage) > AGREEMENT);

// Of the agreeing pairs found under each timing (cycle 0 is the newest), the one to use: the newest
// pair; if the timings confirm different APRs from the same cycles, the one matching the reported
// APR; null when none matches or nothing is reported.
export function confirmedPair(pairs: { cycle: number; percentage: number }[], reported: number | null) {
  if (!pairs.length) return null;
  const nearest = Math.min(...pairs.map((pair) => pair.cycle));
  const candidates = pairs.filter((pair) => pair.cycle === nearest);
  if (candidates.every((pair) => Math.abs(pair.percentage - candidates[0].percentage) <= AGREEMENT)) return candidates[0];
  const matching = reported === null ? [] : candidates.filter((pair) => Math.abs(pair.percentage - reported) <= AGREEMENT);
  return matching.length === 1 ? matching[0] : null;
}

// Works out a card's APR from interest charged in its billing cycles, anchored on the institution's
// own latest statement. The newest cycle closes on the statement date; its interest is the charge
// posted within a few days after, and that gap places earlier closes from earlier interest charges.
// Each day's balance is rebuilt backward from the current balance through the posted transactions,
// and only if the newest cycle's rebuilt closing balance plus its interest equals the statement
// balance. An APR counts only when two back-to-back cycles agree within AGREEMENT; the newest such
// pair wins, since rates change over time. Each cycle is worked out with purchases accruing from
// their own date and from the next day; when both timings confirm different APRs from the same
// cycles, the one matching the reported APR wins, and with no match it stays unconfirmed. Null when
// the newest cycle can't be verified.
export function deriveApr(card: Statement, transactions: CardTransaction[], from: string, reported: number | null = null): Derivation | null {
  const closedOn = card.statement?.closedOn;
  const statementBalance = card.statement?.balance;
  if (card.balance === null || !closedOn || statementBalance === null || statementBalance === undefined) return null;
  const posted = transactions.filter((transaction) => !transaction.pending && Number.isFinite(transaction.amount) && /^\d{4}-\d{2}-\d{2}$/.test(transaction.date));
  const charges = new Map<number, number>();
  const purchases = new Map<number, number>();
  for (const transaction of posted) {
    const day = toDay(transaction.date), cents = Math.round(transaction.amount * 100);
    if (isInterestCharge(transaction)) charges.set(day, (charges.get(day) ?? 0) + cents);
    else if (cents > 0) purchases.set(day, (purchases.get(day) ?? 0) + cents);
  }
  const newest = toDay(closedOn);
  const posting = [...charges.keys()].filter((day) => day >= newest && day <= newest + MAX_POSTING_GAP).sort((a, b) => a - b)[0];
  if (posting === undefined) return { kind: "no-interest" };
  const gap = posting - newest;

  const current = Math.round(card.balance * 100);
  // End-of-day balance: today's balance less everything posted after that day.
  const balanceAt = (day: number) => posted.reduce((balance, transaction) => toDay(transaction.date) > day ? balance - Math.round(transaction.amount * 100) : balance, current);
  // The statement includes its own interest, even when that posts after the closing date.
  if (Math.abs(balanceAt(newest) + (gap > 0 ? charges.get(posting)! : 0) - Math.round(statementBalance * 100)) > 1) return null;

  // Closing dates, newest first: the statement's, then one per earlier interest charge.
  const closes = [newest, ...[...charges.keys()].filter((day) => day < posting && day - gap >= toDay(from)).map((day) => day - gap).sort((a, b) => b - a)];
  const rate = (cycle: number, timing: typeof TIMINGS[number]): number | null => {
    const start = closes[cycle + 1], end = closes[cycle];
    if (start === undefined || end - start < CYCLE_DAYS.min || end - start > CYCLE_DAYS.max) return null;
    const charged = charges.get(end + gap)!;
    const balances = [];
    for (let day = start + 1; day <= end; day++) {
      // With no gap, the cycle's own interest posts on its last day and isn't part of that balance.
      const ownInterest = gap === 0 && day === end ? charged : 0;
      const notYetAccruing = timing === "next-day" ? purchases.get(day) ?? 0 : 0;
      balances.push(balanceAt(day) - ownInterest - notYetAccruing);
    }
    return solveApr(balances, charged);
  };

  const newestRates = TIMINGS.map((timing) => rate(0, timing)).filter((value): value is number => value !== null);
  // Per timing, the newest pair of back-to-back cycles that agree.
  const pairs = TIMINGS.flatMap((timing) => {
    for (let cycle = 0; cycle < closes.length - 2; cycle++) {
      const newer = rate(cycle, timing), older = rate(cycle + 1, timing);
      if (newer !== null && older !== null && Math.abs(newer - older) <= AGREEMENT) return [{ cycle, percentage: Math.round(newer * 100) / 100 }];
    }
    return [];
  });
  const chosen = confirmedPair(pairs, reported);
  if (!chosen) return { kind: "unconfirmed", newest: newestRates };
  const { cycle, percentage } = chosen;
  return { kind: "derived", percentage, cycleEnds: [toDate(closes[cycle]), toDate(closes[cycle + 1])], newerCycleDisagrees: newestDisagrees(newestRates, percentage) };
}

// What the latest statement's transactions show: payments and credits posted since it closed, and
// whether interest posted for it.
export function statementActivity(closedOn: string, transactions: CardTransaction[]): { paidSince: number; interestCharged: boolean } {
  const newest = toDay(closedOn);
  const posted = transactions.filter((transaction) => !transaction.pending && Number.isFinite(transaction.amount));
  const paid = posted.filter((transaction) => transaction.amount < 0 && toDay(transaction.date) > newest).reduce((sum, transaction) => sum - Math.round(transaction.amount * 100), 0);
  const interestCharged = posted.some((transaction) => isInterestCharge(transaction) && toDay(transaction.date) >= newest && toDay(transaction.date) <= newest + MAX_POSTING_GAP);
  return { paidSince: paid / 100, interestCharged };
}

// The APR an institution reports for the whole balance: the purchase APR, or its only APR.
function reportedApr(card: Card): number | null {
  return (card.aprs.find((apr) => apr.type === "purchase_apr") ?? (card.aprs.length === 1 ? card.aprs[0] : undefined))?.percentage ?? null;
}

// Adds what transactions show to each card, for connections whose person allowed transactions:
// its derived APR, and its latest statement's payments and interest. If reading transactions
// fails, each card keeps what it had before (statement activity only while the statement is the
// same). If the newest statement charged no interest, the earlier derived APR is kept; if no two
// back-to-back cycles confirm a new one, it's kept too, noting when the newest cycle disagrees.
export async function addDerivedAprs(
  cards: Card[], allowed: string[], previous: Card[],
  fetchTransactions: (accountIds: string[], from: string, to: string) => Promise<CardTransaction[]>,
  today = new Date(),
): Promise<Card[]> {
  if (!allowed.includes("transactions") || !cards.length) return cards;
  const to = today.toISOString().slice(0, 10);
  const from = toDate(toDay(to) - HISTORY_DAYS);
  const earlier = (card: Card) => previous.find((old) => old.id === card.id);
  let transactions: CardTransaction[];
  try { transactions = await fetchTransactions(cards.map((card) => card.id), from, to); }
  catch {
    return cards.map((card) => {
      const old = earlier(card);
      const sameStatement = card.statement && old?.statement && old.statement.closedOn === card.statement.closedOn;
      return { ...card, derivedApr: old?.derivedApr ?? null,
        ...(card.statement && sameStatement ? { statement: { ...card.statement, paidSince: old.statement!.paidSince, interestCharged: old.statement!.interestCharged } } : {}) };
    });
  }
  return cards.map((card) => {
    const own = transactions.filter((transaction) => transaction.accountId === card.id);
    const statement = card.statement?.closedOn ? { ...card.statement, ...statementActivity(card.statement.closedOn, own) } : card.statement;
    const reported = reportedApr(card);
    const matches = (percentage: number) => reported === null ? null : Math.abs(percentage - reported) <= AGREEMENT;
    const derived = deriveApr(card, own, from, reported);
    const kept = earlier(card)?.derivedApr ?? null;
    if (derived?.kind === "no-interest") return { ...card, statement, derivedApr: kept };
    if (!derived) return { ...card, statement, derivedApr: null };
    if (derived.kind === "unconfirmed") {
      return { ...card, statement, derivedApr: kept && { percentage: kept.percentage, cycleEnds: kept.cycleEnds, matchesPlaid: matches(kept.percentage),
        newerCycleDisagrees: newestDisagrees(derived.newest, kept.percentage) } };
    }
    const { kind: _kind, ...result } = derived;
    return { ...card, statement, derivedApr: { ...result, matchesPlaid: matches(result.percentage) } };
  });
}
