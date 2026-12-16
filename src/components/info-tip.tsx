"use client";

import { useId, type CSSProperties, type ReactNode } from "react";

// Small (i) button that opens one or two lines of context in a native popover. With mark "*",
// it's a footnote asterisk right after a value instead of a circled i.
// Light dismiss and Esc come from the browser; CSS anchors it to the button where supported.
export function InfoTip({ label, mark = "i", children }: { label: string; mark?: "i" | "*"; children: ReactNode }) {
  const id = useId();
  const anchor = `--tip-${id.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  return <>
    <button type="button" className={mark === "*" ? "info-tip asterisk" : "info-tip"} popoverTarget={id} aria-label={label} style={{ anchorName: anchor } as CSSProperties}>{mark}</button>
    <span id={id} popover="auto" className="info-pop" style={{ positionAnchor: anchor } as CSSProperties}>{children}</span>
  </>;
}
