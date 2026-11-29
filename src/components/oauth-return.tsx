"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { savedLinkToken } from "@/components/connections-provider";

// Without a saved link token (a new tab, or the connection already finished), Link can't resume here.
export function OAuthReturn() {
  const [missing, setMissing] = useState(false);
  useEffect(() => { setMissing(!savedLinkToken()); }, []);
  return missing
    ? <p className="notice error" role="alert">This connection expired or was opened in another tab. <Link href="/">Connect again</Link> from the overview.</p>
    : <p className="muted">Finishing the connection with your bank…</p>;
}
