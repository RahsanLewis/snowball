"use client";

import { useId, useSyncExternalStore, type CSSProperties } from "react";
import { describeChange, TIME_FRAMES, type Comparison, type TimeFrame, type TotalComparison } from "@/lib/balance-history";
import { dueDate, money } from "@/lib/format";

// The time frame and unit every balance change uses, remembered in this browser.
type Unit = "percent" | "amount";
type Prefs = { frame: TimeFrame; unit: Unit };
const PREFS_KEY = "snowball.balanceChange";
const DEFAULT_PREFS: Prefs = { frame: "1M", unit: "percent" };
const listeners = new Set<() => void>();
let cached: { raw: string | null; prefs: Prefs } | null = null;

function readPrefs(): Prefs {
  let raw: string | null = null;
  try { raw = window.localStorage.getItem(PREFS_KEY); } catch { /* storage blocked: use defaults */ }
  if (cached?.raw === raw) return cached.prefs;
  let prefs = DEFAULT_PREFS;
  try {
    const saved = JSON.parse(raw ?? "null");
    if (saved && TIME_FRAMES.includes(saved.frame) && (saved.unit === "percent" || saved.unit === "amount")) prefs = { frame: saved.frame, unit: saved.unit };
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

const FRAME_NAMES: Record<TimeFrame, string> = { "1W": "1W", "1M": "1M", "3M": "3M", "6M": "6M", "1Y": "1Y", ALL: "All" };
const since = (frame: TimeFrame, day: string) => ({
  "1W": "from last week", "1M": "from last month", "3M": "from 3 months ago", "6M": "from 6 months ago", "1Y": "from last year", ALL: `since ${dueDate(day)}`,
}[frame]);

// A balance change ("▼ 12.3% from last month") that opens a picker for the time frame and unit.
// comparisons: this card's (or the total's) comparison for each time frame. available: time
// frames for which any card has history, so empty ones can't be picked. The total also says
// how many cards it covers when some have no history for the time frame.
export function BalanceChange({ comparisons, currency, available }: {
  comparisons: Record<TimeFrame, Comparison | TotalComparison | null> | undefined;
  currency: string | null;
  available: TimeFrame[];
}) {
  const prefs = useBalanceChangePrefs();
  const id = useId();
  const anchor = `--change-${id.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  if (!comparisons) return null;
  const comparison = comparisons[prefs.frame];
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
    text = `${value} ${since(prefs.frame, comparison.day)}`;
    if (prefs.unit === "percent" && change.percent === null && change.direction !== "none") detail = "No percentage from a $0 balance";
  }
  return <span className="balance-change">
    <button type="button" className={`change-button change-${tone}`} popoverTarget={id} style={{ anchorName: anchor } as CSSProperties}
      aria-label={`${text}${detail ? `. ${detail}` : ""}${note ? `. ${note}` : ""}. Change time frame or unit`}>
      {text}
    </button>
    {(detail || note) && <span className="muted change-note">{[detail, note].filter(Boolean).join(" · ")}</span>}
    <span id={id} popover="auto" className="info-pop change-pop" style={{ positionAnchor: anchor } as CSSProperties}>
      <span className="change-group" role="group" aria-label="Time frame">
        {TIME_FRAMES.map((frame) => <button key={frame} type="button" className="chip" aria-pressed={prefs.frame === frame}
          disabled={!available.includes(frame)} onClick={() => savePrefs({ ...prefs, frame })}>{FRAME_NAMES[frame]}</button>)}
      </span>
      <span className="change-group" role="group" aria-label="Show as">
        <button type="button" className="chip" aria-pressed={prefs.unit === "percent"} onClick={() => savePrefs({ ...prefs, unit: "percent" })}>%</button>
        <button type="button" className="chip" aria-pressed={prefs.unit === "amount"} onClick={() => savePrefs({ ...prefs, unit: "amount" })}>$</button>
      </span>
    </span>
  </span>;
}
