"use client";

import { useId, type CSSProperties } from "react";
import { Area, AreaChart, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { SeriesPoint } from "@/lib/balance-history";
import { dollars, dueDate, money, monthLabel } from "@/lib/format";
import type { ProjectionPoint } from "@/lib/payoff-plan";
import { creditUse, debtSplit } from "@/lib/summary";
import type { Card, Connection } from "@/lib/types";

// A steady shade of grey for a card, from its name and last digits: its artwork and its part of
// the debt split share it.
export const cardShade = (card: Card) => `${24 + [...`${card.name}${card.mask ?? ""}`].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) % 36, 7)}%`;

const percent = (share: number) => `${Math.round(share * 100)}%`;
const compactDollars = (value: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 1 }).format(value);
const shortDay = (day: string) => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${day}T00:00:00Z`));
const shortMonth = (month: string) => new Intl.DateTimeFormat("en-US", { month: "short", year: "2-digit", timeZone: "UTC" }).format(new Date(`${month}-01T00:00:00Z`));

const axisTick = { fill: "var(--muted)", fontSize: 12 };
const tooltipStyle = {
  contentStyle: { padding: "0.5rem 0.75rem", border: "1px solid var(--line)", borderRadius: 10, background: "var(--surface)", boxShadow: "var(--shadow-pop)", fontSize: 13 },
  labelStyle: { color: "var(--muted)", marginBottom: 2 },
  itemStyle: { color: "var(--text)", padding: 0 },
};

// Credit use as a thin bar. Over 90% of the limit it turns red; over the limit it stays full.
// The percentage is written next to it by the caller, so the bar itself is decorative.
export function CreditUseBar({ card }: { card: Card }) {
  const use = creditUse(card);
  if (use === null) return null;
  return <span className={`use-bar${use >= 0.9 ? " is-high" : ""}`} aria-hidden="true"><span style={{ width: `${Math.min(1, use) * 100}%` }} /></span>;
}
export function creditUseLabel(card: Card): string | null {
  const use = creditUse(card);
  return use === null ? null : `${percent(use)} of limit used`;
}

// How the total owed divides between cards: one stacked bar, and a line for each card.
export function DebtSplit({ connections }: { connections: Connection[] }) {
  const split = debtSplit(connections);
  if (split.length < 2) return null;
  const shade = (card: Card) => ({ "--shade": cardShade(card) }) as CSSProperties;
  return <section className="panel split" aria-labelledby="split-title">
    <h2 className="panel-title" id="split-title">Debt by card</h2>
    <div className="split-bar" aria-hidden="true">{split.map(({ card, connection, share }) =>
      <span key={`${connection.id}/${card.id}`} style={{ ...shade(card), flexGrow: share }} />)}</div>
    <ul className="split-legend">{split.map(({ card, connection, share }) => <li key={`${connection.id}/${card.id}`}>
      <span className="split-dot" aria-hidden="true" style={shade(card)} />
      <span className="split-name">{card.name}</span>
      <span className="muted">{share < 0.005 ? "under 1%" : percent(share)}</span>
      <span className="amount">{money(card.balance, card.currency)}</span>
    </li>)}</ul>
  </section>;
}

// A balance history line. compact: no axes, for the total's panel on the home page.
export function BalanceHistoryChart({ points, currency, compact = false }: { points: SeriesPoint[]; currency: string | null; compact?: boolean }) {
  const gradient = `history-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  if (points.length < 2) return null;
  const data = points.map(({ day, cents }) => ({ day, balance: cents / 100 }));
  const first = points[0];
  const last = points[points.length - 1];
  return <figure className={`chart ${compact ? "chart-compact" : "chart-history"}`}>
    <figcaption className="sr-only">Balance history from {dueDate(first.day)} to {dueDate(last.day)}: {money(first.cents / 100, currency)} then, {money(last.cents / 100, currency)} now.</figcaption>
    <ResponsiveContainer width="100%" height="100%">
      <AreaChart data={data} margin={{ top: 6, right: 4, bottom: 0, left: 0 }}>
        <defs><linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--chart-line)" stopOpacity={0.28} />
          <stop offset="100%" stopColor="var(--chart-line)" stopOpacity={0} />
        </linearGradient></defs>
        {!compact && <CartesianGrid vertical={false} stroke="var(--line)" />}
        <XAxis dataKey="day" hide={compact} tickFormatter={shortDay} tickLine={false} axisLine={false} minTickGap={56} tick={axisTick} />
        <YAxis hide={compact} domain={["auto", "auto"]} tickFormatter={compactDollars} tickLine={false} axisLine={false} width={56} tick={axisTick} />
        <Tooltip {...tooltipStyle} cursor={{ stroke: "var(--chart-line)", strokeOpacity: 0.4 }} labelFormatter={(day) => dueDate(String(day))} formatter={(value) => [money(Number(value), currency), "Balance"]} />
        <Area type="linear" dataKey="balance" stroke="var(--chart-line)" strokeWidth={2} fill={`url(#${gradient})`} dot={false} isAnimationActive={false} />
      </AreaChart>
    </ResponsiveContainer>
  </figure>;
}

