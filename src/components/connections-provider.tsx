"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import { usePlaidLink } from "react-plaid-link";
import type { PlaidLinkOnSuccessMetadata } from "react-plaid-link";
import type { BalanceHistoryView } from "@/lib/balance-history";
import { anyDueForRefresh } from "@/lib/refresh";
import { fetchJson, PAGE_LOAD_TIMEOUT_MS } from "@/lib/fetch-json";
import type { Connection, DashboardData } from "@/lib/types";

// Writes call Plaid and may take a while, so they have no timeout; reads pass load.
async function api<T>(path: string, method = "GET", body?: unknown, load = false): Promise<T> {
  return fetchJson<T>(path, { method, body, ...(load ? { timeoutMs: PAGE_LOAD_TIMEOUT_MS } : {}) });
}

// One Link flow for connecting a new bank. returnPath is where the person started.
type LinkSession = { token: string; returnPath: string; receivedRedirectUri?: string };

// OAuth banks send the browser away and back to /oauth, where Link must reopen with the same token.
// The session lives in this tab's sessionStorage only for that round trip; the token can't read data by itself.
const LINK_SESSION_KEY = "snowball.linkSession";
export const OAUTH_PATH = "/oauth";
function storage(): Storage | null {
  try { return window.sessionStorage; } catch { return null; }
}
export function savedLinkSession(): LinkSession | null {
  try {
    const saved = JSON.parse(storage()?.getItem(LINK_SESSION_KEY) ?? "null");
    return saved && typeof saved.token === "string" && typeof saved.returnPath === "string" ? saved : null;
  } catch { return null; }
}
function saveLinkSession(session: LinkSession | null) {
  try {
    if (session) storage()?.setItem(LINK_SESSION_KEY, JSON.stringify(session));
    else storage()?.removeItem(LINK_SESSION_KEY);
  } catch { /* without storage, OAuth banks can't resume; other banks still work */ }
}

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

const AUTO_REFRESH_BUSY = "Updating card details";

