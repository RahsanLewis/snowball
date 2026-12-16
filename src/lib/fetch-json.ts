// Browser requests to Snowball's own API. Page-load reads pass timeoutMs so a stuck server
// shows the caller's error instead of loading forever; Plaid-calling writes leave it out,
// because a real refresh can take a long time and aborting the browser wouldn't stop it.
export const PAGE_LOAD_TIMEOUT_MS = 30_000;

export type FetchJsonOptions = {
  method?: string;
  body?: unknown;
  timeoutMs?: number;
  // Shown when the server sends no message of its own, times out, or can't be reached.
  fallback?: string;
};

export type FetchJsonError = Error & { status?: number };

export async function fetchJson<T>(path: string, options: FetchJsonOptions = {}): Promise<T> {
  const { method = "GET", body, timeoutMs, fallback = "Something went wrong. Please try again." } = options;
  let response: Response;
  let data: { error?: string } | undefined;
  try {
    response = await fetch(path, {
      method, cache: "no-store",
      ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
      ...(timeoutMs === undefined ? {} : { signal: AbortSignal.timeout(timeoutMs) }),
    });
    data = await response.json().catch(() => undefined);
  } catch {
    // Timed out or unreachable: the browser's own message ("signal timed out", "Failed to fetch") isn't for people.
    throw new Error(fallback);
  }
  if (!response.ok) throw Object.assign(new Error(data?.error ?? fallback), { status: response.status }) as FetchJsonError;
  if (data === undefined) throw new Error(fallback);
  return data as T;
}
