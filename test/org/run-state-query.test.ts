import assert from "node:assert/strict";
import { after, test } from "node:test";
import { all, run } from "../../src/core/db.ts";
import { agentRunStates } from "../../src/org/runs.ts";
import { cleanup, memApp } from "../web/helpers.ts";

after(cleanup);
test("agent state queries seek scoped agents without scanning or sorting runs", (t) => {
  const app = memApp();
  for (let i = 0; i < 200; i++) run(app.db, "INSERT INTO runs (id, agent_id, kind, status, started_at) VALUES (?, ?, 'manual', 'succeeded', ?)", `r-${i}`, i < 199 ? "outside" : "wanted", `2026-11-18T00:00:${String(i % 60).padStart(2, "0")}Z`);
  const queries: string[] = [];
  const prepare = app.db.prepare;
  app.db.prepare = function(sql: string) { if (/\bFROM runs\b/i.test(sql)) queries.push(sql); return prepare.call(this, sql); };
  let states;
  try { states = agentRunStates(app, ["wanted"]); }
  finally { app.db.prepare = prepare; }
  for (const sql of queries) {
    const args = [...sql.matchAll(/\?/g)].map(() => "wanted");
    const plan = all<{ detail: string }>(app.db, `EXPLAIN QUERY PLAN ${sql}`, ...args).map(r => r.detail).join("\n");
    t.diagnostic(plan);
    assert.doesNotMatch(plan, /SCAN runs\b|TEMP B-TREE/i, plan);
    assert.match(plan, /SEARCH runs\b/i, plan);
  }
  assert.equal(queries.length, 2);
  assert.deepEqual(Object.keys(states!), ["wanted"]);
  assert.deepEqual(states!.wanted, { running: false, latestStatus: "succeeded" });
});
