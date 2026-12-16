"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { availableFrames, cardKey } from "@/lib/balance-history";
import { missingAccess, needsStatement } from "@/lib/card-facts";
import { fetchJson, PAGE_LOAD_TIMEOUT_MS } from "@/lib/fetch-json";
import { dueDate, money } from "@/lib/format";
import { graceAtStart } from "@/lib/payoff-plan";
import type { Card, Connection, StatementSummary } from "@/lib/types";
import { BalanceChange } from "./balance-change";
import { useConnections } from "./connections-provider";
import { InfoTip } from "./info-tip";

const cardHref = (id: string) => `/cards/${encodeURIComponent(id)}`;

// Whether the card's latest statement leaves it in a grace period, as plans see it.
function graceLabel(card: Card): string | null {
  const statement = card.statement;
  if (!statement?.closedOn) return null;
  if (statement.paidSince === null || statement.interestCharged === null) return "Unknown without transaction access, so plans charge interest";
  const state = graceAtStart(statement, new Date());
  if (state.grace && state.awaitingDue) return `Yes, if the statement is paid in full by ${dueDate(statement.dueOn)}`;
  if (state.grace) return "Yes";
  return statement.interestCharged ? "No: the last statement charged interest" : "No: the last statement wasn’t paid in full";
}

// What the * after a derived APR explains: where it came from, and whether the newest cycle disagrees.
function derivedNote(card: Card, institution: string): string[] {
  const derived = card.derivedApr;
  if (!derived) return [];
  const cycles = [...derived.cycleEnds].sort().map(dueDate).join(" and ");
  return [
    `${institution} doesn’t report this APR, so we worked it out from the interest it charged. The cycles closing ${cycles} gave the same rate.`,
    ...(derived.newerCycleDisagrees ? ["Your latest statement suggests a different rate; we’ll update it once the next statement confirms it."] : []),
  ];
}

// The reported APR a derived APR is checked against: the purchase APR, or the card's only APR.
const comparedApr = (card: Card) => card.aprs.find((apr) => apr.type === "purchase_apr") ?? (card.aprs.length === 1 ? card.aprs[0] : undefined);

const accessNames: Record<string, string> = { liabilities: "card details", transactions: "transactions", statements: "statements" };
// The access Snowball uses, in plain words, so a person can check what each bank shares.
function accessSummary(connection: Connection): string {
  const allowed = ["liabilities", "transactions", "statements"].filter((product) => connection.access.includes(product)).map((product) => accessNames[product]);
  const missing = missingAccess(connection).map((product) => accessNames[product]);
  return [allowed.length ? `Access: ${allowed.join(", ")}` : "Access not checked yet; select Refresh", missing.length ? `not yet allowed: ${missing.join(", ")}` : ""].filter(Boolean).join(" · ");
}

export function CardList() {
  const { data, changes, loading, disabled, connect, updateAllBanks, refresh, disconnect } = useConnections();
  const needsUpdate = data.connections.some((connection) => missingAccess(connection).length > 0);
  return <>
    <header className="page-head">
      <h1>Cards</h1>
      <div className="actions">
        {needsUpdate && <button className="secondary" disabled={disabled} onClick={() => void updateAllBanks()}>Update all banks</button>}
        {data.connections.length > 0 && <button className="secondary" disabled={disabled} onClick={() => void refresh()}>Refresh</button>}
        <button className="primary" disabled={disabled} onClick={() => void connect()}>Connect card</button>
      </div>
    </header>
    {loading ? <p className="muted" role="status">Loading…</p> : !data.connections.length
      ? <p className="muted">No cards connected yet.</p>
      : data.connections.map((connection) => <section key={connection.id} className="group" aria-labelledby={`institution-${connection.id}`}>
        <div className="group-head">
          <h2 id={`institution-${connection.id}`}>{connection.institution}</h2>
          {/* Card pages hold the disconnect action; an institution without cards needs it here. */}
          {!connection.cards.length && <button className="text-button" disabled={disabled} onClick={() => void disconnect(connection.id)}>Disconnect</button>}
        </div>
        <p className="muted access-line">{accessSummary(connection)}</p>
        {connection.error && <p className="notice error" role="alert">{connection.error}{connection.fetchedAt ? " Showing previously fetched details." : ""}</p>}
        {/* The card's link covers the whole row; the balance change is a separate button on top of it. */}
        {connection.cards.length > 0 && <ul className="rows">{connection.cards.map((card) => <li key={card.id}>
          <div className="row linked-row">
            <span className="row-main"><Link className="row-title row-link" href={cardHref(card.id)}>{card.name}</Link>{card.mask && <span className="muted">•••• {card.mask}</span>}</span>
            <span className="row-side">
              <span className="amount">{money(card.balance, card.currency)}</span>
              <BalanceChange comparisons={changes?.cards[cardKey(connection.id, card.id)]} currency={card.currency} available={availableFrames(changes)} />
            </span>
            <span className="chev" aria-hidden="true">›</span>
          </div>
        </li>)}</ul>}
        {!connection.cards.length && !connection.error && <p className="muted">No credit cards were returned for this connection.</p>}
      </section>)}
  </>;
}

