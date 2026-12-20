"use client";

import Link from "next/link";
import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import type { Connection, PayoffPlan, PlanPayment } from "@/lib/types";
import { addMonths, catchUpPayment, clampPayment, monthsUntilTarget, movePayment, parsePayment, paymentAt, payoffModel, positionFor, reviewedFigures, SLIDER_MAX, type Estimate, type PayoffModel } from "@/lib/payoff-plan";
import { fetchJson, PAGE_LOAD_TIMEOUT_MS } from "@/lib/fetch-json";
import { dollars, dueDate, monthLabel } from "@/lib/format";
import { lastDayOf, plannedInterestLeft, type MonthCheck, type Milestone, type PaceView } from "@/lib/pace";
import { PaceChart, PayoffProjectionChart } from "./charts";
import { useConnections } from "./connections-provider";
import { InfoTip } from "./info-tip";

type Saved = { plan: PayoffPlan | null; stale: boolean; needsRecalculation: boolean };

// Whole-dollar amounts drop the cents.
const shortDollars = (cents: number) => cents % 100 ? dollars(cents) : dollars(cents).slice(0, -3);

// Months with no whole-dollar payment that finishes in them can't be picked.
function PayoffMonthPicker({ id, model, value, onChange, disabled }: {
  id: string; model: PayoffModel; value: string; onChange: (value: string) => void; disabled: boolean;
}) {
  const { earliestMonth, latestMonth } = model;
  const firstYear = Number(earliestMonth.slice(0, 4));
  const lastYear = Number(latestMonth.slice(0, 4));
  const [year, setYear] = useState(Number(value.slice(0, 4)));
  // Follow the slider when it moves the payoff month.
  useEffect(() => { setYear(Number(value.slice(0, 4))); }, [value]);
  const inputs = useRef<Map<string, HTMLInputElement>>(new Map());
  const displayYear = Math.min(lastYear, Math.max(firstYear, year));
  const monthNames = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  const options = monthNames.map((name, index) => {
    const key = `${displayYear}-${String(index + 1).padStart(2, "0")}`;
    return { name, key, available: key === value || model.paymentFor(key) !== null };
  });
  const tabKey = options.find((option) => option.key === value)?.key ?? options.find((option) => option.available)?.key;
  const duration = monthsUntilTarget(value);

  // Skips months that can't be picked.
  function move(key: string, offset: number) {
    let next = addMonths(key, offset);
    while (next >= earliestMonth && next <= latestMonth && model.paymentFor(next) === null) next = addMonths(next, Math.sign(offset));
    if (next < earliestMonth || next > latestMonth) return;
    setYear(Number(next.slice(0, 4)));
    onChange(next);
    requestAnimationFrame(() => inputs.current.get(next)?.focus());
  }

  return <fieldset id={id} className="month-picker" disabled={disabled} aria-describedby="month-limits month-selection">
    <legend>Payoff month</legend>
    <div className="month-picker-toolbar">
      <button type="button" className="year-arrow" aria-label="Previous year" disabled={disabled || displayYear <= firstYear} onClick={() => setYear(displayYear - 1)}><span aria-hidden="true">‹</span></button>
      <select className="picker-year" aria-label="Payoff year" value={displayYear} onChange={(event) => setYear(Number(event.target.value))}>{Array.from({ length: lastYear - firstYear + 1 }, (_, index) => firstYear + index).map((option) => <option key={option} value={option}>{option}</option>)}</select>
      <button type="button" className="year-arrow" aria-label="Next year" disabled={disabled || displayYear >= lastYear} onClick={() => setYear(displayYear + 1)}><span aria-hidden="true">›</span></button>
    </div>
    <div className="month-picker-grid">{options.map(({ name, key, available }) => <label key={key} className={`month-choice${value === key ? " is-selected" : ""}${!available ? " is-unavailable" : ""}`}>
      <input type="radio" name="payoff-month" value={key} checked={value === key} disabled={disabled || !available} tabIndex={key === tabKey ? 0 : -1} aria-label={`${name} ${displayYear}`} ref={(element) => { if (element) inputs.current.set(key, element); else inputs.current.delete(key); }} onChange={() => onChange(key)} onKeyDown={(event) => {
        const offsets: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 3, ArrowUp: -3 };
        if (event.key in offsets) { event.preventDefault(); move(key, offsets[event.key]); }
        if (event.key === "Enter") { event.preventDefault(); onChange(key); }
      }} />
      <span>{name.slice(0, 3)}</span>
    </label>)}</div>
    <p className="month-selection" id="month-selection" role="status" aria-live="polite"><strong>{monthLabel(value)}</strong>{duration !== null && <span className="muted"> · {duration} {duration === 1 ? "month" : "months"} away</span>}</p>
    <p className="month-limits muted" id="month-limits">{earliestMonth === latestMonth
      ? `Any payment you can choose clears this by ${monthLabel(latestMonth)}.`
      : `The soonest possible is ${monthLabel(earliestMonth)}. The lowest payment clears this by ${monthLabel(latestMonth)}.`}</p>
  </fieldset>;
}

