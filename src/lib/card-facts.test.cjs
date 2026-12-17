const assert = require("node:assert/strict");
const { test } = require("node:test");
const { missingAccess } = require("./card-facts.ts");

test("a bank is missing only the access it offers but hasn't allowed", () => {
  const all = ["liabilities", "statements", "transactions"];
  assert.deepEqual(missingAccess({ access: ["liabilities"], offered: all }), ["statements", "transactions"]);
  assert.deepEqual(missingAccess({ access: ["liabilities", "transactions"], offered: all }), ["statements"]);
  assert.deepEqual(missingAccess({ access: ["liabilities"], offered: ["liabilities", "transactions", "investments"] }), ["transactions"], "statements not offered; unrelated products ignored");
  assert.deepEqual(missingAccess({ access: all, offered: all }), []);
  assert.deepEqual(missingAccess({ access: [], offered: [] }), [], "nothing known yet means nothing to ask for");
});