// The payoff projection at the chosen payment, against the lowest payment's. A lowest payment that
// runs for decades would flatten the chosen line, so the chart stops at 2.5 times the chosen
// plan's length (at least 30 months) and says when the lowest payment finishes.
export function PayoffProjectionChart({ chosen, lowest, paymentCents, lowestCents }: {
  chosen: ProjectionPoint[]; lowest: ProjectionPoint[]; paymentCents: number; lowestCents: number;
}) {
  const gradient = `projection-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const compare = lowestCents < paymentCents;
  const shown = compare ? Math.min(lowest.length, Math.max(31, Math.ceil((chosen.length - 1) * 2.5) + 1)) : chosen.length;
  const data = Array.from({ length: shown }, (_, index) => ({
    month: (chosen[index] ?? lowest[index]).month,
    chosen: index < chosen.length ? chosen[index].cents / 100 : undefined,
    lowest: compare ? lowest[index].cents / 100 : undefined,
  }));
  const payoff = chosen[chosen.length - 1].month;
  const lowestPayoff = lowest[lowest.length - 1].month;
  return <>
    <figure className="chart chart-projection">
      <figcaption className="sr-only">Payoff projection: {dollars(chosen[0].cents)} owed today falls to zero in {monthLabel(payoff)} at {dollars(paymentCents)} a month{compare ? `, and in ${monthLabel(lowestPayoff)} at the lowest payment of ${dollars(lowestCents)}` : ""}.</figcaption>
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={data} margin={{ top: 6, right: 8, bottom: 0, left: 0 }}>
          <defs><linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--chart-line)" stopOpacity={0.3} />
            <stop offset="100%" stopColor="var(--chart-line)" stopOpacity={0.02} />
          </linearGradient></defs>
          <CartesianGrid vertical={false} stroke="var(--line)" />
          <XAxis dataKey="month" tickFormatter={shortMonth} tickLine={false} axisLine={false} minTickGap={40} tick={axisTick} />
          <YAxis domain={[0, "auto"]} tickFormatter={compactDollars} tickLine={false} axisLine={false} width={56} tick={axisTick} />
          <Tooltip {...tooltipStyle} cursor={{ stroke: "var(--control)", strokeOpacity: 0.5 }} labelFormatter={(month) => monthLabel(String(month))}
            formatter={(value, name) => [money(Number(value), "USD"), name === "lowest" ? "At the lowest payment" : "At this payment"]} />
          {compare && <Line type="linear" dataKey="lowest" stroke="var(--control)" strokeWidth={1.5} strokeDasharray="5 4" dot={false} isAnimationActive={false} />}
          <Area type="linear" dataKey="chosen" stroke="var(--chart-line)" strokeWidth={2.25} fill={`url(#${gradient})`} dot={false} isAnimationActive={false} />
        </ComposedChart>
      </ResponsiveContainer>
    </figure>
    <ul className="chart-legend">
      <li><span className="legend-line" aria-hidden="true" />{dollars(paymentCents)} a month: debt-free by {monthLabel(payoff)}</li>
      {compare && <li className="muted"><span className="legend-line is-dashed" aria-hidden="true" />Lowest payment, {dollars(lowestCents)}: {monthLabel(lowestPayoff)}{shown < lowest.length ? " (continues past this chart)" : ""}</li>}
    </ul>
  </>;
}
