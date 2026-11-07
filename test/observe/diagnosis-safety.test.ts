import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test, { after } from "node:test";
import { applyApproval, receiveApproval } from "../../src/approvals/approvals.ts";
import { requestUnattendedLocal } from "../../src/approvals/kinds.ts";
import { codexAdapter, codexArgs } from "../../src/brains/codex.ts";
import { adapterOf, registerAdapter, runBrain, saveBrain } from "../../src/brains/registry.ts";
import { commandWrapScope } from "../../src/brains/stream.ts";
import { emptyRun, type BrainEvent, type BrainProfile } from "../../src/brains/types.ts";
import { createBudget } from "../../src/budget/budget.ts";
import { costOfRun } from "../../src/budget/ledger.ts";
import { all } from "../../src/core/db.ts";
import { admit } from "../../src/core/hooks.ts";
import { createAgent } from "../../src/org/agents.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { listRuns } from "../../src/org/runs.ts";
import { getWork } from "../../src/org/work.ts";
import { collect } from "../../src/observe/group.ts";
import { diagnose, diagnosisPrompt } from "../../src/observe/operations.ts";
import { addSource, saveSource } from "../../src/observe/store.ts";
import { injectTool } from "../../src/observe/transport.ts";
import { cleanup, memApp } from "../web/helpers.ts";

after(cleanup);
const shim = fileURLToPath(new URL("./diagnosis-cli.mjs", import.meta.url));
let seq = 0;
async function world(kind: BrainProfile["kind"] = "fake") {
  const app = memApp();
  app.env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP,
    HOME: app.home, USERPROFILE: app.home, APPDATA: app.home, LOCALAPPDATA: app.home };
  const owner = addPerson(app, { name: "시험 주인" }, "test");
  const project = createProject(app, { name: "시험 관측" }, "test");
  const p = saveBrain(app, { name: `orb117-${++seq}`, kind, options: { scenario: "ok", reply: '{"reads":[],"summary":"done"}' } }, "test");
  const lead = createAgent(app, { name: "lead", role: "lead", projectId: project.id }, "test");
  const agent = createAgent(app, { name: "ops", role: "ops", projectId: project.id, reportsTo: lead.id, brain: p.name }, "test");
  createBudget(app, { scope: "project", scopeId: project.id, metric: "tokens", window: "day", limit: 10000 }, "test");
  const card = requestUnattendedLocal(app, project.id, true, "test");
  receiveApproval(app, { id: card.id, answer: "approve", personId: owner.id, seenViewHash: card.viewHash, channel: "web", identityVerified: true });
  applyApproval(app, card.id, "test");
  const source = await addSource(app, { projectId: project.id, name: "시험 서버", agentId: agent.id,
    connection: { kind: "ssh", target: { alias: "fake-server" }, log: { kind: "tail", path: "/logs/app", lines: 10 } } }, owner.id);
  const { incident } = collect(app, source, { fingerprint: "test-fingerprint", eventKey: "test-event", message: "ERROR test", snippet: "untrusted test log" }, app.now().toISOString());
  const admission = () => admit(app, { kind: "review", trigger: "human", projectId: project.id, agentId: agent.id, brain: p.name });
  return { app, p, agent, source, workId: incident.workItemId, admission };
}

const hardened = (p: BrainProfile): BrainProfile => ({ ...p, permission: "read-only",
  options: { ...p.options, noTools: true, allowBash: false, diagnosis: true, allowedTools: [], toolsets: [] } });
function cliFor(app: ReturnType<typeof memApp>, kind: string) {
  const record = join(app.home, "cli.jsonl");
  const run = <T>(fn: () => T): T => commandWrapScope.run(c => ({ ...c, cli: process.execPath, args: [shim, kind, record, ...c.args] }), fn);
  const seen = (): string[][] => existsSync(record) ? readFileSync(record, "utf8").trim().split("\n").map(l => JSON.parse(l)) : [];
  return { run, seen };
}

