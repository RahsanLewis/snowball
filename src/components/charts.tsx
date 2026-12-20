"use client";

import { useId } from "react";
import { Area, AreaChart, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { SeriesPoint } from "@/lib/balance-history";
import { dollars, dueDate, money, monthLabel } from "@/lib/format";
import type { MonthCheck } from "@/lib/pace";
import type { ProjectionPoint } from "@/lib/payoff-plan";
import { creditUse } from "@/lib/summary";
import type { Card, SavedProjectionPoint } from "@/lib/types";

// A steady shade of grey for a card's stand-in artwork, from its name and last digits.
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

// The longest stretch of a saved plan the pace chart draws.
const PACE_CHART_MONTHS = 60;

// Pace: the saved plan's payoff projection (dashed) against what was really owed at each month's
// end, ending with today's total under the current month. Months that couldn't be checked leave a
// gap that the line bridges.
export function PaceChart({ planned, checks, today }: { planned: SavedProjectionPoint[]; checks: MonthCheck[]; today: { month: string; cents: number } }) {
  const owed = new Map<string, number>([[planned[0].month, planned[0].cents]]);
  for (const check of checks) if (check.owedCents !== null) owed.set(check.month, check.owedCents);
  owed.set(today.month, today.cents);
  const plannedAt = new Map(planned.map((point) => [point.month, point.cents]));
  const months = [...new Set([...planned.map((point) => point.month), ...owed.keys()])].sort().slice(0, PACE_CHART_MONTHS);
  const data = months.map((month) => ({ month, planned: (plannedAt.get(month) ?? 0) / 100, owed: owed.has(month) ? owed.get(month)! / 100 : undefined }));
  const payoff = planned[planned.length - 1].month;
  return <>
    <figure className="chart chart-pace">
      <figcaption className="sr-only">Your plan against what you owed: {dollars(planned[0].cents)} when the plan was saved in {monthLabel(planned[0].month)}, planned to reach zero in {monthLabel(payoff)}; {dollars(today.cents)} owed today.</figcaption>
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={data} margin={{ top: 6, right: 8, bottom: 0, left: 0 }}>
          <CartesianGrid vertical={false} stroke="var(--line)" />
          <XAxis dataKey="month" tickFormatter={shortMonth} tickLine={false} axisLine={false} minTickGap={40} tick={axisTick} />
          <YAxis domain={[0, "auto"]} tickFormatter={compactDollars} tickLine={false} axisLine={false} width={56} tick={axisTick} />
          <Tooltip {...tooltipStyle} cursor={{ stroke: "var(--control)", strokeOpacity: 0.5 }} labelFormatter={(month) => monthLabel(String(month))}
            formatter={(value, name) => [money(Number(value), "USD"), name === "planned" ? "Your plan" : "You owed"]} />
          <Line type="linear" dataKey="planned" stroke="var(--control)" strokeWidth={1.5} strokeDasharray="5 4" dot={false} isAnimationActive={false} />
          <Line type="linear" dataKey="owed" stroke="var(--chart-line)" strokeWidth={2.25} dot={{ r: 2.5 }} connectNulls isAnimationActive={false} />
        </ComposedChart>
      </ResponsiveContainer>
    </figure>
    <ul className="chart-legend">
      <li><span className="legend-line" aria-hidden="true" />What you owed at each month’s end, and today</li>
      <li className="muted"><span className="legend-line is-dashed" aria-hidden="true" />Your plan as saved: debt-free by {monthLabel(payoff)}{months.length < planned.length ? " (continues past this chart)" : ""}</li>
    </ul>
  </>;
}