export function CardDetail() {
  const { data, changes, loading, disabled, disconnect } = useConnections();
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const [leaving, setLeaving] = useState(false);
  // Accept the route segment whether or not Next.js has already decoded it.
  const matches = (cardId: string) => cardId === id || encodeURIComponent(cardId) === id;
  const connection = data.connections.find((item) => item.cards.some((card) => matches(card.id)));
  const card = connection?.cards.find((item) => matches(item.id));

  async function confirmDisconnect() {
    if (!connection) return;
    setLeaving(true);
    const ok = await disconnect(connection.id);
    dialog.current?.close();
    if (ok) router.push("/cards"); else setLeaving(false);
  }

  if (loading || leaving) return <p className="muted" role="status">{leaving ? "Disconnecting…" : "Loading…"}</p>;
  if (!connection || !card) return <>
    <Link className="back" href="/cards">← Cards</Link>
    <h1 className="page-title">Card not found</h1>
    <p className="muted">It may have been disconnected, or the server restarted.</p>
  </>;

  return <>
    <Link className="back" href="/cards">← Cards</Link>
    <h1 className="page-title">{card.name}</h1>
    <p className="muted subtitle">{connection.institution}{card.mask ? ` · •••• ${card.mask}` : ""}</p>
    <section className="hero">
      <p className="label">Current balance</p>
      <p className="hero-amount">{money(card.balance, card.currency)}</p>
      <BalanceChange comparisons={changes?.cards[cardKey(connection.id, card.id)]} currency={card.currency} available={availableFrames(changes)} />
    </section>
    {connection.error && <p className="notice error" role="alert">{connection.error}{connection.fetchedAt ? " Showing previously fetched details." : ""}</p>}
    <dl className="details">
      <div><dt>Minimum payment</dt><dd>{money(card.minimumPayment, card.currency)}</dd></div>
      <div><dt>Payment due</dt><dd>{dueDate(card.dueDate)}</dd></div>
      <div><dt>Credit limit</dt><dd>{money(card.creditLimit, card.currency)}</dd></div>
      <div><dt>APR</dt><dd>{card.aprs.length ? <span className="apr-list">{card.aprs.map((apr, index) =>
        <span key={`${apr.type}-${index}`}>{apr.percentage.toLocaleString("en-US")}%
          {apr === comparedApr(card) && card.derivedApr?.matchesPlaid === false && <InfoTip mark="*" label="Why this APR may be off">
            The interest {connection.institution} charged recently works out to {card.derivedApr.percentage.toLocaleString("en-US")}% APR, which doesn’t match the APR it reports. Plans use the reported APR.
          </InfoTip>}
          <small>{apr.type.replaceAll("_", " ")}{typeof apr.balance === "number" ? ` · on ${money(apr.balance, card.currency)}` : ""}</small></span>)}</span>
        : card.derivedApr ? <span>{card.derivedApr.percentage.toLocaleString("en-US")}%<InfoTip mark="*" label="How this APR was worked out">
          {derivedNote(card, connection.institution).map((line) => <span key={line} className="info-line">{line}</span>)}
        </InfoTip></span>
        : "Not provided"}</dd></div>
      {card.statement?.closedOn && <div><dt>Last statement</dt><dd>{dueDate(card.statement.closedOn)} · {money(card.statement.balance, card.currency)}</dd></div>}
      {typeof card.statement?.paidSince === "number" && <div><dt>Paid since statement</dt><dd>{money(card.statement.paidSince, card.currency)}</dd></div>}
      {graceLabel(card) && <div><dt>Grace period</dt><dd>{graceLabel(card)}</dd></div>}
      <div><dt>Last fetched</dt><dd>{connection.fetchedAt ? new Date(connection.fetchedAt).toLocaleString() : "Not yet"}</dd></div>
    </dl>
    <Statements connection={connection} card={card} />
    <button className="danger-text" disabled={disabled} onClick={() => dialog.current?.showModal()}>Disconnect {connection.institution}</button>
    <dialog ref={dialog} aria-labelledby="disconnect-title">
      <h2 id="disconnect-title">Disconnect {connection.institution}?</h2>
      <p className="muted">This removes {connection.cards.length === 1 ? "this card" : `all ${connection.cards.length} cards from this institution`} from Snowball. You can connect again later.</p>
      <div className="actions">
        <button className="text-button" disabled={disabled} onClick={() => dialog.current?.close()}>Cancel</button>
        <button className="danger" disabled={disabled} onClick={() => void confirmDisconnect()}>Disconnect</button>
      </div>
    </dialog>
  </>;
}

