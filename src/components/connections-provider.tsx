"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import { usePlaidLink } from "react-plaid-link";
import type { PlaidLinkOnSuccessMetadata } from "react-plaid-link";
import type { DashboardData } from "@/lib/types";

async function api<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const response = await fetch(path, {
    method, cache: "no-store",
    ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? "Something went wrong. Please try again.");
  return data as T;
}

// OAuth banks send the browser away and back to /oauth, where Link must reopen with the same token.
// The token lives in this tab's sessionStorage only for that round trip; it can't read data by itself.
const LINK_TOKEN_KEY = "snowball.linkToken";
export const OAUTH_PATH = "/oauth";
function storage(): Storage | null {
  try { return window.sessionStorage; } catch { return null; }
}
export function savedLinkToken(): string | null {
  try { return storage()?.getItem(LINK_TOKEN_KEY) ?? null; } catch { return null; }
}
function saveLinkToken(token: string | null) {
  try {
    if (token) storage()?.setItem(LINK_TOKEN_KEY, token);
    else storage()?.removeItem(LINK_TOKEN_KEY);
  } catch { /* without storage, OAuth banks can't resume; other banks still work */ }
}

type LinkSession = { token: string; receivedRedirectUri?: string };

function LinkFlow({ token, receivedRedirectUri, onSuccess, onExit }: {
  token: string;
  receivedRedirectUri?: string;
  onSuccess: (token: string | null, metadata: PlaidLinkOnSuccessMetadata) => void;
  onExit: (message: string) => void;
}) {
  const { open, ready, error } = usePlaidLink({
    token, receivedRedirectUri, onSuccess,
    onExit: (error) => onExit(error ? "The connection wasn’t completed. Please try again." : "Connection canceled."),
  });
  useEffect(() => { if (ready) open(); }, [ready, open]);
  useEffect(() => { if (error) onExit("Plaid couldn’t open. Check your connection and try again."); }, [error, onExit]);
  useEffect(() => {
    if (ready) return;
    const timeout = setTimeout(() => onExit("Plaid is taking too long to open. Please try again."), 20000);
    return () => clearTimeout(timeout);
  }, [ready, onExit]);
  return null;
}

// A success message belongs to one page, so it disappears when the user navigates away.
type Message = { text: string; path: string };
type Connections = {
  data: DashboardData;
  loading: boolean;
  busy: string | null;
  message: Message | null;
  error: string;
  disabled: boolean;
  connect: () => Promise<void>;
  refresh: () => Promise<boolean>;
  disconnect: (id: string) => Promise<boolean>;
};

const ConnectionsContext = createContext<Connections | null>(null);

export function useConnections(): Connections {
  const value = useContext(ConnectionsContext);
  if (!value) throw new Error("useConnections must be used inside ConnectionsProvider.");
  return value;
}

// Loads connections only for a signed-in user, and clears them on sign-out.
export function ConnectionsProvider({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  const [data, setData] = useState<DashboardData>({ connections: [] });
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<Message | null>(null);
  const [error, setError] = useState("");
  const [link, setLink] = useState<LinkSession | null>(null);
  const pathname = usePathname();
  const router = useRouter();
  const path = useRef(pathname);
  useEffect(() => { path.current = pathname; }, [pathname]);

  // Ending Link forgets the saved token; after an OAuth return, the person goes back to the overview.
  const endLink = useCallback(() => {
    saveLinkToken(null); setLink(null);
    if (path.current === OAUTH_PATH) { path.current = "/"; router.replace("/"); }
  }, [router]);

  // Returning from an OAuth bank: resume Link with the saved token and the full return URL.
  useEffect(() => {
    if (!enabled || pathname !== OAUTH_PATH) return;
    const token = savedLinkToken();
    if (token) { setBusy("Finishing connection"); setLink({ token, receivedRedirectUri: window.location.href }); }
  }, [enabled, pathname]);

  useEffect(() => {
    setData({ connections: [] }); setError(""); setMessage(null);
    if (!enabled) { setLoading(false); return; }
    let active = true;
    setLoading(true);
    api<DashboardData>("/api/connections").then((data) => { if (active) setData(data); })
      .catch(() => { if (active) setError("Couldn’t load your connections. Reload this page to try again."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [enabled]);

  const finishLink = useCallback((text: string) => {
    endLink(); setBusy(null); setMessage({ text, path: path.current });
  }, [endLink]);

  const connected = useCallback(async (publicToken: string | null, metadata: PlaidLinkOnSuccessMetadata) => {
    endLink();
    if (!publicToken) { setBusy(null); setError("Plaid did not return a connection token. Please connect again."); return; }
    setBusy("Saving connection");
    try {
      setData(await api<DashboardData>("/api/plaid/exchange", "POST", { publicToken, institution: metadata.institution?.name }));
      setMessage({ text: "Institution connected.", path: path.current });
    } catch (error) { setError(error instanceof Error ? error.message : "Couldn’t save this connection. Please connect again."); }
    finally { setBusy(null); }
  }, [endLink]);

  async function connect() {
    setBusy("Opening Plaid"); setError(""); setMessage(null);
    try {
      const { linkToken } = await api<{ linkToken: string }>("/api/plaid/link-token", "POST");
      saveLinkToken(linkToken); setLink({ token: linkToken });
    }
    catch (error) { setError(error instanceof Error ? error.message : "Couldn’t open Plaid."); setBusy(null); }
  }

  async function update(method: "POST" | "DELETE", id?: string): Promise<boolean> {
    setBusy(method === "DELETE" ? "Disconnecting institution" : "Refreshing details"); setError(""); setMessage(null);
    try {
      const result = await api<DashboardData>("/api/connections", method, id ? { id } : undefined);
      setData({ connections: result.connections });
      setMessage(method === "DELETE"
        ? { text: result.notice ?? "Institution disconnected.", path: "/cards" }
        : { text: result.connections.some((item) => item.error) ? "Some details couldn’t refresh." : "Card details refreshed.", path: path.current });
      return true;
    } catch (error) { setError(error instanceof Error ? error.message : "Couldn’t update your connections."); return false; }
    finally { setBusy(null); }
  }

  const value: Connections = {
    data, loading, busy, message, error, disabled: loading || busy !== null,
    connect, refresh: () => update("POST"), disconnect: (id) => update("DELETE", id),
  };
  return <ConnectionsContext.Provider value={value}>
    {children}
    {link && <LinkFlow key={link.receivedRedirectUri ?? link.token} token={link.token} receivedRedirectUri={link.receivedRedirectUri} onSuccess={connected} onExit={finishLink} />}
  </ConnectionsContext.Provider>;
}

// One status line for the whole app: progress and page-specific messages, plus persistent errors.
export function StatusLine() {
  const { busy, message, error } = useConnections();
  const pathname = usePathname();
  const text = busy ? `${busy}…` : message?.path === pathname ? message.text : "";
  return <>
    <p className="status" role="status">{text}</p>
    {error && <p className="notice error" role="alert">{error}</p>}
  </>;
}
