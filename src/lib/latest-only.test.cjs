const assert = require("node:assert/strict");
const { test } = require("node:test");
const { latestOnly } = require("./latest-only.ts");

// A queue whose runs finish only when the test says so.
function setup() {
  const runs = [];
  const settled = [];
  const queue = latestOnly((input) => new Promise((resolve, reject) => runs.push({ input, resolve, reject })), (outcome) => settled.push(outcome));
  return { queue, runs, settled, inputs: () => runs.map((run) => run.input) };
}
const flush = () => new Promise((resolve) => setImmediate(resolve));

test("a single request runs at once and reports its value", async () => {
  const { queue, runs, settled } = setup();
  queue.request("2027-01");
  runs[0].resolve(100);
  await flush();
  assert.deepEqual(settled, [{ input: "2027-01", value: 100 }]);
});

test("rapid requests never overlap, skip the ones in between, and report only the latest", async () => {
  const { queue, runs, settled, inputs } = setup();
  for (const month of ["2027-01", "2027-02", "2027-03"]) queue.request(month);
  assert.deepEqual(inputs(), ["2027-01"], "the rest wait for the running request");
  runs[0].resolve(1);
  await flush();
  assert.deepEqual(inputs(), ["2027-01", "2027-03"]);
  assert.deepEqual(settled, [], "the outdated result is dropped");
  runs[1].resolve(3);
  await flush();
  assert.deepEqual(settled, [{ input: "2027-03", value: 3 }]);
});

test("a failure is reported for the latest request only, and later requests still run", async () => {
  const { queue, runs, settled } = setup();
  const error = new Error("failed");
  queue.request("a"); queue.request("b");
  runs[0].reject(new Error("outdated"));
  await flush();
  runs[1].reject(error);
  await flush();
  assert.deepEqual(settled, [{ input: "b", error }]);
  queue.request("c");
  runs[2].resolve(3);
  await flush();
  assert.deepEqual(settled[1], { input: "c", value: 3 });
});

test("cancel drops the running result and the waiting request", async () => {
  const { queue, runs, settled, inputs } = setup();
  queue.request("a"); queue.request("b");
  queue.cancel();
  runs[0].resolve(1);
  await flush();
  assert.deepEqual(inputs(), ["a"]);
  assert.deepEqual(settled, []);
});

test("a request after cancel waits for the canceled run, even for the same input", async () => {
  const { queue, runs, settled, inputs } = setup();
  queue.request("a");
  queue.cancel();
  queue.request("a");
  assert.deepEqual(inputs(), ["a"]);
  runs[0].resolve("old");
  await flush();
  assert.deepEqual(inputs(), ["a", "a"]);
  runs[1].resolve("new");
  await flush();
  assert.deepEqual(settled, [{ input: "a", value: "new" }]);
});
