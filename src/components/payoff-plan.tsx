"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Connection, PayoffPlan, PlanPayment } from "@/lib/types";
import { addMonths, monthKey, monthsUntilTarget } from "@/lib/payoff-plan";
import { fetchJson, PAGE_LOAD_TIMEOUT_MS } from "@/lib/fetch-json";
import { dollars, monthLabel } from "@/lib/format";
import { latestOnly } from "@/lib/latest-only";
import { useConnections } from "./connections-provider";
import { InfoTip } from "./info-tip";

type Saved = { plan: PayoffPlan | null; stale: boolean; needsRecalculation: boolean };
type Preview = { estimate: PayoffPlan; quote: string };
// retry: whether calculating the same month again could help.
type Problem = { text: string; retry: boolean };

// Loading the saved plan times out; calculating one doesn't.
function planRequest<T>(body?: unknown): Promise<T> {
  return body
    ? fetchJson<T>("/api/payoff-plan", { method: "POST", body, fallback: "Couldn’t calculate your plan. Please try again." })
    : fetchJson<T>("/api/payoff-plan", { timeoutMs: PAGE_LOAD_TIMEOUT_MS, fallback: "Couldn’t load your plan." });
}

function PayoffMonthPicker({ value, onChange, disabled }: {
  value: string; onChange: (value: string) => void; disabled: boolean;
}) {
  const currentMonth = monthKey(new Date());
  const earliest = addMonths(currentMonth, 1);
  const latest = addMonths(currentMonth, 1200);
  const firstYear = Number(earliest.slice(0, 4));
  const lastYear = Number(latest.slice(0, 4));
  const [year, setYear] = useState(Number((value || earliest).slice(0, 4)));
  const inputs = useRef<Map<string, HTMLInputElement>>(new Map());
  const displayYear = Math.min(lastYear, Math.max(firstYear, year));
  const monthNames = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  const options = monthNames.map((name, index) => {
    const key = `${displayYear}-${String(index + 1).padStart(2, "0")}`;
    return { name, key, available: key >= earliest && key <= latest };
  });
  const tabKey = options.find((option) => option.key === value && option.available)?.key
    ?? options.find((option) => option.available)?.key;
  const duration = monthsUntilTarget(value);

  function move(key: string, offset: number) {
    const next = addMonths(key, offset);
    if (next < earliest || next > latest) return;
    setYear(Number(next.slice(0, 4)));
    onChange(next);
    requestAnimationFrame(() => inputs.current.get(next)?.focus());
  }

  return <fieldset className="month-picker" disabled={disabled} aria-describedby="timeframe-help month-selection">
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
    <p className="month-selection" id="month-selection" role="status" aria-live="polite">{duration !== null
      ? <><strong>{monthLabel(value)}</strong> <span className="muted">· {duration} {duration === 1 ? "month" : "months"} away</span></>
      : <span className="muted">Select a month</span>}</p>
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

const PaymentAmount = ({ plan }: { plan: PayoffPlan }) => <>{dollars(plan.monthlyBudgetCents)}<span className="per"> / month</span></>;

// Everything about a plan below its monthly payment.
function EstimateDetails({ plan }: { plan: PayoffPlan }) {
  return <>
    {plan.estimatedPayoffMonth !== plan.targetMonth && <p className="notice">Your minimum payments clear the debt earlier, by {monthLabel(plan.estimatedPayoffMonth)}.</p>}
    <dl className="details group">
      <div><dt>Debt-free by</dt><dd>{monthLabel(plan.targetMonth)}</dd></div>
      <div><dt>Total interest</dt><dd>{dollars(plan.interestCents)}</dd></div>
      <div><dt>Total paid</dt><dd>{dollars(plan.totalPaidCents)}</dd></div>
    </dl>
    <section className="group">
      <div className="group-head"><h2>First month</h2></div>
      <ul className="rows">{plan.initialPayments.map((payment) => <li key={`${payment.connectionId}:${payment.cardId}`}><div className="row">
        <span className="row-main"><span className="row-title">{payment.name}</span><span className="muted">{payment.mask ? `•••• ${payment.mask} · ` : ""}{rateSummary(payment)}</span></span>
        <span className="amount">{dollars(payment.paymentCents)}</span>
      </div></li>)}</ul>
    </section>
  </>;
}

function useSavedPlan(connections: Connection[]) {
  const [saved, setSaved] = useState<Saved>({ plan: null, stale: false, needsRecalculation: false });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  // Stays true while a later load runs, so an open month picker isn't replaced by "Loading…".
  const [ready, setReady] = useState(false);
  const revision = useRef(0);
  useEffect(() => {
    let active = true;
    const current = ++revision.current;
    setLoading(true); setLoadError(false);
    planRequest<Saved>().then((data) => { if (active && current === revision.current) { setSaved(data); setReady(true); } })
      .catch(() => { if (active && current === revision.current) setLoadError(true); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [connections]);
  return { saved, setSaved, loading, loadError, ready, revision };
}

// Compact plan tile for the home page.
export function PlanSummary({ connections }: { connections: Connection[] }) {
  const { saved, loading, loadError } = useSavedPlan(connections);
  const plan = saved.plan;
  return <Link className="tile" href="/plan">
    <span className="tile-label">Payoff plan{!loading && !loadError && plan && saved.stale && <span className="flag">Needs update</span>}</span>
    <span className={`tile-value${plan ? "" : " muted"}`}>{loading ? "…" : loadError ? "Couldn’t load" : plan ? <PaymentAmount plan={plan} /> : "Not set up"}</span>
    {plan ? <span className="muted">Debt-free by {monthLabel(plan.targetMonth)}</span>
      : !loading && !loadError && <span className="link-text">Set up plan</span>}
  </Link>;
}

export function PayoffPlanPanel() {
  const { data, loading: connectionsLoading, busy: connectionsBusy } = useConnections();
  const connections = data.connections;
  const { saved, setSaved, loading, loadError, ready, revision } = useSavedPlan(connections);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [targetMonth, setTargetMonth] = useState("");
  const [attempt, setAttempt] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const hasCards = connections.length > 0;
  // Without a saved plan the month picker shows right away.
  const choosing = hasCards && (editing || (ready && !loadError && !saved.plan));
  const paused = connectionsLoading || connectionsBusy !== null;
  // The estimate on screen may still be for the previous month; only a matching one can be saved.
  const current = preview?.estimate.targetMonth === targetMonth;
  const calculating = choosing && !!targetMonth && !current && !problem;

  const calculations = useMemo(() => latestOnly(
    (month: string) => planRequest<Preview>({ action: "preview", targetMonth: month }),
    (outcome) => {
      if ("value" in outcome) { setPreview(outcome.value); return; }
      const { error } = outcome;
      setPreview(null);
      setProblem({
        text: error instanceof Error ? error.message : "Couldn’t calculate your plan.",
        // A 400 is about the month or the cards themselves, so asking again gives the same answer.
        retry: (error as { status?: number }).status !== 400,
      });
    },
  ), []);

  useEffect(() => { setPreview(null); }, [connections]);
  // Every pick calculates. It waits while cards refresh, since the server runs one account action
  // at a time, and starts again once they have.
  useEffect(() => {
    setProblem(null);
    if (!choosing || !targetMonth || paused) return;
    calculations.request(targetMonth);
    return () => calculations.cancel();
  }, [calculations, choosing, targetMonth, paused, connections, attempt]);
  useEffect(() => { if (editing) heading.current?.focus(); }, [editing]);

  function begin() {
    const plan = saved.plan;
    if (!plan) return;
    setTargetMonth(monthsUntilTarget(plan.targetMonth) !== null ? plan.targetMonth : addMonths(monthKey(new Date()), 1));
    setPreview(null); setEditing(true);
  }
  function close() {
    setEditing(false); setPreview(null);
    requestAnimationFrame(() => trigger.current?.focus());
  }
  async function save() {
    if (!preview || !current) return;
    setSaving(true); setProblem(null);
    ++revision.current;
    try {
      const result = await planRequest<Saved>({ action: "save", targetMonth: preview.estimate.targetMonth, quote: preview.quote });
      setSaved(result); close();
    } catch (error) { setPreview(null); setProblem({ text: error instanceof Error ? error.message : "Couldn’t save your plan.", retry: true }); }
    finally { setSaving(false); }
  }

  return <section aria-labelledby="payoff-title" aria-busy={loading || saving || calculating}>
    <header className="page-head">
      <h1 className="page-title" id="payoff-title">Payoff plan</h1>
      {!choosing && !loading && !loadError && !connectionsLoading && saved.plan && hasCards && <button ref={trigger} className="secondary" onClick={begin}>Change month</button>}
    </header>
    {connectionsLoading || (loading && !choosing) ? <p className="muted" role="status">Loading…</p>
      : loadError && !choosing ? <p className="notice error" role="alert">Couldn’t load your plan. Reload this page to try again.</p>
      : choosing ? <>
        <h2 className="step-title" ref={heading} tabIndex={-1}>When do you want to be debt-free?</h2>
        <p className="muted" id="timeframe-help">{saved.needsRecalculation && "Your previous plan needs to be recalculated. "}Pick a month, then adjust until the payment fits your budget.</p>
        <PayoffMonthPicker value={targetMonth} onChange={setTargetMonth} disabled={saving} />
        {targetMonth && <section className="hero result">
          <div>
            <PaymentLabel />
            <p className={`hero-amount${preview ? "" : " is-empty"}${calculating ? " is-outdated" : ""}`} aria-hidden={!current}>{preview ? <PaymentAmount plan={preview.estimate} /> : "$–"}</p>
            <p className="sr-only" role="status">{calculating ? "Calculating…" : current && preview ? `Monthly payment ${dollars(preview.estimate.monthlyBudgetCents)}` : ""}</p>
          </div>
          <div className="actions">
            {saved.plan && <button className="secondary" disabled={saving} onClick={close}>Cancel</button>}
            <button className="primary" disabled={saving || paused || !current} onClick={() => void save()}>{saving ? "Saving…" : "Save plan"}</button>
          </div>
        </section>}
        {problem && <div className="notice error" role="alert">{problem.text}{problem.retry && <> <button className="inline-button" onClick={() => setAttempt(attempt + 1)}>Try again</button></>}</div>}
        {preview && <div className={calculating ? "is-outdated" : undefined}><EstimateDetails plan={preview.estimate} /></div>}
      </>
      : saved.plan ? <>
        <section className="hero">
          <PaymentLabel />
          <p className="hero-amount"><PaymentAmount plan={saved.plan} /></p>
        </section>
        {saved.stale && <p className="notice" role="status">Your card details or the month have changed since this plan was saved. Select Change month to update it.</p>}
        <EstimateDetails plan={saved.plan} />
      </>
      : <div className="empty-inline">
        <p className="muted">Connect a card to create a payoff plan.</p>
        <Link className="primary" href="/">Go to cards</Link>
      </div>}
    {connections.some((connection) => connection.error) && <p className="notice">Some card details couldn’t refresh, so this plan may use earlier balances, APRs, and minimums.</p>}
  </section>;
}
