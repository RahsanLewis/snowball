import type { Card, Connection } from "./types";

// Sum only known USD balances; callers disclose how many cards were left out.
export function totalOwed(connections: Connection[]) {
  const cards = connections.flatMap((connection) => connection.cards);
  const usd = cards.filter((card) => card.currency === "USD" && card.balance !== null);
  return { totalUsd: usd.reduce((sum, card) => sum + card.balance!, 0), included: usd.length, count: cards.length };
}

// Credit use: a card's balance as a share of its credit limit, where 1 is the whole limit and more
// is over it. Null without a balance or a limit above zero; a credit balance counts as none used.
export function creditUse(card: Card): number | null {
  const { balance, creditLimit } = card;
  if (balance === null || creditLimit === null || !Number.isFinite(balance) || !Number.isFinite(creditLimit) || creditLimit <= 0) return null;
  return Math.max(0, balance) / creditLimit;
}

// How the total owed divides between cards: every USD card that owes money, largest first, with its
// share of the total (shares add up to 1). Ties keep institution/card order.
export function debtSplit(connections: Connection[]): { card: Card; connection: Connection; share: number }[] {
  const owing = connections.flatMap((connection) => connection.cards.map((card) => ({ card, connection })))
    .filter(({ card }) => card.currency === "USD" && card.balance !== null && Number.isFinite(card.balance) && card.balance > 0);
  const total = owing.reduce((sum, { card }) => sum + card.balance!, 0);
  return owing.map((item) => ({ ...item, share: item.card.balance! / total })).sort((a, b) => b.card.balance! - a.card.balance!);
}

// The user's local calendar date as YYYY-MM-DD, comparable with Plaid due dates.
export function dateKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

// Soonest due date on or after today among cards that still owe money. Ties keep institution/card order.
export function nextPaymentDue(connections: Connection[], today: string): { card: Card; connection: Connection } | null {
  let next: { card: Card; connection: Connection } | null = null;
  for (const connection of connections) {
    for (const card of connection.cards) {
      if (!card.dueDate || !/^\d{4}-\d{2}-\d{2}$/.test(card.dueDate) || card.dueDate < today) continue;
      if (card.balance === null || !(card.balance > 0)) continue;
      if (!next || card.dueDate < next.card.dueDate!) next = { card, connection };
    }
  }
  return next;
}