// Each rate balance a card was modelled with, or its one APR.
function rateSummary(payment: PlanPayment): string {
  const label = (rate: PlanPayment["rates"][number]) => `${rate.apr}% APR${rate.type === "derived_apr" ? " (from interest charges)" : ""}`;
  if (payment.rates.length <= 1) return payment.rates[0] ? label(payment.rates[0]) : `${payment.apr}% APR`;
  return payment.rates.map((rate) => `${label(rate)} on ${dollars(rate.balanceCents)}`).join(" · ");
}

function PaymentLabel() {
  return <p className="label">Monthly payment <InfoTip label="How this payment is calculated">
    Avalanche: every card gets its minimum, and the rest goes to the highest APR. Interest is charged daily, as card issuers do. An estimate, not a guarantee. <Link href="/about#estimates">How estimates work</Link>
  </InfoTip></p>;
}

const PaymentAmount = ({ plan }: { plan: Estimate }) => <>{dollars(plan.monthlyBudgetCents)}<span className="per"> / month</span></>;

// How a plan's first month is split between cards, closed until someone asks for it.
function FirstMonth({ plan }: { plan: Estimate }) {
  return <details className="disclosure group">
    <summary>First month by card</summary>
    <ul className="rows">{plan.initialPayments.map((payment) => <li key={`${payment.connectionId}:${payment.cardId}`}><div className="row">
      <span className="row-main"><span className="row-title">{payment.name}</span><span className="muted">{payment.mask ? `•••• ${payment.mask} · ` : ""}{rateSummary(payment)}</span></span>
      <span className="amount">{dollars(payment.paymentCents)}</span>
    </div></li>)}</ul>
  </details>;
}