test("ORB117 codex: actual codexArgs command_execution control, then diagnosis HOLD before admission/run/CLI", async (t) => {
  const w = await world("codex");
  const cli = cliFor(w.app, "codex-tool");
  const original = adapterOf("codex")!;
  let invoked = 0;
  registerAdapter({ ...original, probe: () => ({ status: "pass", checks: [], version: "test", at: w.app.now().toISOString() }),
    run: (...args) => { invoked++; return cli.run(() => original.run(...args)); } });
  try {
    const events: BrainEvent[] = [];
    const control = await runBrain(w.app, hardened(w.p), { cwd: w.app.home, prompt: "fake log", onEvent: e => events.push(e) });
    assert.equal(control.outcome, "completed", control.error ?? "");
    assert.ok(events.some(e => e.kind === "tool" && e.text === "command_execution"));
    assert.equal(JSON.parse(control.finalText).summary, "ORB117_PRIVATE_REPLY");
    const expectedArgs = codexArgs(hardened(w.p));
    assert.deepEqual(cli.seen().at(-1)!.slice(-expectedArgs.length), expectedArgs);
    const before = cli.seen().length;
    const result = await diagnose(w.app, w.workId, w.source.id, "human");
    t.diagnostic(`Codex control: outcome=${control.outcome}; diagnosis=${result.status}; CLI calls=${cli.seen().length - before}`);
    assert.equal(result.status, "skipped", "unsafe codex diagnosis must HOLD");
    assert.match(result.data.summary, /codex.*도구.*끌 수 없어.*claude-code/);
    assert.equal(result.runId, null);
    assert.equal(invoked, 1, "diagnosis must not invoke the adapter");
    assert.equal(cli.seen().length, before);
    assert.equal(listRuns(w.app).length, 0);
    assert.equal(all(w.app.db, "SELECT * FROM cost_events").length, 0);
    assert.deepEqual(w.admission(), { ok: true });
  } finally { registerAdapter(original); }
});

for (const kind of ["hermes", "orbit"] as const) test(`ORB117 ${kind}: legacy brain selection HOLD without a run or probe`, async () => {
  const w = await world(kind);
  const original = adapterOf(kind)!;
  let calls = 0;
  registerAdapter({ ...original, probe: () => { calls++; throw Error("must not probe"); }, run: async () => { calls++; throw Error("must not run"); } });
  try {
    const result = await diagnose(w.app, w.workId, w.source.id, "auto");
    assert.equal(result.status, "skipped");
    assert.match(result.data.summary, new RegExp(`${kind}.*도구.*끌 수 없어.*claude-code`));
    assert.equal(result.runId, null);
    assert.equal(calls, 0);
    assert.equal(listRuns(w.app).length, 0);
    assert.deepEqual(w.admission(), { ok: true });
  } finally { registerAdapter(original); }
});

// Search every user table and owned home file, including audit/notifications and any future log file.
function persisted(app: ReturnType<typeof memApp>): string {
  const tables = all<{ name: string }>(app.db, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'");
  const files = (dir: string): string[] => readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [readFileSync(path, "utf8")];
  });
  return JSON.stringify([tables.map(({ name }) => all(app.db, `SELECT * FROM "${name.replaceAll('"', '""')}"`)), files(app.home)]);
}

for (const kind of ["fake", "claude-code"] as const) test(`ORB117 tool-event ${kind}: normal reply rejected without raw persistence; actual usage retained`, async () => {
  const w = await world(kind);
  const cli = cliFor(w.app, kind === "fake" ? "codex-tool" : "claude-code-tool");
  const original = adapterOf(kind)!;
  registerAdapter({ ...original, probe: () => ({ status: "pass", checks: [], version: "test", at: w.app.now().toISOString() }),
    run: (p, task, env) => cli.run(() => (kind === "fake" ? codexAdapter : original).run(p, task, env)) });
  try {
    const result = await diagnose(w.app, w.workId, w.source.id, "human");
    assert.ok(cli.seen().length > 0, "real adapter parses a substitute CLI stream");
    assert.equal(result.status, "skipped");
    assert.deepEqual(result.data.rounds, []);
    assert.doesNotMatch(JSON.stringify(result), /ORB117_PRIVATE/);
    assert.doesNotMatch(persisted(w.app), /ORB117_PRIVATE/);
    const run = listRuns(w.app)[0]!;
    assert.equal(run.status, "held");
    assert.deepEqual(run.usage, { in: 12, out: 3, cacheRead: 0, cacheWrite: 0 });
    const cost = costOfRun(w.app, run.id)!;
    assert.equal(cost.usageKnown, true);
    assert.equal(cost.inTok, 12);
    assert.equal(cost.outTok, 3);
    if (kind === "claude-code") assert.equal(run.costUsd, 0.125);
    assert.equal(getWork(w.app, w.workId).checkoutRunId, null);
    assert.deepEqual(w.admission(), { ok: true });
  } finally { registerAdapter(original); }
});

