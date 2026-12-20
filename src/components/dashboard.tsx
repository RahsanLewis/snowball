"use client";

import Link from "next/link";
import { dueDate, money } from "@/lib/format";
import { dateKey, nextPaymentDue, totalOwed } from "@/lib/summary";
import { BalanceChange } from "./balance-change";
import { CardGroups } from "./cards";
import { BalanceHistoryChart, DebtSplit } from "./charts";
import { useConnections } from "./connections-provider";
import { InfoTip } from "./info-tip";
import { PlanSummary } from "./payoff-plan";

// Home: the total, what's next, and every card. Details live on each card's page, /plan, and /about.
export function Dashboard() {
  const { data, changes, loading, disabled, connect, refresh } = useConnections();
  if (loading) return <p className="muted" role="status">Loading…</p>;
  if (!data.connections.length) return <section className="empty">
    <h1>All your card debt in one place.</h1>
    <p className="muted">Connect a credit card to see what you owe and plan your payoff.</p>
    <button className="primary large" disabled={disabled} onClick={() => void connect()}>Connect credit card</button>
  </section>;

  const { totalUsd, included, count } = totalOwed(data.connections);
  const history = changes?.series.total;
  const next = nextPaymentDue(data.connections, dateKey(new Date()));
  return <>
    <div className="overview">
    <section className="hero hero-panel">
      <h1 className="label">Total owed <InfoTip label="About this total">
        Combined USD balance from your last refresh{included < count ? `; ${count - included} of ${count} cards without a USD balance aren’t included` : ""}. <Link href="/about#data">About your data</Link>
      </InfoTip></h1>
      <p className="hero-amount">{included ? money(totalUsd, "USD") : "—"}</p>
      {included > 0 && <BalanceChange comparison={changes?.total} currency="USD" />}
      {included > 0 && history && <>
        <BalanceHistoryChart points={history.points} currency="USD" compact />
        {history.included < history.count && history.points.length > 1 && <p className="muted chart-note">The chart covers the {history.included} of {history.count} cards that have history.</p>}
      </>}
    </section>
    <div className="tiles">
      {next ? <Link className="tile" href={`/cards/${encodeURIComponent(next.card.id)}`}>
        <span className="tile-label">Next payment</span>
        <span className="tile-value">{dueDate(next.card.dueDate)}</span>
        <span className="muted">{money(next.card.minimumPayment, next.card.currency)} minimum · {next.card.name}</span>
      </Link> : <div className="tile">
        <span className="tile-label">Next payment</span>
        <span className="tile-value muted">None due</span>
      </div>}
      <PlanSummary connections={data.connections} />
    </div>
    </div>
    <DebtSplit connections={data.connections} />
    <section aria-labelledby="cards-title">
      <header className="section-head">
        <h2 id="cards-title">Cards</h2>
        <div className="actions">
          <button className="secondary" disabled={disabled} onClick={() => void refresh()}>Refresh</button>
          <button className="primary" disabled={disabled} onClick={() => void connect()}>Connect card</button>
        </div>
      </header>
      <CardGroups />
    </section>
  </>;
}