function useSavedPlan(connections: Connection[]) {
  const [saved, setSaved] = useState<Saved>({ plan: null, stale: false, needsRecalculation: false });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  // Stays true while a later load runs, so the slider isn't replaced by "Loading…".
  const [ready, setReady] = useState(false);
  const revision = useRef(0);
  useEffect(() => {
    let active = true;
    const current = ++revision.current;
    setLoading(true); setLoadError(false);
    fetchJson<Saved>("/api/payoff-plan", { timeoutMs: PAGE_LOAD_TIMEOUT_MS, fallback: "Couldn’t load your plan." }).then((data) => { if (active && current === revision.current) { setSaved(data); setReady(true); } })
      .catch(() => { if (active && current === revision.current) setLoadError(true); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [connections]);
  return { saved, setSaved, loading, loadError, ready, revision };
}

// Pace for the saved plan, loaded again whenever the plan or the cards change. Null until it has
// loaded, and when it can't be: pace is extra, so the plan is shown without it.
function usePace(plan: PayoffPlan | null, connections: Connection[]): PaceView | null {
  const [pace, setPace] = useState<PaceView | null>(null);
  useEffect(() => {
    let active = true;
    setPace(null);
    if (!plan) return;
    fetchJson<PaceView>("/api/pace", { timeoutMs: PAGE_LOAD_TIMEOUT_MS, fallback: "Couldn’t load your pace." })
      .then((data) => { if (active) setPace(data); }).catch(() => {});
    return () => { active = false; };
  }, [plan, connections]);
  return pace;
}

const paceWords = { behind: "Behind", on_pace: "On pace", ahead: "Ahead" } as const;
// "Behind by $240.00"; on pace has no amount.
function paceHeadline(check: MonthCheck & { status: NonNullable<MonthCheck["status"]> }): string {
  const gap = Math.abs(check.owedCents - check.plannedCents);
  return check.status === "on_pace" ? paceWords.on_pace : `${paceWords[check.status]} by ${dollars(gap)}`;
}

// Compact plan tile for the home page.
export function PlanSummary({ connections }: { connections: Connection[] }) {
  const { saved, loading, loadError } = useSavedPlan(connections);
  const plan = saved.plan;
  const pace = usePace(plan, connections);
  const latest = pace?.state === "tracked" ? pace.months.at(-1) : undefined;
  return <Link className="tile" href="/plan">
    <span className="tile-label">Payoff plan{!loading && !loadError && plan && saved.stale && <span className="flag">Needs update</span>}</span>
    <span className={`tile-value${plan ? "" : " muted"}`}>{loading ? "…" : loadError ? "Couldn’t load" : plan ? <PaymentAmount plan={plan} /> : "Not set up"}</span>
    {plan ? <span className="muted">Debt-free by {monthLabel(plan.estimatedPayoffMonth)}</span>
      : !loading && !loadError && <span className="link-text">Set up plan</span>}
    {plan && latest && (latest.status
      ? <span className={`pace-line pace-${latest.status}`}>{paceHeadline(latest)}<span className="muted"> at the end of {monthLabel(latest.month)}</span></span>
      : <span className="pace-line muted">Pace couldn’t be checked for {monthLabel(latest.month)}</span>)}
  </Link>;
}

// Today, kept current when someone comes back to a page left open overnight: interest is counted
// from today, and the server calculates with its own date when saving.
const utcDay = (date: Date) => date.toISOString().slice(0, 10);
function useToday() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const update = () => setNow((current) => utcDay(current) === utcDay(new Date()) ? current : new Date());
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  return now;
}

// The monthly payment, shown large and typed over in place. Enter or leaving the field applies it.
function PaymentInput({ cents, onCommit, disabled }: { cents: number; onCommit: (text: string) => void; disabled: boolean }) {
  const shown = shortDollars(cents).slice(1);
  const [draft, setDraft] = useState<string | null>(null);
  const canceled = useRef(false);
  const text = draft ?? shown;
  function finish() {
    if (draft !== null && !canceled.current && draft.trim() !== shown) onCommit(draft);
    canceled.current = false; setDraft(null);
  }
  return <p className="hero-amount payment-entry">
    <span aria-hidden="true">$</span><input type="text" inputMode="decimal" autoComplete="off" aria-label="Monthly payment in dollars" value={text} disabled={disabled} style={{ width: `${Math.max(1, text.length) + 0.3}ch` }}
      onFocus={(event) => event.target.select()} onChange={(event) => setDraft(event.target.value)} onBlur={finish}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.currentTarget.blur();
        if (event.key === "Escape") { canceled.current = true; event.currentTarget.blur(); }
      }} /><span className="per"> / month</span>
  </p>;
}

// Why paying more than the highest payment doesn't help.
function whyHighest(model: PayoffModel): string {
  const { startMonth, initialPayments } = model.estimate(model.highestCents);
  const amount = shortDollars(model.highestCents);
  if (model.earliestMonth === addMonths(startMonth, 1)) return `${amount} pays off everything in the first month.`;
  const rates = initialPayments.flatMap((payment) => payment.rates);
  const unpaid = rates.reduce((sum, rate) => sum + rate.balanceCents, 0) > model.highestCents;
  const interestFree = rates.filter((rate) => rate.apr === 0).length;
  return [`${amount} pays off everything that costs you interest in the first month.`,
    unpaid && interestFree > 0 && `Paying more would only clear your 0% ${interestFree === 1 ? "balance" : "balances"} sooner.`,
    `You’d still finish in ${monthLabel(model.earliestMonth)}, because the last interest posts on a later statement.`].filter(Boolean).join(" ");
}