test("ORB117 not-called: failed probe is none/known-zero and does not block the next admission", async () => {
  const w = await world();
  const original = adapterOf("fake")!;
  let calls = 0;
  registerAdapter({ ...original, probe: () => ({ status: "fail", checks: [], version: null, at: w.app.now().toISOString() }),
    run: async () => { calls++; throw Error("must not run"); } });
  try {
    const result = await diagnose(w.app, w.workId, w.source.id, "human");
    assert.equal(result.status, "skipped");
    assert.equal(calls, 0);
    const run = listRuns(w.app)[0]!;
    assert.equal(run.outcome, "unavailable");
    assert.equal(run.costStatus, "none");
    assert.equal(run.usage, null);
    assert.equal(run.costUsd, null);
    const cost = costOfRun(w.app, run.id)!;
    assert.equal(cost.usageKnown, true);
    assert.equal(cost.status, "none");
    assert.equal(cost.inTok, 0);
    assert.deepEqual(w.admission(), { ok: true }, "not BUDGET_UNKNOWN_USAGE");
  } finally { registerAdapter(original); }
});

test("ORB117 unknown: invoked brain with unknown usage still blocks the next admission", async () => {
  const w = await world();
  const original = adapterOf("fake")!;
  registerAdapter({ ...original, run: async () => ({ ...emptyRun("failed", "fake failure after execution"), providerStopped: true }) });
  try {
    assert.equal((await diagnose(w.app, w.workId, w.source.id, "human")).status, "skipped");
    const run = listRuns(w.app)[0]!;
    assert.equal(costOfRun(w.app, run.id)!.usageKnown, false);
    const admission = w.admission();
    assert.equal(admission.ok ? "" : admission.code, "BUDGET_UNKNOWN_USAGE");
  } finally { registerAdapter(original); }
});

test("ORB117 normal: tool-free diagnosis succeeds with its actual usage", async () => {
  const w = await world();
  const result = await diagnose(w.app, w.workId, w.source.id, "human");
  assert.equal(result.status, "succeeded");
  assert.equal(result.data.summary, "done");
  const run = listRuns(w.app)[0]!;
  assert.equal(run.status, "succeeded");
  assert.deepEqual(run.usage, { in: 120, out: 30, cacheRead: 0, cacheWrite: 0 });
  assert.equal(run.costUsd, 0.01);
  assert.deepEqual(w.admission(), { ok: true });
});

test("ORB117 later unavailable: preserve the earlier round's actual usage and cost", async () => {
  const w = await world();
  w.source.hostKey = { key: "ssh-ed25519 ZmFrZQ==", fingerprint: "SHA256:fake" };
  saveSource(w.app, w.source);
  let reads = 0;
  injectTool(w.app, async () => { reads++; return { started: true, exitCode: 0, stdout: "fake uptime", stderr: "", timedOut: false, truncated: false, bytes: Buffer.from("fake uptime") }; });
  const original = adapterOf("fake")!;
  let calls = 0;
  registerAdapter({ ...original, run: async (p, task, env) => {
    if (++calls === 2) return emptyRun("unavailable", "fake second round not called");
    return original.run({ ...p, options: { ...p.options, reply: '{"reads":[{"kind":"uptime"}],"summary":"first round"}' } }, task, env);
  } });
  try {
    assert.equal((await diagnose(w.app, w.workId, w.source.id, "human")).status, "skipped");
    assert.equal(calls, 2);
    assert.equal(reads, 1);
    const run = listRuns(w.app)[0]!;
    assert.equal(run.outcome, "skipped");
    assert.deepEqual(run.usage, { in: 120, out: 30, cacheRead: 0, cacheWrite: 0 });
    assert.equal(run.costUsd, 0.01);
    assert.equal(costOfRun(w.app, run.id)!.usageKnown, true);
    assert.deepEqual(w.admission(), { ok: true });
  } finally { registerAdapter(original); }
});