const monthName = (statement: StatementSummary) =>
  new Date(Date.UTC(statement.year, statement.month - 1, 1)).toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });

// A card's statements from Plaid, once the person allows statement access for its bank. Offered
// when Plaid's card details leave a fact unknown (no APR, or a 0% promo with no end month).
function Statements({ connection, card }: { connection: Connection; card: Card }) {
  const { disabled, updateAllBanks } = useConnections();
  const allowed = connection.access.includes("statements");
  const offered = connection.offered.includes("statements");
  const [statements, setStatements] = useState<StatementSummary[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!allowed) return;
    let active = true;
    setStatements(null); setError("");
    fetchJson<{ statements: StatementSummary[] }>(`/api/statements?connection=${encodeURIComponent(connection.id)}&card=${encodeURIComponent(card.id)}`,
      { timeoutMs: PAGE_LOAD_TIMEOUT_MS, fallback: "Couldn’t load statements." })
      .then((body) => { if (active) setStatements(body.statements); })
      .catch((reason) => { if (active) setError(reason instanceof Error ? reason.message : "Couldn’t load statements."); });
    return () => { active = false; };
  }, [allowed, connection.id, card.id]);

  if (!allowed) {
    // Nothing to say when the APR shown was worked out from interest charges, or when the bank has
    // no statements to allow. A 0% promo still needs its statement for the end month.
    if (!needsStatement(card) || (!card.aprs.length && card.derivedApr) || !offered) return null;
    const gap = card.aprs.length
      ? `${connection.institution} reports a 0% rate but not when it ends; the card’s statement shows the end month and the rate after it.`
      : `${connection.institution} doesn’t report this card’s APR; the card’s statement shows it.`;
    return <section className="statements">
      <h2>Statement</h2>
      <p className="muted">{gap} Statement access hasn’t been allowed for this bank yet.</p>
      <button className="secondary" disabled={disabled} onClick={() => void updateAllBanks()}>Update all banks</button>
    </section>;
  }
  return <section className="statements">
    <h2>Statements</h2>
    {error ? <p className="notice error" role="alert">{error}</p>
      : statements === null ? <p className="muted" role="status">Loading statements…</p>
      : !statements.length ? <p className="muted">{connection.institution} didn’t provide statements for this card.</p>
      : <ul className="rows">{statements.map((statement) => <li key={statement.id}>
        <a className="row" href={`/api/statements/${encodeURIComponent(connection.id)}/${encodeURIComponent(statement.id)}`} target="_blank" rel="noopener noreferrer">
          <span className="row-main"><span className="row-title">{monthName(statement)}</span>{statement.datePosted && <span className="muted">Posted {dueDate(statement.datePosted)}</span>}</span>
          <span className="chev" aria-hidden="true">PDF ›</span>
        </a>
      </li>)}</ul>}
  </section>;
}
