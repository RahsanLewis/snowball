import type { Connection } from "./types";

// Balance history and balance changes. Days are calendar dates (YYYY-MM-DD) in UTC, like Plaid's.

// A recorded-only card may not have been refreshed on the exact day a month back; its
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

// The same day one month back from today, clamped to the month's last day, so a month before
// March 31 is February 28 (or 29).
export function monthBefore(today: string): string {
  const [year, month, day] = today.split("-").map(Number);
  const target = new Date(Date.UTC(year, month - 2, 1));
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
  // Keyed by cardKey(connectionId, cardId); null when there isn't a balance from a month back.
  cards: Record<string, Comparison | null>;
  total: TotalComparison | null;
};

export const cardKey = (connectionId: string, cardId: string) => `${connectionId}/${cardId}`;

// Every card's and the total's comparison with the same day one month back.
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
  const start = monthBefore(today);

  const result: BalanceChanges = { today, cards: {}, total: null };
  for (const { card, key, history: own } of cards) result.cards[key] = compare(card.balance, balanceOn(own, start));

  const usd = cards.filter(({ card }) => card.currency === "USD" && card.balance !== null);
  const found = usd.map(({ card, history: own }) => compare(card.balance, balanceOn(own, start))).filter((item) => item !== null);
  if (found.length) result.total = { day: start, thenCents: found.reduce((sum, item) => sum + item.thenCents, 0), nowCents: found.reduce((sum, item) => sum + item.nowCents, 0), included: found.length, count: usd.length };
  return result;
}

// The days a balance history chart covers, counting back from today.
export const SERIES_DAYS = 365;
export type SeriesPoint = { day: string; cents: number };
export type BalanceSeries = {
  // Keyed by cardKey(connectionId, cardId): the card's saved days in the last year, oldest first,
  // then today's balance. Empty without an earlier day.
  cards: Record<string, SeriesPoint[]>;
  // The USD cards that have history, added together day by day from the first day they all have
  // one; a card keeps its last saved balance on days it has none. included of count says how many
  // cards that is. Null when no card has history.
  total: { points: SeriesPoint[]; included: number; count: number } | null;
};

// What the balance history API serves: the changes, and the series for charts.
export type BalanceHistoryView = BalanceChanges & { series: BalanceSeries };

// Balance history for charts: each card's, and the total's.
export function balanceSeries(connections: Connection[], history: HistoryDay[], today: string): BalanceSeries {
  const from = toDate(toDay(today) - SERIES_DAYS);
  const byCard = new Map<string, SeriesPoint[]>();
  for (const { connectionId, cardId, day, cents: amount } of history.filter((item) => item.day >= from && item.day < today).sort((a, b) => a.day.localeCompare(b.day))) {
    const key = cardKey(connectionId, cardId);
    const list = byCard.get(key);
    if (list) list.push({ day, cents: amount }); else byCard.set(key, [{ day, cents: amount }]);
  }
  const cards = connections.flatMap((connection) => connection.cards.map((card) => ({ card, key: cardKey(connection.id, card.id) })));
  const known = (balance: number | null): balance is number => balance !== null && Number.isFinite(balance);

  const result: BalanceSeries = { cards: {}, total: null };
  for (const { card, key } of cards) {
    const earlier = byCard.get(key);
    result.cards[key] = earlier && known(card.balance) ? [...earlier, { day: today, cents: cents(card.balance) }] : [];
  }

  const usd = cards.filter(({ card }) => card.currency === "USD" && known(card.balance));
  const charted = usd.filter(({ key }) => result.cards[key].length > 0);
  if (charted.length) {
    const start = Math.max(...charted.map(({ key }) => toDay(result.cards[key][0].day)));
    const end = toDay(today);
    const next = charted.map(() => 0);
    const points: SeriesPoint[] = [];
    for (let day = start; day <= end; day++) {
      const date = toDate(day);
      let sum = 0;
      charted.forEach(({ key }, index) => {
        const own = result.cards[key];
        while (next[index] + 1 < own.length && own[next[index] + 1].day <= date) next[index]++;
        sum += own[next[index]].cents;
      });
      points.push({ day: date, cents: sum });
    }
    result.total = { points, included: charted.length, count: usd.length };
  }
  return result;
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