// ORB-148: 실제 claude-code 는 맞는 JSON 을 ```json 울타리로 감싸 보낸다(UAT40 U40-O07).
// 답 전체가 울타리 한 덩어리면 받고, 설명글 속 JSON 은 꺼내지 않으며, 못 읽으면 이유를 말하는 고정 문구로 보류한다.
const ORB148_NOT_JSON = "진단 두뇌의 답이 JSON 한 객체가 아니다 → 보류";
const ORB148_GENERIC = "진단 답 또는 실행을 확인하지 못했다 → 보류";
const ORB148_READ = '{"reads":[{"kind":"uptime"}],"summary":"first round","codeChange":false}';
// 1라운드는 검사할 답, 읽기 결과("fake uptime")가 지시문에 실려 오면 2라운드는 끝내는 답 — 결과 전달을 표식 일치로 증명한다.
async function orb148(reply: string, toolError?: Error) {
  const w = await world();
  w.source.hostKey = { key: "ssh-ed25519 ZmFrZQ==", fingerprint: "SHA256:fake" };
  saveSource(w.app, w.source);
  let reads = 0;
  injectTool(w.app, async () => {
    reads++;
    if (toolError) throw toolError;
    return { started: true, exitCode: 0, stdout: "fake uptime", stderr: "", timedOut: false, truncated: false, bytes: Buffer.from("fake uptime") };
  });
  const original = adapterOf("fake")!;
  const prompts: string[] = [];
  registerAdapter({ ...original, run: async (p, task, env) => {
    prompts.push(task.prompt);
    return original.run({ ...p, options: { ...p.options, reply, replies: { "fake uptime": '{"reads":[],"summary":"done"}' } } }, task, env);
  } });
  try {
    const result = await diagnose(w.app, w.workId, w.source.id, "human");
    return { w, result, reads, prompts, run: listRuns(w.app)[0]! };
  } finally { registerAdapter(original); }
}
function assertRead(r: Awaited<ReturnType<typeof orb148>>) {
  assert.equal(r.result.status, "succeeded");
  assert.equal(r.reads, 1, "the fixed read actually ran once");
  assert.equal(r.result.data.rounds.length, 1);
  assert.equal((r.result.data.rounds[0]!.proposal as { kind: string }).kind, "uptime");
  assert.match(r.result.data.rounds[0]!.result, /fake uptime/);
  assert.equal(r.prompts.length, 2);
  assert.match(r.prompts[1]!, /fake uptime/, "the read result reached the next round's prompt");
  assert.equal(r.result.data.summary, "done");
  assert.equal(r.run.status, "succeeded");
  assert.equal(r.run.outcome, "diagnosed");
}
function assertHeld(r: Awaited<ReturnType<typeof orb148>>, summary: string) {
  assert.equal(r.result.status, "skipped");
  assert.equal(r.result.data.summary, summary);
  assert.deepEqual(r.result.data.rounds, []);
  assert.equal(r.run.status, "held");
  assert.deepEqual(r.run.usage, { in: 120, out: 30, cacheRead: 0, cacheWrite: 0 }, "the called brain is still charged");
  assert.equal(getWork(r.w.app, r.w.workId).checkoutRunId, null);
}

test("ORB-148 fenced json: whole ```json answer runs the fixed read and passes its result to the next round", async () => {
  assertRead(await orb148("```json\n" + ORB148_READ + "\n```"));
});

test("ORB-148 bare fence: whole ``` answer without info string is read the same way", async () => {
  assertRead(await orb148("```\n" + ORB148_READ + "\n```\n"));
});

test("ORB-148 bare json: unfenced JSON object still works", async () => {
  assertRead(await orb148(`  ${ORB148_READ}\n`));
});

test("ORB-148 prose+json rejected: JSON inside explanation is not extracted, held with the cause and no raw text", async () => {
  const r = await orb148("ORB148_RAW 다음을 읽겠습니다:\n```json\n" + ORB148_READ + "\n```");
  assertHeld(r, ORB148_NOT_JSON);
  assert.equal(r.reads, 0);
  assert.equal(r.prompts.length, 1);
  assert.doesNotMatch(JSON.stringify(r.result), /ORB148_RAW/);
  assert.doesNotMatch(persisted(r.w.app), /ORB148_RAW/);
});

test("ORB-148 not an object rejected: array, null and plain text are held with the cause", async () => {
  for (const reply of ['[{"reads":[]}]', "```json\nnull\n```", "진단 결과를 정리하면 uptime 을 보면 됩니다"]) {
    const r = await orb148(reply);
    assertHeld(r, ORB148_NOT_JSON);
    assert.equal(r.reads, 0, reply);
  }
});

