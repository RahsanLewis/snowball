import type { Card, DerivedApr } from "./types";

// A card transaction as Plaid reports it. amount is positive for charges (purchases, fees,
// interest) and negative for payments and credits; date is the posted date.
export type CardTransaction = { accountId: string; date: string; amount: number; pending: boolean; category: string | null; name: string };

// Plaid's category for interest charged on a card balance.
export const INTEREST_CATEGORY = "BANK_FEES_INTEREST_CHARGE";
// How far apart, in APR points, two cycles (or a derived and a reported APR) may be and still agree.
export const AGREEMENT = 0.25;
// Days of transactions read: two billing cycles plus the month before them.
export const HISTORY_DAYS = 100;

const DAY = 86_400_000;
const toDay = (date: string) => Date.parse(`${date}T00:00:00Z`) / DAY;
const toDate = (day: number) => new Date(day * DAY).toISOString().slice(0, 10);
const oneMonthBefore = (day: number) => {
  const date = new Date(day * DAY);
  const target = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - 1, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  return Date.UTC(target.getUTCFullYear(), target.getUTCMonth(), Math.min(date.getUTCDate(), last)) / DAY;
};

function isInterestCharge(transaction: CardTransaction) {
  return transaction.amount > 0 && (transaction.category === INTEREST_CATEGORY || /\binterest charge/i.test(transaction.name));
}

// Interest that daily compounding at apr produces over the given end-of-day balances, in cents.
function interestFor(balances: number[], apr: number) {
  let accrued = 0;
  for (const balance of balances) accrued += (balance + accrued) * apr / 36500;
  return accrued;
}

// The APR, to the hundredth of a point, whose daily-compounded interest over balances equals
// charged; null when no APR up to 100% could have produced it.
function solveApr(balances: number[], charged: number): number | null {
  if (balances.every((balance) => balance <= 0) || interestFor(balances, 100) < charged) return null;
  let low = 0, high = 100;
  for (let i = 0; i < 60; i++) {
    const middle = (low + high) / 2;
    if (interestFor(balances, middle) < charged) low = middle; else high = middle;
  }
  return (low + high) / 2;
}

// Works out a card's APR from the interest it was charged in its last two billing cycles.
// Interest posts on the last day of each cycle, so each interest charge marks a cycle's end;
// the cycle before the oldest known charge is taken to start a month earlier. Each day's balance
// is rebuilt backward from the current balance through the posted transactions. Both cycles
// must agree within AGREEMENT; otherwise, or with too little history, nothing is derived.
export function deriveApr(currentBalance: number, transactions: CardTransaction[], from: string): Omit<DerivedApr, "matchesPlaid"> | null {
  const posted = transactions.filter((transaction) => !transaction.pending && Number.isFinite(transaction.amount) && /^\d{4}-\d{2}-\d{2}$/.test(transaction.date));
  const charges = new Map<number, number>();
  for (const transaction of posted.filter(isInterestCharge)) {
    const day = toDay(transaction.date);
    charges.set(day, (charges.get(day) ?? 0) + Math.round(transaction.amount * 100));
  }
  const ends = [...charges.keys()].sort((a, b) => b - a);
  if (ends.length < 2) return null;
  const starts = [ends[1], ends[2] ?? oneMonthBefore(ends[1])];
  if (starts[1] < toDay(from)) return null;

  const current = Math.round(currentBalance * 100);
  // End-of-day balance: today's balance less everything posted after that day.
  const balanceAt = (day: number) => posted.reduce((balance, transaction) => toDay(transaction.date) > day ? balance - Math.round(transaction.amount * 100) : balance, current);
  const rates = [0, 1].map((cycle) => {
    const end = ends[cycle];
    // The cycle's own interest posts on its last day, so it isn't part of that day's balance.
    const balances = [];
    for (let day = starts[cycle] + 1; day <= end; day++) balances.push(balanceAt(day) - (day === end ? charges.get(end)! : 0));
    return solveApr(balances, charges.get(end)!);
  });
  if (rates[0] === null || rates[1] === null || Math.abs(rates[0] - rates[1]) > AGREEMENT) return null;
  return { percentage: Math.round((rates[0] + rates[1]) / 2 * 100) / 100, cycleEnds: ends.slice(0, 2).map(toDate) };
}

// The APR an institution reports for the whole balance: the purchase APR, or its only APR.
function reportedApr(card: Card): number | null {
  return (card.aprs.find((apr) => apr.type === "purchase_apr") ?? (card.aprs.length === 1 ? card.aprs[0] : undefined))?.percentage ?? null;
}

// Adds each card's derived APR, for connections whose person allowed transactions. If reading
// transactions fails, each card keeps the derived APR it had before; nothing else is affected.
export async function addDerivedAprs(
  cards: Card[], allowed: string[], previous: Card[],
  fetchTransactions: (accountIds: string[], from: string, to: string) => Promise<CardTransaction[]>,
  today = new Date(),
): Promise<Card[]> {
  if (!allowed.includes("transactions") || !cards.length) return cards;
  const to = today.toISOString().slice(0, 10);
  const from = toDate(toDay(to) - HISTORY_DAYS);
  let transactions: CardTransaction[];
  try { transactions = await fetchTransactions(cards.map((card) => card.id), from, to); }
  catch { return cards.map((card) => ({ ...card, derivedApr: previous.find((old) => old.id === card.id)?.derivedApr ?? null })); }
  return cards.map((card) => {
    const derived = card.balance === null ? null : deriveApr(card.balance, transactions.filter((transaction) => transaction.accountId === card.id), from);
    if (!derived) return { ...card, derivedApr: null };
    const reported = reportedApr(card);
    return { ...card, derivedApr: { ...derived, matchesPlaid: reported === null ? null : Math.abs(derived.percentage - reported) <= AGREEMENT } };
  });
}
