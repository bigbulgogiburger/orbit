import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test, { after } from "node:test";
import { applyApproval, listApprovals, receiveApproval } from "../../src/approvals/approvals.ts";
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
import { withoutKernelThreads } from "../../src/observe/commands.ts";
import { addSource, saveSource, setAction } from "../../src/observe/store.ts";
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
  return { app, p, agent, source, workId: incident.workItemId, admission, owner };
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

// ORB-159: 읽지 못한 읽기도 무엇을 왜 못 읽었는지 진단 기록에 남긴다. 아래 넷(시간·출력 상한·끝 모름·종료 코드 모름)은 그 자리에서 보류한다.
// 서버가 끝까지 돌고 종료 코드로 거절한 경우(예: 관문 exit 64)는 ORB-162 시험이 맡는다 — 같은 기록을 남긴 뒤 다음 라운드로 간다.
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

// ORB-162: 서버가 끝까지 돌고 종료 코드로 거절한 SSH 읽기는 ORB-159 기록을 남긴 채 같은 상한 안에서 다음 라운드로 간다.
// 두뇌는 그 기록을 앞 라운드 결과로 받아 다른 읽기를 고를 수 있다. 그런 진단은 두뇌 요약·읽은 자료를 남기되 보류로 끝나고 새 행동 카드를 내지 않는다.
const ORB162_REFUSED = `읽지 못한 읽기 {"kind":"docker-ps"} — ${ORB159_BASE} (종료 코드 64)`;
const orb162Note = (n: number) => `읽지 못한 읽기 ${n}개가 있어 보류로 끝냈어요 — 진단 결과 자료에서 이유를 보세요.`;
const ORB162_SECOND = '{"reads":[{"kind":"ps"}],"summary":"docker 는 막혔으니 ps 로 보자","action":{"name":"restart-app","reason":"앱 재시작"},"codeChange":false}';
const ORB162_LAST = '{"reads":[],"summary":"ps 를 보니 앱은 떠 있다","codeChange":false}';
async function orb162() {
  const w = await world();
  w.source.hostKey = { key: "ssh-ed25519 ZmFrZQ==", fingerprint: "SHA256:fake" };
  saveSource(w.app, w.source);
  setAction(w.app, w.source.id, { name: "restart-app", kind: "systemctl-restart", target: "app-backend" }, w.owner.id);
  const ran: string[] = [];
  injectTool(w.app, async (_cli, args) => {
    const remote = args.at(-1) ?? "";
    ran.push(remote);
    if (/docker/.test(remote)) return { started: true, exitCode: 64, stdout: "", stderr: "READ_TOKEN_DENIED ORB162_STDERR_PRIVATE", timedOut: false, truncated: false, bytes: Buffer.alloc(0) };
    return { started: true, exitCode: 0, stdout: "FAKE_PS_TABLE", stderr: "", timedOut: false, truncated: false, bytes: Buffer.from("FAKE_PS_TABLE") };
  });
  const original = adapterOf("fake")!;
  const prompts: string[] = [];
  // 1라운드 docker-ps(관문 거절) → 거절 기록이 실린 2라운드는 ps + 행동 제안 → ps 결과가 실린 3라운드는 끝.
  registerAdapter({ ...original, run: async (p, task, env) => {
    prompts.push(task.prompt);
    return original.run({ ...p, options: { ...p.options, reply: ORB159_READ, replies: { FAKE_PS_TABLE: ORB162_LAST, "(종료 코드 64)": ORB162_SECOND } } }, task, env);
  } });
  try {
    const out = await diagnose(w.app, w.workId, w.source.id, "human");
    return { w, out, ran, prompts, run: listRuns(w.app)[0]! };
  } finally { registerAdapter(original); }
}
test("ORB-162 refused read goes to the next round: the brain picks another read, its result is kept, the diagnosis ends held", async () => {
  const r = await orb162();
  assert.equal(r.ran.length, 2, "docker-ps was refused once, then ps ran once");
  assert.match(r.ran[0]!, /docker/);
  assert.match(r.ran[1]!, /^'ps'/);
  assert.deepEqual(r.out.data.rounds, [
    { proposal: { kind: "docker-ps" }, result: ORB162_REFUSED },
    { proposal: { kind: "ps" }, result: "FAKE_PS_TABLE" },
  ]);
  assert.equal(r.prompts.length, 3);
  assert.ok(r.prompts[1]!.includes("(종료 코드 64)") && r.prompts[1]!.includes("docker-ps"), "the refusal reached the next round's prompt");
  assert.match(r.prompts[2]!, /FAKE_PS_TABLE/, "the later read result reached the round after it");
  assert.equal(r.out.status, "skipped", "a diagnosis with a refused read still ends held");
  assert.equal(r.out.data.summary, `${orb162Note(1)}\nps 를 보니 앱은 떠 있다`);
  assert.equal(r.out.data.approvalId, undefined, "no action card after a refused read");
  assert.equal(listApprovals(r.w.app, { kind: "observe-action" }).length, 0);
  assert.equal(r.run.status, "held");
  assert.equal(r.run.outcome, "skipped");
  assert.deepEqual(r.run.usage, { in: 360, out: 90, cacheRead: 0, cacheWrite: 0 }, "all three brain calls are charged");
  assert.equal(getWork(r.w.app, r.w.workId).checkoutRunId, null);
  assert.doesNotMatch(JSON.stringify(r.out) + r.prompts.join("\n"), /ORB162_STDERR_PRIVATE|READ_TOKEN_DENIED/, "stderr text is not copied or sent to the brain");
  assert.doesNotMatch(persisted(r.w.app), /ORB162_STDERR_PRIVATE/);
});
test("ORB-162 refused reads stay inside the 3-round cap and all failures are kept", async () => {
  const r = await orb159({ exitCode: 64 });
  assert.equal(r.reads, 3, "one refused read per round, never past the cap");
  assert.equal(r.prompts.length, 3);
  assert.deepEqual(r.out.data.rounds, [1, 2, 3].map(() => ({ proposal: { kind: "docker-ps" }, result: ORB162_REFUSED })));
  assert.equal(r.out.status, "skipped");
  assert.equal(r.out.data.summary, orb162Note(3), "nothing was read, so the brain's guess is not shown on the held diagnosis");
  assert.equal(r.run.status, "held");
  assert.doesNotMatch(JSON.stringify(r.out), /ORB159_STDERR_PRIVATE|READ_TOKEN_DENIED/);
});
test("ORB-162 ssh's own failure (exit 255) is not a server answer: held at once without a next round", async () => {
  const r = await orb159({ exitCode: 255 });
  const why = `${ORB159_BASE} (종료 코드 255)`;
  assert.equal(r.reads, 1);
  assert.equal(r.prompts.length, 1, "no next round after a connection-level failure");
  assert.equal(r.out.status, "skipped");
  assert.equal(r.out.data.summary, why);
  assert.deepEqual(r.out.data.rounds, [{ proposal: { kind: "docker-ps" }, result: `읽지 못한 읽기 {"kind":"docker-ps"} — ${why}` }]);
});
test("ORB-162 prompt: the SSH read list tells the brain that a failed read was refused and not to repeat it", async () => {
  const w = await world();
  assert.match(diagnosisPrompt({}, w.source, []), /"읽지 못한 읽기" 는 서버가 거절했거나 실패한 읽기다 — 같은 읽기를 다시 내지 말고/);
});

