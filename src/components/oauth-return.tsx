"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { savedLinkSession } from "@/components/connections-provider";

// Without a saved Link session (a new tab, or the connection already finished), Link can't resume here.
export function OAuthReturn() {
  const [missing, setMissing] = useState(false);
  useEffect(() => { setMissing(!savedLinkSession()); }, []);
  return missing
    ? <p className="notice error" role="alert">This connection expired or was opened in another tab. <Link href="/">Connect again</Link> from the Cards page.</p>
    : <p className="muted">Finishing with your bank…</p>;
}
