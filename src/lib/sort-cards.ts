import { dueDate } from "@/lib/format";
import { plannedApr } from "@/lib/payoff-plan";
import type { Card, Connection } from "@/lib/types";

// "bank" is the grouped view, in the order the institutions were connected; the rest rank every card in one list.
export const SORT_KEYS = ["bank", "balance", "apr", "due"] as const;
export type SortKey = (typeof SORT_KEYS)[number];
// Unreversed, balances and APRs run highest first and due dates soonest first.
export type CardSort = { key: SortKey; reversed: boolean };
export type SortedCard = { card: Card; connection: Connection };

const isSortKey = (value: string): value is SortKey => (SORT_KEYS as readonly string[]).includes(value);

// The remembered choice as text, such as "apr" or "apr:reversed". Anything unreadable means grouped by bank.
export function parseSort(raw: string | null): CardSort {
  const [key, order, ...rest] = (raw ?? "").split(":");
  if (!isSortKey(key) || rest.length || (order !== undefined && order !== "reversed")) return { key: "bank", reversed: false };
  return { key, reversed: key !== "bank" && order === "reversed" };
}
export const formatSort = ({ key, reversed }: CardSort) => `${key}${reversed ? ":reversed" : ""}`;

const isDate = (value: string | null): value is string => value !== null && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value));

// What a card is ranked by, or null when it has nothing meaningful to rank. Due dates count only
// when a payment is still ahead, as in the next payment due; today is the user's local date.
function sortValue(card: Card, key: SortKey, today: string): number | null {
  if (key === "balance") return card.currency === "USD" && card.balance !== null && Number.isFinite(card.balance) ? card.balance : null;
  if (key === "apr") return plannedApr(card);
  if (key === "due") return isDate(card.dueDate) && card.dueDate >= today && card.balance !== null && card.balance > 0 ? Date.parse(card.dueDate) : null;
  return null;
}

// Every card in one list. Cards without a value stay last in both directions, and ties keep institution/card order.
export function sortCards(connections: Connection[], { key, reversed }: CardSort, today: string): SortedCard[] {
  const ascending = (key === "due") !== reversed;
  return connections
    .flatMap((connection) => connection.cards.map((card) => ({ card, connection, value: sortValue(card, key, today) })))
    .sort((a, b) => {
      if (a.value === null || b.value === null) return Number(a.value === null) - Number(b.value === null);
      return ascending ? a.value - b.value : b.value - a.value;
    })
    .map(({ card, connection }) => ({ card, connection }));
}

// The sorted value to show on a card's row, or null when the row already shows it.
export function sortDetail(card: Card, key: SortKey, today: string): string | null {
  if (key === "apr") {
    const apr = plannedApr(card);
    return apr === null ? "APR unknown" : `${apr.toLocaleString("en-US")}% APR`;
  }
  if (key === "due") {
    if (card.balance !== null && card.balance <= 0) return "No payment due";
    if (!isDate(card.dueDate)) return "Due date unknown";
    return `${card.dueDate < today ? "Was due" : "Due"} ${dueDate(card.dueDate)}`;
  }
  return null;
}