function PaymentSlider({ model, cents, valueText, onChange, disabled }: {
  model: PayoffModel; cents: number; valueText: string; onChange: (cents: number) => void; disabled: boolean;
}) {
  // The browser's own key steps are too small to reach the next round amount, so keys move by stops.
  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    const stops: Record<string, number> = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1, PageUp: 10, PageDown: -10 };
    if (!(event.key in stops)) return;
    event.preventDefault();
    onChange(movePayment(cents, stops[event.key], model));
  }
  const position = positionFor(cents, model);
  const goodValue = model.goodValueCents;
  return <div className="payment-slider">
    <div className="slider-track">
    <input type="range" min={0} max={SLIDER_MAX} step="any" value={position} aria-label="Monthly payment" aria-valuetext={valueText}
      disabled={disabled || model.lowestCents === model.highestCents} style={{ "--filled": `${position / SLIDER_MAX * 100}%` } as CSSProperties}
      onChange={(event) => onChange(paymentAt(Number(event.target.value), model))} onKeyDown={onKeyDown} />
    {goodValue !== null && goodValue !== cents && <span className="slider-mark" aria-hidden="true" style={{ "--at": positionFor(goodValue, model) / SLIDER_MAX } as CSSProperties} />}
    </div>
    <div className="slider-ends muted">
      <span><span className="sr-only">Lowest payment </span>{shortDollars(model.lowestCents)}</span>
      {goodValue !== null && <span className="good-value">
        <span className="good-value-dot" aria-hidden="true" />
        <button type="button" className="text-button" disabled={disabled} onClick={() => onChange(goodValue)}>Good value {shortDollars(goodValue)}</button>
        <InfoTip label="What good value means">From here up, at least half of each payment goes to your debt. Below it, most goes to interest at first, so small cuts can add years. Paying more still saves interest, but each extra dollar saves less time. A rule of thumb, not advice. <Link href="/about#estimates">How estimates work</Link></InfoTip>
      </span>}
      <span><span className="sr-only">Highest payment </span>{shortDollars(model.highestCents)} <InfoTip label="Why the slider stops here">{whyHighest(model)}</InfoTip></span>
    </div>
  </div>;
}

function duration(months: number): string {
  const years = Math.floor(months / 12);
  const rest = months % 12;
  return [years && `${years} ${years === 1 ? "year" : "years"}`, rest && `${rest} ${rest === 1 ? "month" : "months"}`].filter(Boolean).join(", ");
}
function monthsBetween(from: string, to: string): number {
  const [fromYear, fromMonth] = from.split("-").map(Number);
  const [toYear, toMonth] = to.split("-").map(Number);
  return (toYear - fromYear) * 12 + toMonth - fromMonth;
}

// How much better an estimate is than the lowest payment; null when it isn't.
function savings(estimate: Estimate, lowest: Estimate): string | null {
  const interest = lowest.interestCents - estimate.interestCents;
  const months = monthsBetween(estimate.estimatedPayoffMonth, lowest.estimatedPayoffMonth);
  if (estimate.monthlyBudgetCents <= lowest.monthlyBudgetCents || interest < 0 || months < 0) return null;
  const parts = [interest > 0 && `${dollars(interest)} in interest`, months > 0 && duration(months)].filter(Boolean);
  return parts.length ? `Saves ${parts.join(" and ")} compared with the lowest payment.` : null;
}

function milestoneLabel(milestone: Milestone): string {
  if (milestone.kind === "card") return `Paid off ${milestone.cardName}`;
  if (milestone.kind === "debt_free") return "Debt-free";
  return `Debt down by ${{ 25: "a quarter", 50: "half", 75: "three quarters" }[milestone.paidOff]}`;
}

const monthCount = (months: number) => `${months} ${months === 1 ? "month" : "months"}`;

