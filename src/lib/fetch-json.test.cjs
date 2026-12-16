const assert = require("node:assert/strict");
const { afterEach, test } = require("node:test");
const { PAGE_LOAD_TIMEOUT_MS, fetchJson } = require("./fetch-json.ts");

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

// Replaces fetch for one test and records each call's path and options.
function fakeFetch(respond) {
  const calls = [];
  globalThis.fetch = (path, init) => { calls.push({ path, init }); return respond(init); };
  return calls;
}
const reply = (status, body) => Promise.resolve(new Response(typeof body === "string" ? body : JSON.stringify(body), { status }));
// Never answers until the request's signal aborts, like a server stuck on a dead database connection.
const hang = (init) => new Promise((_, reject) => {
  init.signal?.addEventListener("abort", () => reject(init.signal.reason));
});

test("page-load reads give up after 30 seconds", () => {
  assert.equal(PAGE_LOAD_TIMEOUT_MS, 30_000);
});

test("returns the parsed body and sends an uncached GET by default", async () => {
  const calls = fakeFetch(() => reply(200, { connections: [] }));
  assert.deepEqual(await fetchJson("/api/connections"), { connections: [] });
  assert.equal(calls[0].path, "/api/connections");
  assert.equal(calls[0].init.method, "GET");
  assert.equal(calls[0].init.cache, "no-store");
  assert.equal(calls[0].init.body, undefined);
});

test("sends a JSON body with its content type", async () => {
  const calls = fakeFetch(() => reply(200, { ok: true }));
  await fetchJson("/api/connections", { method: "POST", body: { automatic: true } });
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers["Content-Type"], "application/json");
  assert.equal(calls[0].init.body, JSON.stringify({ automatic: true }));
});

test("a server error carries the server's message and status", async () => {
  fakeFetch(() => reply(409, { error: "Another update is running." }));
  await assert.rejects(fetchJson("/api/connections", { fallback: "Couldn’t load." }), (error) => {
    assert.equal(error.message, "Another update is running.");
    assert.equal(error.status, 409);
    return true;
  });
});

test("a server error without a message uses the fallback and keeps the status", async () => {
  fakeFetch(() => reply(500, "<html>Internal Server Error</html>"));
  await assert.rejects(fetchJson("/api/payoff-plan", { fallback: "Couldn’t load your plan." }), (error) => {
    assert.equal(error.message, "Couldn’t load your plan.");
    assert.equal(error.status, 500);
    return true;
  });
});

test("a successful response that isn't JSON is an error, not undefined data", async () => {
  fakeFetch(() => reply(200, "not json"));
  await assert.rejects(fetchJson("/api/connections", { fallback: "Couldn’t load." }), { message: "Couldn’t load." });
});

test("a read that never answers times out with the fallback message", async () => {
  fakeFetch(hang);
  const started = Date.now();
  await assert.rejects(fetchJson("/api/connections", { timeoutMs: 20, fallback: "Couldn’t load your connections." }), (error) => {
    assert.equal(error.message, "Couldn’t load your connections.");
    assert.equal(error.status, undefined);
    return true;
  });
  assert.ok(Date.now() - started < 2000, "gave up promptly");
});

test("a network failure shows the fallback, not the browser's message", async () => {
  fakeFetch(() => Promise.reject(new TypeError("Failed to fetch")));
  await assert.rejects(fetchJson("/api/statements", { fallback: "Couldn’t load statements." }), { message: "Couldn’t load statements." });
});

test("without timeoutMs no abort signal is attached, so slow writes aren't cut off", async () => {
  const calls = fakeFetch(() => reply(200, {}));
  await fetchJson("/api/connections", { method: "POST" });
  assert.equal(calls[0].init.signal, undefined);
});

test("with timeoutMs an abort signal is attached", async () => {
  const calls = fakeFetch(() => reply(200, {}));
  await fetchJson("/api/connections", { timeoutMs: PAGE_LOAD_TIMEOUT_MS });
  assert.ok(calls[0].init.signal instanceof AbortSignal);
});
