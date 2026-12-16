"use client";

import { useId, useSyncExternalStore, type CSSProperties } from "react";
import { describeChange, type Comparison, type TotalComparison } from "@/lib/balance-history";
import { money } from "@/lib/format";

// The unit every balance change uses, remembered in this browser. The key once also held a
// time frame, which is now ignored.
type Unit = "percent" | "amount";
type Prefs = { unit: Unit };
const PREFS_KEY = "snowball.balanceChange";
const DEFAULT_PREFS: Prefs = { unit: "percent" };
const listeners = new Set<() => void>();
let cached: { raw: string | null; prefs: Prefs } | null = null;

function readPrefs(): Prefs {
  let raw: string | null = null;
  try { raw = window.localStorage.getItem(PREFS_KEY); } catch { /* storage blocked: use defaults */ }
  if (cached?.raw === raw) return cached.prefs;
  let prefs = DEFAULT_PREFS;
  try {
    const saved = JSON.parse(raw ?? "null");
    if (saved && (saved.unit === "percent" || saved.unit === "amount")) prefs = { unit: saved.unit };
  } catch { /* unreadable: use defaults */ }
  cached = { raw, prefs };
  return prefs;
}
function savePrefs(prefs: Prefs) {
  try { window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch { /* applies for this visit only */ }
  cached = { raw: JSON.stringify(prefs), prefs };
  listeners.forEach((listener) => listener());
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => { if (event.key === PREFS_KEY) listener(); };
  window.addEventListener("storage", onStorage);
  return () => { listeners.delete(listener); window.removeEventListener("storage", onStorage); };
}
export function useBalanceChangePrefs(): Prefs {
  return useSyncExternalStore(subscribe, readPrefs, () => DEFAULT_PREFS);
}

// A balance change ("▼ 12.3% from last month") that opens a picker for the unit. comparison:
// this card's (or the total's) comparison with a month back; null without enough history, and
// undefined while loading. The total also says how many cards it covers when some have no history.
export function BalanceChange({ comparison, currency }: {
  comparison: Comparison | TotalComparison | null | undefined;
  currency: string | null;
}) {
  const prefs = useBalanceChangePrefs();
  const id = useId();
  const anchor = `--change-${id.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  if (comparison === undefined) return null;
  let text = "Not enough history";
  let tone = "none";
  let detail = "";
  let note = "";
  if (comparison && "included" in comparison && comparison.included < comparison.count) note = `${comparison.included} of ${comparison.count} cards`;
  if (comparison) {
    const change = describeChange(comparison);
    tone = change.direction;
    const arrow = { up: "▲", down: "▼", none: "" }[change.direction];
    const amount = money(Math.abs(change.deltaCents) / 100, currency);
    const showPercent = prefs.unit === "percent" && change.percent !== null;
    const value = change.direction === "none" ? "No change" : `${arrow} ${showPercent ? `${Math.abs(change.percent!).toFixed(1)}%` : amount}`;
    text = `${value} from last month`;
    if (prefs.unit === "percent" && change.percent === null && change.direction !== "none") detail = "No percentage from a $0 balance";
  }
  return <span className="balance-change">
    <button type="button" className={`change-button change-${tone}`} popoverTarget={id} style={{ anchorName: anchor } as CSSProperties}
      aria-label={`${text}${detail ? `. ${detail}` : ""}${note ? `. ${note}` : ""}. Change unit`}>
      {text}
    </button>
    {(detail || note) && <span className="muted change-note">{[detail, note].filter(Boolean).join(" · ")}</span>}
    <span id={id} popover="auto" className="info-pop change-pop" style={{ positionAnchor: anchor } as CSSProperties}>
      <span className="change-group" role="group" aria-label="Show as">
        <button type="button" className="chip" aria-pressed={prefs.unit === "percent"} onClick={() => savePrefs({ unit: "percent" })}>%</button>
        <button type="button" className="chip" aria-pressed={prefs.unit === "amount"} onClick={() => savePrefs({ unit: "amount" })}>$</button>
      </span>
    </span>
  </span>;
}
