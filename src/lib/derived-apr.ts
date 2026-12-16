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

// The latest statement's closing date and the card's balance at the end of that day, in cents. The
// statement balance includes the statement's own interest even when it posts a few days after the
// close, so that charge comes off. Null without a statement date and balance.
export function statementClose(card: Statement, transactions: CardTransaction[]): { day: string; cents: number } | null {
  const closedOn = card.statement?.closedOn, balance = card.statement?.balance;
  if (!closedOn || !/^\d{4}-\d{2}-\d{2}$/.test(closedOn) || balance === null || balance === undefined || !Number.isFinite(balance)) return null;
  const day = toDay(closedOn);
  const interest = transactions.filter((transaction) => !transaction.pending && Number.isFinite(transaction.amount) && isInterestCharge(transaction)
    && toDay(transaction.date) >= day && toDay(transaction.date) <= day + MAX_POSTING_GAP);
  const posting = Math.min(...interest.map((transaction) => toDay(transaction.date)));
  const after = posting > day ? interest.filter((transaction) => toDay(transaction.date) === posting).reduce((sum, transaction) => sum + Math.round(transaction.amount * 100), 0) : 0;
  return { day: closedOn, cents: Math.round(balance * 100) - after };
}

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
// Each day's balance is rebuilt backward from the statement's own closing balance through the
// transactions posted up to the close, so the current balance and anything after the close (such as
// purchases the institution hasn't sent yet) don't matter. An APR counts only when two back-to-back cycles agree within AGREEMENT; the newest such
// pair wins, since rates change over time. Each cycle is worked out with purchases accruing from
// their own date and from the next day; when both timings confirm different APRs from the same
// cycles, the one matching the reported APR wins, and with no match it stays unconfirmed. Null when
// the latest statement's date or balance is missing.
export function deriveApr(card: Statement, transactions: CardTransaction[], from: string, reported: number | null = null): Derivation | null {
  const close = statementClose(card, transactions);
  if (!close) return null;
  const posted = transactions.filter((transaction) => !transaction.pending && Number.isFinite(transaction.amount) && /^\d{4}-\d{2}-\d{2}$/.test(transaction.date));
  const charges = new Map<number, number>();
  const purchases = new Map<number, number>();
  for (const transaction of posted) {
    const day = toDay(transaction.date), cents = Math.round(transaction.amount * 100);
    if (isInterestCharge(transaction)) charges.set(day, (charges.get(day) ?? 0) + cents);
    else if (cents > 0) purchases.set(day, (purchases.get(day) ?? 0) + cents);
  }
  const newest = toDay(close.day);
  const posting = [...charges.keys()].filter((day) => day >= newest && day <= newest + MAX_POSTING_GAP).sort((a, b) => a - b)[0];
  if (posting === undefined) return { kind: "no-interest" };
  const gap = posting - newest;

  // End-of-day balance up to the close: the closing balance less everything posted after that day.
  const balanceAt = (day: number) => posted.reduce((balance, transaction) => {
    const on = toDay(transaction.date);
    return on > day && on <= newest ? balance - Math.round(transaction.amount * 100) : balance;
  }, close.cents);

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
// same). Whenever no new APR is confirmed (no interest on the newest statement, no statement facts,
// or no two back-to-back cycles agreeing), the earlier derived APR is kept, noting when the newest
// cycle disagrees with it.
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
    if (!derived) return { ...card, statement, derivedApr: kept };
    if (derived.kind === "unconfirmed") {
      return { ...card, statement, derivedApr: kept && { percentage: kept.percentage, cycleEnds: kept.cycleEnds, matchesPlaid: matches(kept.percentage),
        newerCycleDisagrees: newestDisagrees(derived.newest, kept.percentage) } };
    }
    const { kind: _kind, ...result } = derived;
    return { ...card, statement, derivedApr: { ...result, matchesPlaid: matches(result.percentage) } };
  });
}