// A success message belongs to one page, so it disappears when the user navigates away.
type Message = { text: string; path: string };
type Connections = {
  data: DashboardData;
  // Balance changes and chart series for the current connections; null until loaded or when they can't be.
  changes: BalanceHistoryView | null;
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
  const [changes, setChanges] = useState<BalanceHistoryView | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<Message | null>(null);
  const [error, setError] = useState("");
  const [link, setLink] = useState<LinkSession | null>(null);
  const pathname = usePathname();
  const router = useRouter();
  const path = useRef(pathname);
  useEffect(() => { path.current = pathname; }, [pathname]);
  // Latest values for the automatic refresh, which also runs from a visibility listener.
  const connectionsRef = useRef<Connection[]>([]);
  const busyRef = useRef<string | null>(null);
  const loadingRef = useRef(true);
  // Bumped on sign-in and sign-out, so a refresh that finishes afterwards doesn't show the wrong person's data.
  const generation = useRef(0);
  useEffect(() => { connectionsRef.current = data.connections; }, [data]);
  useEffect(() => { busyRef.current = busy; }, [busy]);
  useEffect(() => { loadingRef.current = loading; }, [loading]);

  const linkRef = useRef<LinkSession | null>(null);
  const startLink = useCallback((session: LinkSession) => { linkRef.current = session; saveLinkSession(session); setLink(session); }, []);

  // Ending Link forgets the saved session; after an OAuth return, the person goes back where they started.
  const endLink = useCallback(() => {
    const returnPath = linkRef.current?.returnPath ?? "/";
    linkRef.current = null; saveLinkSession(null); setLink(null);
    if (path.current === OAUTH_PATH) { path.current = returnPath; router.replace(returnPath); }
  }, [router]);

  // Returning from an OAuth bank: resume Link with the saved session and the full return URL.
  useEffect(() => {
    if (!enabled || pathname !== OAUTH_PATH) return;
    const session = savedLinkSession();
    if (session) { setBusy("Finishing with your bank"); startLink({ ...session, receivedRedirectUri: window.location.href }); }
  }, [enabled, pathname, startLink]);

  // Automatic refresh: when a connection is due for refresh, refresh them all in the background
  // while the saved cards stay on screen. Skipped while another action or a Link flow is running;
  // the server checks again, and a busy account is simply tried at the next opportunity.
  const refreshIfDue = useCallback(async (connections: Connection[]) => {
    if (!anyDueForRefresh(connections) || busyRef.current || linkRef.current || path.current === OAUTH_PATH) return;
    const started = generation.current;
    busyRef.current = AUTO_REFRESH_BUSY; setBusy(AUTO_REFRESH_BUSY);
    try {
      const result = await api<DashboardData & { refreshed: boolean }>("/api/connections", "POST", { automatic: true });
      if (started !== generation.current) return;
      setData({ connections: result.connections });
      if (result.refreshed && result.connections.some((item) => item.error)) setMessage({ text: "Some details couldn’t refresh.", path: path.current });
    } catch (error) {
      if (started !== generation.current || (error as { status?: number }).status === 409) return;
      setError("Couldn’t update your card details automatically. Select Refresh on the Cards page to try again.");
    } finally {
      // Clear only this refresh's status, even after a sign-out, so the buttons don't stay disabled.
      if (busyRef.current === AUTO_REFRESH_BUSY) { busyRef.current = null; setBusy(null); }
    }
  }, []);

  useEffect(() => {
    generation.current++;
    setData({ connections: [] }); setError(""); setMessage(null);
    if (!enabled) { setLoading(false); return; }
    let active = true;
    setLoading(true);
    api<DashboardData>("/api/connections", "GET", undefined, true).then((data) => {
      if (!active) return;
      setData(data);
      setLoading(false); loadingRef.current = false;
      void refreshIfDue(data.connections);
    })
      .catch(() => { if (active) setError("Couldn’t load your connections. Reload this page to try again."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [enabled, refreshIfDue]);

  // Balance changes follow the connections: reloaded after every load, refresh, link, or disconnect.
  // Failing to load them only hides them.
  useEffect(() => {
    setChanges(null);
    if (!enabled || loading || !data.connections.length) return;
    let active = true;
    api<BalanceHistoryView>("/api/balance-history", "GET", undefined, true).then((result) => { if (active) setChanges(result); }).catch(() => {});
    return () => { active = false; };
  }, [enabled, loading, data]);

  // Coming back to a tab left open (for example overnight) checks again.
  useEffect(() => {
    if (!enabled) return;
    const onVisible = () => {
      if (document.visibilityState === "visible" && !loadingRef.current) void refreshIfDue(connectionsRef.current);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [enabled, refreshIfDue]);

  const finishLink = useCallback((text: string) => {
    endLink();
    setBusy(null); setMessage({ text, path: path.current });
  }, [endLink]);

  const linked = useCallback(async (publicToken: string | null, metadata: PlaidLinkOnSuccessMetadata) => {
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
      const { linkToken } = await api<{ linkToken: string }>("/api/plaid/link-token", "POST", {});
      startLink({ token: linkToken, returnPath: path.current });
    }
    catch (error) { setError(error instanceof Error ? error.message : "Couldn’t open Plaid."); setBusy(null); }
  }

  async function update(method: "POST" | "DELETE", id?: string): Promise<boolean> {
    setBusy(method === "DELETE" ? "Disconnecting institution" : "Refreshing details"); setError(""); setMessage(null);
    try {
      const result = await api<DashboardData>("/api/connections", method, id ? { id } : undefined);
      setData({ connections: result.connections });
      setMessage(method === "DELETE"
        ? { text: result.notice ?? "Institution disconnected.", path: "/" }
        : { text: result.connections.some((item) => item.error) ? "Some details couldn’t refresh." : "Card details refreshed.", path: path.current });
      return true;
    } catch (error) { setError(error instanceof Error ? error.message : "Couldn’t update your connections."); return false; }
    finally { setBusy(null); }
  }

  const value: Connections = {
    data, changes, loading, busy, message, error, disabled: loading || busy !== null,
    connect, refresh: () => update("POST"), disconnect: (id) => update("DELETE", id),
  };
  return <ConnectionsContext.Provider value={value}>
    {children}
    {link && <LinkFlow key={link.receivedRedirectUri ?? link.token} token={link.token} receivedRedirectUri={link.receivedRedirectUri} onSuccess={linked} onExit={finishLink} />}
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