// Where the saved plan stands: the newest pace check, where today's balances lead, a catch-up
// payment when behind, the next check, and the milestones reached. `expected` is the saved payment
// with today's cards; it and `model` are null when no estimate can be made (as when nothing is owed).
function PaceSection({ pace, plan, model, expected, owedCents, today, onCatchUp, disabled }: {
  pace: PaceView; plan: PayoffPlan; model: PayoffModel | null; expected: Estimate | null; owedCents: number; today: string;
  onCatchUp: (cents: number) => void; disabled: boolean;
}) {
  const latest = pace.months.at(-1);
  const status = latest?.status ?? null;
  const planned = plan.estimatedPayoffMonth;
  const drift = expected ? monthsBetween(planned, expected.estimatedPayoffMonth) : 0;
  const catchUp = model && expected && status === "behind" && drift > 0 ? catchUpPayment(model, planned) : null;
  const interestLeft = plannedInterestLeft(plan, today);
  const interestSaved = status === "ahead" && expected && interestLeft !== null ? interestLeft - expected.interestCents : 0;
  const debtFree = pace.milestones.some((milestone) => milestone.kind === "debt_free") && owedCents === 0;
  return <section className="panel group pace" aria-labelledby="pace-title">
    <h2 className="panel-title" id="pace-title">Pace <InfoTip label="How pace is worked out">
      At the end of each month, the total you owe is compared with what your plan had for that month when you saved it. Within {dollars(pace.toleranceCents)} (5% of your monthly payment) is on pace. <Link href="/about#pace">How pace works</Link>
    </InfoTip></h2>
    {debtFree ? <p className="pace-status pace-ahead">You’re debt-free.</p>
      : !latest ? <p className="muted">Your first pace check comes at the end of {monthLabel(addMonths(plan.startMonth, 1))}, your plan’s first payment month.</p>
      : latest.status === null ? <p className="muted">Pace for {monthLabel(latest.month)} couldn’t be checked: {latest.missing === 1 ? "one card has" : `${latest.missing} cards have`} no balance for its last day. Refreshing can fill it in when the bank shares transactions.</p>
      : <>
        <p className={`pace-status pace-${latest.status}`}>{paceHeadline(latest)}</p>
        <p className="muted">At the end of {monthLabel(latest.month)} you owed {dollars(latest.owedCents)}; your plan had {dollars(latest.plannedCents)}.</p>
      </>}
    {!debtFree && expected && (latest?.status ?? null) !== null && <p>
      Planned debt-free by {monthLabel(planned)}. {drift === 0 ? "You’re still heading for it."
        : `At ${shortDollars(expected.monthlyBudgetCents)} a month you’re now heading for ${monthLabel(expected.estimatedPayoffMonth)}, ${monthCount(Math.abs(drift))} ${drift > 0 ? "later" : "sooner"}.`}
      {interestSaved > 0 && ` That’s about ${dollars(interestSaved)} less interest than planned.`}
    </p>}
    {catchUp && catchUp.cents > plan.monthlyBudgetCents && <div className="catch-up">
      <p>{catchUp.reachable
        ? <><strong>{shortDollars(catchUp.cents)} a month</strong> gets you back to {monthLabel(catchUp.month)}.</>
        : <>{monthLabel(planned)} is out of reach now. The most that helps, <strong>{shortDollars(catchUp.cents)} a month</strong>, finishes in {monthLabel(catchUp.month)}.</>}</p>
      <button type="button" className="secondary" disabled={disabled} onClick={() => onCatchUp(catchUp.cents)}>Review catch-up payment</button>
    </div>}
    {!debtFree && pace.next && <p className="muted pace-next">Next check: your plan has you at {dollars(pace.next.plannedCents)} by {dueDate(lastDayOf(pace.next.month))}. You owe {dollars(owedCents)} today.</p>}
    {plan.projection && pace.months.some((check) => check.status !== null) && <PaceChart planned={plan.projection} checks={pace.months} today={{ month: today.slice(0, 7), cents: owedCents }} />}
    {pace.milestones.length > 0 && <>
      <h3 className="label milestones-title">Milestones</h3>
      <ul className="milestones">{pace.milestones.map((milestone) => <li key={milestone.key}>
        <span className="milestone-mark" aria-hidden="true">✓</span>{milestoneLabel(milestone)}<span className="muted"> · {monthLabel(milestone.month)}</span>
      </li>)}</ul>
    </>}
  </section>;
}

// What every USD card owes today, in cents, as plans count it: a credit balance owes nothing.
const owedToday = (connections: Connection[]) => connections.flatMap((connection) => connection.cards)
  .reduce((sum, card) => card.currency === "USD" && card.balance !== null && card.balance > 0 ? sum + Math.round(card.balance * 100) : sum, 0);

