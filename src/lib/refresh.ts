import type { Connection } from "./types";

// A connection is due for refresh when its last refresh attempt, successful or not, was more
// than this long ago. Plaid updates card details about once a day.
export const REFRESH_INTERVAL_MS = 12 * 60 * 60 * 1000;

// Connections saved before attempts were recorded fall back to when their cards were last fetched.
export function isDueForRefresh(connection: Pick<Connection, "refreshAttemptedAt" | "fetchedAt">, now = new Date()): boolean {
  const last = connection.refreshAttemptedAt ?? connection.fetchedAt;
  if (!last) return true;
  const time = Date.parse(last);
  return Number.isNaN(time) || now.getTime() - time > REFRESH_INTERVAL_MS;
}

export const anyDueForRefresh = (connections: Pick<Connection, "refreshAttemptedAt" | "fetchedAt">[], now = new Date()) =>
  connections.some((connection) => isDueForRefresh(connection, now));