// ORB-164: 진단 ps 결과는 리눅스 커널 스레드(kthreadd 와 PPID 2)를 뺀 뒤 50줄 상한을 적용한다 — 서버 관문이 허용하는 명령은 그대로.
const ORB164_PS = ["    PID    PPID COMMAND         %CPU %MEM", "      1       0 systemd          0.0  1.3", "      2       0 kthreadd         0.0  0.0",
  ...Array.from({ length: 60 }, (_, i) => `${String(3 + i).padStart(7)}       2 kworker/${i}       0.0  0.0`),
  "    700       1 sshd             0.0  0.9", "    812       1 node             1.2 12.5"].join("\n");
test("ORB-164 ps result drops Linux kernel threads before the 50-line cap, so the app process shows", async () => {
  const w = await world();
  w.source.hostKey = { key: "ssh-ed25519 ZmFrZQ==", fingerprint: "SHA256:fake" };
  saveSource(w.app, w.source);
  const ran: string[] = [];
  injectTool(w.app, async (_cli, args) => {
    ran.push(args.at(-1) ?? "");
    return { started: true, exitCode: 0, stdout: ORB164_PS, stderr: "", timedOut: false, truncated: false, bytes: Buffer.from(ORB164_PS) };
  });
  const original = adapterOf("fake")!;
  registerAdapter({ ...original, run: async (p, task, env) => original.run({ ...p, options: { ...p.options, reply: '{"reads":[{"kind":"ps"}],"summary":"프로세스를 보자","codeChange":false}',
    replies: { "커널 스레드 61줄은 뺐어요": '{"reads":[],"summary":"앱이 떠 있다","codeChange":false}' } } }, task, env) });
  try {
    const out = await diagnose(w.app, w.workId, w.source.id, "human");
    assert.deepEqual(ran, ["'ps' '-eo' 'pid,ppid,comm,pcpu,pmem'"], "the command the server gate allows is unchanged");
    const result = out.data.rounds[0]!.result;
    assert.equal(result.split("\n")[0], "(커널 스레드 61줄은 뺐어요)");
    assert.match(result, /PID +PPID COMMAND/);
    for (const name of ["systemd", "sshd", "node"]) assert.match(result, new RegExp(` ${name} `), `${name} is visible`);
    assert.doesNotMatch(result, /kworker|kthreadd/);
    assert.equal(out.status, "succeeded");
    assert.equal(out.data.summary, "앱이 떠 있다", "the brain saw the filtered result in the next round");
  } finally { registerAdapter(original); }
});
test("ORB-164 ps output without kthreadd (not Linux) is kept as is", () => {
  const other = ["  PID  PPID COMMAND  %CPU %MEM", "    1     0 init      0.0  0.1", "    2     1 shell     0.0  0.1", "    5     2 worker    0.0  0.1"].join("\n");
  assert.equal(withoutKernelThreads(other), other);
});
test("ORB-164 helper: kthreadd and its children are dropped, other rows and non-table lines stay in order", () => {
  const out = withoutKernelThreads(["  PID  PPID COMMAND %CPU %MEM", "    1     0 systemd 0.0 1.0", "    2     0 kthreadd 0.0 0.0", "    3     2 rcu_gp 0.0 0.0", "  900     1 node 1.0 9.0", "stderr: warning"].join("\n"));
  assert.equal(out, ["(커널 스레드 2줄은 뺐어요)", "  PID  PPID COMMAND %CPU %MEM", "    1     0 systemd 0.0 1.0", "  900     1 node 1.0 9.0", "stderr: warning"].join("\n"));
});
// ORB-165: 진단 요약·행동 이유를 화면과 같은 한국어로 — 라운드마다 언어가 바뀌지 않게.
test("ORB-165 prompt: the brain writes summary and action reason in Korean like the screen", async () => {
  const w = await world();
  assert.match(diagnosisPrompt({}, w.source, []), /summary 와 action\.reason 은 화면과 같은 한국어로 쓴다/);
});

test("ORB-148 prompt: diagnosis prompt asks for JSON without code fences or explanation", async () => {
  const w = await world();
  assert.match(diagnosisPrompt({}, w.source, []), /코드 울타리·설명 없이 JSON 한 객체로만 답하라/);
});
