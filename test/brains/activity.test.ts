import assert from "node:assert/strict";
import test, { after } from "node:test";
import { withBrainKey } from "../../src/brains/auth.ts";
import { parseClaudeLine } from "../../src/brains/claude.ts";
import { parseCodexLine } from "../../src/brains/codex.ts";
import { publicBrainRun } from "../../src/brains/output.ts";
import { type BrainEvent, emptyRun } from "../../src/brains/types.ts";
import { recordRunActivity, runActivity } from "../../src/org/run-activity.ts";
import { endRun, startRun } from "../../src/org/runs.ts";
import { mintLoginToken } from "../../src/web/auth.ts";
import { addPerson } from "../../src/org/projects.ts";
import { cleanup, clock, memApp } from "../web/helpers.ts";
import { profile } from "./helpers.ts";

after(cleanup);

test("activity strips model text, arguments, paths, token shapes, the registered key and login tokens before retaining rows", async () => {
  const app = memApp();
  const owner = addPerson(app, { name: "owner" }, "test");
  const loginToken = mintLoginToken(app, owner.id);
  const run = startRun(app, { kind: "delegate" });
  const onEvent = recordRunActivity(app, run);
  const key = "fixture-vault-value";
  const token = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
  const p = profile({ kind: "claude-code" });
  await withBrainKey(p, key, () => publicBrainRun(async (_p, task) => {
    const emit = (event: BrainEvent) => task.onEvent?.(event);
    const ca: Parameters<typeof parseClaudeLine>[1] = { session: null, model: null, final: null, lastText: "", events: 0 };
    const xa: Parameters<typeof parseCodexLine>[1] = { session: null, lastText: "", completed: false, failed: null, usage: null, events: 0 };
    parseClaudeLine(JSON.stringify({ type: "assistant", message: { content: [
      { type: "tool_use", name: "Read", input: { file_path: "C:\\hidden-workspace\\plain.ts" } },
      { type: "tool_use", name: "Write", input: { file_path: `src/${key}.ts`, content: "PRIVATE_FILE_CONTENT" } },
      { type: "tool_use", name: "Read", input: { file_path: `./${token}` } },
      { type: "tool_use", name: "Read", input: { file_path: `./${loginToken}.ts` } },
      { type: "tool_use", name: "Bash", input: { command: "echo PRIVATE_ARG", path: "PRIVATE_ARG" } },
      { type: "text", text: "PRIVATE_MODEL_TEXT" },
    ] } }), ca, emit);
    parseCodexLine(JSON.stringify({ type: "item.completed", item: { type: "command_execution", command: "echo PRIVATE_ARG", aggregated_output: "PRIVATE_OUTPUT" } }), xa, emit);
    parseCodexLine(JSON.stringify({ type: "item.completed", item: { type: "file_change", changes: [{ path: "src/shared.ts", kind: "update" }] } }), xa, emit);
    return emptyRun("failed", "fixture");
  })(p, { cwd: app.home, prompt: "fixture", onEvent }, app.env));
  const activities = runActivity(app, run.id).rows;
  assert.deepEqual(activities.map(({ kind, target }) => [kind, target]), [
    ["read", "plain.ts"], ["write", null], ["read", null], ["read", null], ["command", "Bash"], ["text", null],
    ["command", "command_execution"], ["write", "shared.ts"],
  ]);
  for (const value of [key, token, loginToken, "hidden-workspace", "PRIVATE_"]) assert.ok(!JSON.stringify(activities).includes(value));
  assert.ok(!JSON.stringify(app.bus.since(0)).includes("PRIVATE_"));
});

test("100 simultaneous model events retain 50 rows and coalesce to a single content-free notification", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const time = clock();
  const app = memApp({ now: time.now });
  const run = startRun(app, { kind: "delegate" });
  const record = recordRunActivity(app, run);
  const seq = app.bus.lastSeq();
  for (let i = 0; i < 100; i++) {
    time.advance(1);
    record({ kind: "text", text: `private body ${i}`, at: "ignored" });
  }
  const { rows } = runActivity(app, run.id);
  assert.equal(rows.length, 50);
  assert.equal(Date.parse(rows[0]!.at) - Date.parse(run.startedAt), 51);
  assert.equal(rows.at(-1)?.at, time.now().toISOString());
  assert.ok(rows.every(row => row.target === null));
  t.mock.timers.tick(1000);
  const changes = app.bus.since(seq);
  assert.equal(changes.length, 1);
  assert.equal(changes[0]?.topic, "activity");
  assert.equal(changes[0]?.id, run.id);
  assert.ok(!JSON.stringify(changes).includes("private body"));
  endRun(app, run.id, { status: "failed", outcome: "fixture" });
  time.advance(500);
  record({ kind: "text", text: "late callback", at: "ignored" });
  assert.deepEqual(runActivity(app, run.id).rows, rows);
  t.mock.timers.tick(120_000);
  assert.deepEqual(runActivity(app, run.id).rows, []);
});

test("the final activity inside each notification window reaches the trailing Bus change", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const time = clock();
  const app = memApp({ now: time.now });
  const run = startRun(app, { kind: "delegate" });
  const record = recordRunActivity(app, run);
  const notified: (string | undefined)[] = [];
  app.bus.on(() => notified.push(runActivity(app, run.id).rows.at(-1)?.at));
  for (let window = 0; window < 2; window++) {
    record({ kind: "text", text: "", at: "ignored" });
    t.mock.timers.tick(999);
    time.advance(999);
    record({ kind: "usage", text: "", at: "ignored" });
    assert.equal(notified.length, window);
    t.mock.timers.tick(1);
    assert.equal(notified.length, window + 1);
    assert.equal(notified.at(-1), time.now().toISOString());
  }
});