export function PayoffPlanPanel() {
  const { data, loading: connectionsLoading, busy: connectionsBusy } = useConnections();
  const connections = data.connections;
  const { saved, setSaved, loading, loadError, ready, revision } = useSavedPlan(connections);
  const now = useToday();
  // The payment chosen on this page; null until then, when the saved plan's (or the lowest) is used.
  const [chosen, setChosen] = useState<number | null>(null);
  const [picking, setPicking] = useState(false);
  const [note, setNote] = useState("");
  const [problem, setProblem] = useState("");
  const [saving, setSaving] = useState(false);
  const pickerId = useId();
  const dateButton = useRef<HTMLButtonElement>(null);
  const hasCards = connections.length > 0;
  const plan = saved.plan;
  const pace = usePace(plan, connections);

  const { model, modelError } = useMemo((): { model: PayoffModel | null; modelError: string } => {
    if (!hasCards) return { model: null, modelError: "" };
    try { return { model: payoffModel(connections, now), modelError: "" }; }
    catch (error) { return { model: null, modelError: error instanceof Error ? error.message : "Couldn’t calculate your plan." }; }
  }, [connections, hasCards, now]);
  const cents = model && clampPayment(chosen ?? plan?.monthlyBudgetCents ?? model.lowestCents, model);
  const lowest = useMemo(() => model?.estimate(model.lowestCents) ?? null, [model]);
  const calculated = useMemo(() => model && cents !== null ? model.estimate(cents) : null, [model, cents]);
  // The saved payment with today's cards. Its notice stays put while the slider moves.
  const kept = useMemo(() => model && plan ? model.estimate(clampPayment(plan.monthlyBudgetCents, model)) : null, [model, plan]);
  // Out of date: the set of cards changed, or the plan was saved before pace existed.
  const outdated = saved.stale;
  const unchanged = plan !== null && !outdated && cents === plan.monthlyBudgetCents;
  // Always today's figures: at the saved payment this is where the plan is heading now, and the
  // pace section sets it against the plan as it was saved.
  const estimate = calculated;
  const paceSection = plan && pace?.state === "tracked" && <PaceSection pace={pace} plan={plan} model={model} expected={kept} owedCents={owedToday(connections)}
    today={utcDay(now)} onCatchUp={(next) => { choose(next); setNote("Catch-up payment selected. Review it, then save your plan."); }} disabled={saving} />;
  const comparison = estimate && lowest && savings(estimate, lowest);
  const projection = useMemo(() => model && cents !== null ? { chosen: model.projection(cents), lowest: model.projection(model.lowestCents) } : null, [model, cents]);

  function choose(next: number) { setChosen(next); setNote(""); setProblem(""); }
  function commitTyped(text: string) {
    if (!model) return;
    const typed = parsePayment(text);
    if (typed === null) { setNote("Enter a dollar amount, such as 500."); return; }
    choose(clampPayment(typed, model));
    if (typed < model.lowestCents) setNote(`${shortDollars(model.lowestCents)} is the lowest payment that covers your minimums and clears the debt.`);
    if (typed > model.highestCents) setNote(`${shortDollars(model.highestCents)} is the most that helps.`);
  }
  function pickMonth(month: string) {
    const payment = model?.paymentFor(month);
    if (payment) choose(payment);
  }
  function cancel() {
    setChosen(null); setNote(""); setProblem(""); setPicking(false);
    dateButton.current?.focus();
  }
  async function save() {
    if (!calculated) return;
    setSaving(true); setProblem(""); setNote("");
    ++revision.current;
    try {
      setSaved(await fetchJson<Saved>("/api/payoff-plan", { method: "POST", fallback: "Couldn’t save your plan. Please try again.",
        body: { monthlyBudgetCents: calculated.monthlyBudgetCents, reviewed: reviewedFigures(calculated) } }));
      setChosen(null); setPicking(false); setNote("Plan saved.");
    } catch (error) { setProblem(error instanceof Error ? error.message : "Couldn’t save your plan."); }
    finally { setSaving(false); }
  }

  const waiting = connectionsLoading || (loading && !ready);
  return <section aria-labelledby="payoff-title" aria-busy={waiting || saving}>
    <h1 className="page-title" id="payoff-title">Payoff plan</h1>
    {waiting ? <p className="muted" role="status">Loading…</p>
      : !hasCards ? <div className="empty-inline">
        <p className="muted">Connect a card to create a payoff plan.</p>
        <Link className="primary" href="/">Go to cards</Link>
      </div>
      : loadError ? <p className="notice error" role="alert">Couldn’t load your plan. Reload this page to try again.</p>
      : model && estimate && cents !== null ? <>
        {saved.needsRecalculation && <p className="notice">Your previous plan needs to be recalculated. Choose a payment and save it.</p>}
        {outdated && plan && kept && <p className="notice">{plan.projection ? "Your cards changed since you saved, so your pace is paused." : "Save your plan again to start tracking your pace against it."} {kept.monthlyBudgetCents === plan.monthlyBudgetCents
          ? kept.estimatedPayoffMonth === plan.estimatedPayoffMonth ? `You’re still debt-free by ${monthLabel(kept.estimatedPayoffMonth)}.` : `You’d now be debt-free by ${monthLabel(kept.estimatedPayoffMonth)}, not ${monthLabel(plan.estimatedPayoffMonth)}.`
          : `${shortDollars(plan.monthlyBudgetCents)} a month is now ${kept.monthlyBudgetCents > plan.monthlyBudgetCents ? "too low" : "more than helps"}, so the plan moves to ${shortDollars(kept.monthlyBudgetCents)}.`} Save to update.</p>}
        {!outdated && plan && kept && kept.monthlyBudgetCents !== plan.monthlyBudgetCents && <p className="notice">{shortDollars(plan.monthlyBudgetCents)} a month is now {kept.monthlyBudgetCents > plan.monthlyBudgetCents ? "too low to cover your minimums and clear the debt" : "more than helps"}, so the slider is at {shortDollars(kept.monthlyBudgetCents)}. Save to update your plan.</p>}
        {paceSection}
        <div className="plan-grid">
        <div>
        <section className="hero planner">
          <PaymentLabel />
          <PaymentInput cents={cents} onCommit={commitTyped} disabled={saving} />
          <PaymentSlider model={model} cents={cents} onChange={choose} disabled={saving}
            valueText={`${shortDollars(cents)} a month, debt-free by ${monthLabel(estimate.estimatedPayoffMonth)}, ${dollars(estimate.interestCents)} interest`} />
          <p className="planner-note muted" role="status">{note}</p>
          <div className="outcomes">
            <button type="button" ref={dateButton} className="tile outcome-button" aria-expanded={picking} aria-controls={picking ? pickerId : undefined} disabled={saving} onClick={() => setPicking(!picking)}>
              <span className="tile-label">Debt-free by<span className="link-text">{picking ? "Done" : "Change"}</span></span>
              <span className="tile-value">{monthLabel(estimate.estimatedPayoffMonth)}</span>
            </button>
            <div className="tile">
              <span className="tile-label"><span>Estimated interest <InfoTip label="Savings and total paid">
                {comparison && <span className="info-line">{comparison}</span>}
                <span className="info-line">You’d pay {dollars(estimate.totalPaidCents)} in total.</span>
              </InfoTip></span></span>
              <span className="tile-value">{dollars(estimate.interestCents)}</span>
            </div>
          </div>
          {picking && <PayoffMonthPicker id={pickerId} model={model} value={estimate.estimatedPayoffMonth} onChange={pickMonth} disabled={saving} />}
          {!unchanged && <div className="actions">
            <button className="primary" disabled={saving || connectionsBusy !== null} onClick={() => void save()}>{saving ? "Saving…" : "Save plan"}</button>
            {plan && chosen !== null && <button className="secondary" disabled={saving} onClick={cancel}>Cancel</button>}
          </div>}
        </section>
        {problem && <p className="notice error" role="alert">{problem}</p>}
        </div>
        <div>
          {projection && <section className="panel group" aria-labelledby="projection-title">
            <h2 className="panel-title" id="projection-title">Payoff projection</h2>
            <PayoffProjectionChart chosen={projection.chosen} lowest={projection.lowest} paymentCents={cents} lowestCents={model.lowestCents} />
          </section>}
          <FirstMonth plan={estimate} />
        </div>
        </div>
      </>
      : <>
        <p className="notice error" role="alert">{modelError}</p>
        {paceSection}
        {plan && <>
          <section className="hero">
            <PaymentLabel />
            <p className="hero-amount"><PaymentAmount plan={plan} /></p>
            <p className="muted">Your saved plan, debt-free by {monthLabel(plan.estimatedPayoffMonth)}. It can’t be updated until the problem above is fixed.</p>
          </section>
          <FirstMonth plan={plan} />
        </>}
      </>}
    {connections.some((connection) => connection.error) && <p className="notice">Some card details couldn’t refresh, so this plan may use earlier balances, APRs, and minimums.</p>}
  </section>;
}
