import type { Connection } from "./types";

// Balance history and balance changes. Days are calendar dates (YYYY-MM-DD) in UTC, like Plaid's.

export const TIME_FRAMES = ["1W", "1M", "3M", "6M", "1Y", "ALL"] as const;
export type TimeFrame = (typeof TIME_FRAMES)[number];

// A recorded-only card may not have been refreshed on the exact day a time frame starts; its
// nearest earlier day still counts if it is at most this many days before.
export const RECORDED_TOLERANCE_DAYS = 3;

export type HistoryDay = { connectionId: string; cardId: string; day: string; cents: number; source: "recorded" | "rebuilt" };
type Posted = { date: string; amount: number; pending: boolean };

const DAY_MS = 86_400_000;
const toDay = (date: string) => Math.floor(Date.parse(`${date.slice(0, 10)}T00:00:00Z`) / DAY_MS);
const toDate = (day: number) => new Date(day * DAY_MS).toISOString().slice(0, 10);
export const cents = (amount: number) => Math.round(amount * 100);
export const utcDay = (date: Date) => date.toISOString().slice(0, 10);

// Each day's closing balance before today, worked backward from the current balance: a day's
// balance is today's minus every posted transaction after it. With a statement anchor (its closing
// day and balance), days up to that close are worked backward from the statement instead, so
// charges the institution counts in the current balance but hasn't sent yet don't shift them. Charges are positive amounts.
// History starts the day before the earliest posted transaction, so a bank that shares fewer
// days than asked for doesn't produce made-up flat history. Pending transactions are skipped.
export function rebuildBalances(currentCents: number, transactions: Posted[], from: string, today: string, anchor: { day: string; cents: number } | null = null): { day: string; cents: number }[] {
  const posted = transactions.filter((transaction) => !transaction.pending && Number.isFinite(transaction.amount) && /^\d{4}-\d{2}-\d{2}/.test(transaction.date));
  if (!posted.length) return [];
  const end = toDay(today);
  const start = Math.max(toDay(from), Math.min(...posted.map((transaction) => toDay(transaction.date))) - 1);
  const byDay = new Map<number, number>();
  for (const transaction of posted) {
    const day = toDay(transaction.date);
    if (day > start && day <= end) byDay.set(day, (byDay.get(day) ?? 0) + cents(transaction.amount));
  }
  const close = anchor && toDay(anchor.day) < end ? toDay(anchor.day) : null;
  const days: { day: string; cents: number }[] = [];
  let balance = currentCents - (byDay.get(end) ?? 0);
  for (let day = end - 1; day >= start; day--) {
    if (day === close) balance = anchor!.cents;
    days.push({ day: toDate(day), cents: balance });
    balance -= byDay.get(day) ?? 0;
  }
  return days.reverse();
}

// The day a time frame starts, counted back from today. Months clamp to the month's last day,
// so a month before March 31 is February 28 (or 29). ALL has no fixed start.
export function frameStart(today: string, frame: TimeFrame): string | null {
  if (frame === "ALL") return null;
  if (frame === "1W") return toDate(toDay(today) - 7);
  const months = { "1M": 1, "3M": 3, "6M": 6, "1Y": 12 }[frame];
  const [year, month, day] = today.split("-").map(Number);
  const target = new Date(Date.UTC(year, month - 1 - months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, lastDay));
  return utcDay(target);
}

// A card's balance at the end of a day: that day's entry, or for recorded days the nearest
// earlier one within the tolerance. History is sorted by day.
export function balanceOn(history: HistoryDay[], day: string): HistoryDay | null {
  let found: HistoryDay | null = null;
  for (const entry of history) {
    if (entry.day > day) break;
    found = entry;
  }
  if (!found) return null;
  if (found.day === day) return found;
  return found.source === "recorded" && toDay(day) - toDay(found.day) <= RECORDED_TOLERANCE_DAYS ? found : null;
}

// One comparison: the balance on `day` against the current balance.
export type Comparison = { day: string; thenCents: number; nowCents: number };
// The total compares only cards with a USD balance on that day; included of count says how many.
export type TotalComparison = Comparison & { included: number; count: number };
export type BalanceChanges = {
  today: string;
  // Keyed by cardKey(connectionId, cardId), then time frame; null when there isn't enough history.
  cards: Record<string, Record<TimeFrame, Comparison | null>>;
  total: Record<TimeFrame, TotalComparison | null>;
};

export const cardKey = (connectionId: string, cardId: string) => `${connectionId}/${cardId}`;

// Every card's and the total's comparison for every time frame. For ALL, each card goes back to
// its earliest day, and the total goes back to the latest of those so every card with history counts.
export function balanceChanges(connections: Connection[], history: HistoryDay[], today: string): BalanceChanges {
  // Only earlier days can be compared with the current balance.
  const byCard = new Map<string, HistoryDay[]>();
  for (const entry of history.filter((item) => item.day < today).sort((a, b) => a.day.localeCompare(b.day))) {
    const key = cardKey(entry.connectionId, entry.cardId);
    const list = byCard.get(key);
    if (list) list.push(entry); else byCard.set(key, [entry]);
  }
  const cards = connections.flatMap((connection) => connection.cards.map((card) => ({ card, key: cardKey(connection.id, card.id), history: byCard.get(cardKey(connection.id, card.id)) ?? [] })));
  const compare = (nowBalance: number | null, entry: HistoryDay | null): Comparison | null =>
    entry && nowBalance !== null && Number.isFinite(nowBalance) ? { day: entry.day, thenCents: entry.cents, nowCents: cents(nowBalance) } : null;

  const result: BalanceChanges = { today, cards: {}, total: {} as BalanceChanges["total"] };
  for (const { card, key, history: own } of cards) {
    result.cards[key] = Object.fromEntries(TIME_FRAMES.map((frame) => {
      const start = frameStart(today, frame);
      return [frame, compare(card.balance, start === null ? own[0] ?? null : balanceOn(own, start))];
    })) as Record<TimeFrame, Comparison | null>;
  }

  const usd = cards.filter(({ card }) => card.currency === "USD" && card.balance !== null);
  const totalOn = (day: string): TotalComparison | null => {
    const found = usd.map(({ card, history: own }) => compare(card.balance, balanceOn(own, day))).filter((item) => item !== null);
    if (!found.length) return null;
    return { day, thenCents: found.reduce((sum, item) => sum + item.thenCents, 0), nowCents: found.reduce((sum, item) => sum + item.nowCents, 0), included: found.length, count: usd.length };
  };
  const earliest = usd.map(({ history: own }) => own[0]?.day).filter((day) => day !== undefined).sort();
  for (const frame of TIME_FRAMES) {
    const start = frameStart(today, frame);
    result.total[frame] = start !== null ? totalOn(start) : earliest.length ? totalOn(earliest.at(-1)!) : null;
  }
  return result;
}

// Time frames for which any card has history; the others can't be picked.
export function availableFrames(changes: BalanceChanges | null): TimeFrame[] {
  if (!changes) return [];
  return TIME_FRAMES.filter((frame) => Object.values(changes.cards).some((card) => card[frame] !== null));
}

// How a comparison reads: the direction, and a percentage unless the earlier balance was $0 or less.
export type Change = { direction: "up" | "down" | "none"; deltaCents: number; percent: number | null };
export function describeChange({ thenCents, nowCents }: Comparison): Change {
  const deltaCents = nowCents - thenCents;
  return {
    direction: deltaCents > 0 ? "up" : deltaCents < 0 ? "down" : "none",
    deltaCents,
    percent: thenCents > 0 ? (deltaCents / thenCents) * 100 : null,
  };
}