test("ORB-148 generic: other non-Orbit errors keep the general hold message without the error text", async () => {
  const r = await orb148(ORB148_READ, new Error("ORB148_TOOL_BOOM"));
  // ORB-159: 읽기에서 난 실패도 그 제안과 일반 문구로 라운드에 남는다(오류 원문 없이). 그 밖의 보류 조건은 assertHeld 와 같다.
  assert.equal(r.result.status, "skipped");
  assert.equal(r.result.data.summary, ORB148_GENERIC);
  assert.deepEqual(r.result.data.rounds, [{ proposal: { kind: "uptime" }, result: `읽지 못한 읽기 {"kind":"uptime"} — ${ORB148_GENERIC}` }]);
  assert.equal(r.run.status, "held");
  assert.deepEqual(r.run.usage, { in: 120, out: 30, cacheRead: 0, cacheWrite: 0 }, "the called brain is still charged");
  assert.equal(getWork(r.w.app, r.w.workId).checkoutRunId, null);
  assert.equal(r.reads, 1);
  assert.doesNotMatch(JSON.stringify(r.result), /ORB148_TOOL_BOOM/);
  assert.doesNotMatch(persisted(r.w.app), /ORB148_TOOL_BOOM/);
});

// ORB-159: 서버(관문)가 거절·실패한 읽기도 무엇을 왜 못 읽었는지 진단 기록에 남기고, 지금처럼 바로 보류한다(다음 라운드 없음).
const ORB159_BASE = "못 읽음 — 연결·권한·명령·출력 상한을 확인하세요";
const ORB159_READ = '{"reads":[{"kind":"docker-ps"}],"summary":"컨테이너부터 보자","codeChange":false}';
async function orb159(result: { exitCode: number | "unknown"; timedOut?: boolean; truncated?: boolean; note?: string }) {
  const w = await world();
  w.source.hostKey = { key: "ssh-ed25519 ZmFrZQ==", fingerprint: "SHA256:fake" };
  saveSource(w.app, w.source);
  let reads = 0;
  injectTool(w.app, async () => {
    reads++;
    return { started: true, stdout: "", stderr: "READ_TOKEN_DENIED ORB159_STDERR_PRIVATE", timedOut: false, truncated: false, bytes: Buffer.alloc(0), ...result };
  });
  const original = adapterOf("fake")!;
  const prompts: string[] = [];
  registerAdapter({ ...original, run: async (p, task, env) => {
    prompts.push(task.prompt);
    return original.run({ ...p, options: { ...p.options, reply: ORB159_READ } }, task, env);
  } });
  try {
    const out = await diagnose(w.app, w.workId, w.source.id, "human");
    return { w, out, reads, prompts, run: listRuns(w.app)[0]! };
  } finally { registerAdapter(original); }
}
for (const [name, result, tag] of [
  ["gate refused (exit 64)", { exitCode: 64 }, " (종료 코드 64)"],
  ["timed out", { exitCode: "unknown", timedOut: true }, " (시간 상한)"],
  ["output cap", { exitCode: 0, truncated: true }, " (출력 상한)"],
  ["unconfirmed end", { exitCode: 0, note: "끊기 확인 못 함" }, " (끝났는지 확인 못 함)"],
  ["unknown exit", { exitCode: "unknown" }, " (종료 코드 모름)"],
] as const) test(`ORB-159 failed read is kept as a round with its cause, then held: ${name}`, async () => {
  const r = await orb159(result);
  const why = `${ORB159_BASE}${tag}`;
  assert.equal(r.reads, 1, "the fixed read was attempted once");
  assert.equal(r.out.status, "skipped");
  assert.equal(r.out.data.summary, why, "the hold message names the cause");
  assert.deepEqual(r.out.data.rounds, [{ proposal: { kind: "docker-ps" }, result: `읽지 못한 읽기 {"kind":"docker-ps"} — ${why}` }]);
  assert.equal(r.prompts.length, 1, "fail-closed: no next round after a failed read");
  assert.equal(r.run.status, "held");
  assert.equal(r.run.outcome, "skipped");
  assert.doesNotMatch(JSON.stringify(r.out), /ORB159_STDERR_PRIVATE|READ_TOKEN_DENIED/, "stderr text is not copied");
  assert.doesNotMatch(persisted(r.w.app), /ORB159_STDERR_PRIVATE/);
});

test("ORB-148 prompt: diagnosis prompt asks for JSON without code fences or explanation", async () => {
  const w = await world();
  assert.match(diagnosisPrompt({}, w.source, []), /코드 울타리·설명 없이 JSON 한 객체로만 답하라/);
});
