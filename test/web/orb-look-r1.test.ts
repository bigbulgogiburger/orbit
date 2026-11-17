import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { codexAdapter, codexArgs } from "../../src/brains/codex.ts";
import { adapterOf, registerAdapter, runBrain, saveBrain } from "../../src/brains/registry.ts";
import { emptyRun, type BrainEvent, type BrainProfile } from "../../src/brains/types.ts";
import { createBudget } from "../../src/budget/budget.ts";
import { costOfRun } from "../../src/budget/ledger.ts";
import { admit } from "../../src/core/hooks.ts";
import { createAgent, getAgent } from "../../src/org/agents.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { listRuns } from "../../src/org/runs.ts";
import { cleanupDirs, tmpDir } from "../brains/helpers.ts";
import { cleanup, client, login, memApp, serve } from "./helpers.ts";

after(async () => { await cleanup(); cleanupDirs(); });
const look = { v: 1, base: "#ffc3a3", deep: "#ff8a66", accent: "#8f72ff", accessory: "crown", eyes: "sleepy", pattern: "stars" };

async function world() {
  const app = memApp();
  // 대역 CLI와 trust 관측도 시험 홈만 본다. 사용자 설정·키를 읽거나 넘기지 않는다.
  app.env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP, USERPROFILE: app.home, HOME: app.home };
  const owner = addPerson(app, { name: "r1 가짜 주인" }, "test");
  const project = createProject(app, { name: "r1 가짜 프로젝트" }, "test");
  const p = saveBrain(app, { name: "r1-fake", kind: "fake", options: { reply: JSON.stringify(look) } }, "test");
  const agent = createAgent(app, { name: "r1-agent", projectId: project.id, brain: p.name }, "test");
  createBudget(app, { scope: "project", scopeId: project.id, metric: "tokens", window: "day", limit: 10000 }, "test");
  const ws = await serve(app);
  const c = client(ws, await login(app, ws, owner.id));
  const reviewAdmission = () => admit(app, { kind: "review", trigger: "human", agentId: agent.id, projectId: project.id, brain: p.name });
  return { app, agent, project, c, p, reviewAdmission, url: `/api/agents/${agent.id}/look/suggest` };
}

function commandCli() {
  const dir = tmpDir("orbit-orb-r1-cli-");
  const script = join(dir, "emit.mjs");
  const log = join(dir, "exec.jsonl");
  const output = [
    { type: "thread.started", thread_id: "fake-r1-thread" },
    { type: "item.completed", item: { type: "command_execution", command: "echo FAKE_ORB_R1", aggregated_output: "FAKE_ORB_R1", status: "completed", exit_code: 0 } },
    { type: "item.completed", item: { type: "agent_message", text: JSON.stringify(look) } },
    { type: "turn.completed", usage: { input_tokens: 12, output_tokens: 3 } },
  ].map(e => JSON.stringify(e)).join("\n") + "\n";
  writeFileSync(script, `import {appendFileSync} from 'node:fs';
const args=process.argv.slice(2);
if(args.includes('--version')) console.log('fake-codex-r1 1.0');
else if(args[0]==='login'&&args[1]==='status') console.log('Logged in using ChatGPT');
else if(args.includes('mcp')) console.log('[]');
else if(args.includes('features')) console.log('apps stable false');
else { for await(const chunk of process.stdin) {} appendFileSync(${JSON.stringify(log)},JSON.stringify(args)+'\\n'); process.stdout.write(${JSON.stringify(output)}); }
`);
  const cli = join(dir, process.platform === "win32" ? "fake.cmd" : "fake");
  writeFileSync(cli, process.platform === "win32" ? `@"${process.execPath}" "${script}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
  if (process.platform !== "win32") chmodSync(cli, 0o755);
  const seen = (): string[][] => existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map(s => JSON.parse(s) as string[]) : [];
  return { cli, seen };
}

const hardened = (p: BrainProfile): BrainProfile => ({ ...p, permission: "read-only", options: { ...p.options, noTools: true, allowBash: false, diagnosis: true, allowedTools: [], toolsets: [] } });

test("r1 codex(ORB-234): 실제 codexArgs 대역 CLI의 command_execution 대조 후 같은 모델의 오브 제안은 실행하되 도구 흔적이 있으면 결과를 버리고 HOLD", async () => {
  const w = await world();
  const fixture = commandCli();
  const p = saveBrain(w.app, { name: "r1-codex", kind: "codex", cli: fixture.cli, timeoutSec: 30 }, "test");
  const events: BrainEvent[] = [];
  const direct = await runBrain(w.app, hardened(p), { cwd: w.app.home, prompt: "가짜 부품 선택", onEvent: e => events.push(e) });
  assert.equal(direct.outcome, "completed", direct.error ?? "");
  assert.equal(direct.finalText, JSON.stringify(look));
  assert.ok(events.some(e => e.kind === "tool" && e.text === "command_execution"), "실제 어댑터가 command_execution을 읽었다");
  assert.deepEqual(fixture.seen()[0]!.slice(-codexArgs(hardened(p)).length), codexArgs(hardened(p)), "대역 CLI를 실제 codexArgs 인자로 호출했다");
  assert.equal(fixture.seen().length, 1);
  const response = await w.c.post(w.url, { prompt: "가짜 왕관", brain: p.name });
  assert.equal(response.status, 409, response.text);
  assert.equal(fixture.seen().length, 2, "ORB-234: Codex 도 오브 제안에 쓴다 - CLI 를 한 번 실행한다");
  assert.deepEqual(fixture.seen()[1]!.slice(-codexArgs(hardened(p)).length), codexArgs(hardened(p)), "같은 잠금 인자로 부른다");
  const runs = listRuns(w.app, { agentId: w.agent.id });
  assert.equal(runs.length, 1);
  assert.equal(runs[0]!.status, "held", "명령 흔적이 있으면 정상 JSON 이어도 결과를 버린다");
  assert.equal(getAgent(w.app, w.agent.id).look, null);
});

test("r1 tool-event: 허용 모델의 대역이 실제 codexArgs 경로에서 command_execution을 내면 정상 JSON이어도 HOLD", async () => {
  const w = await world();
  const fixture = commandCli();
  const original = adapterOf("fake")!;
  registerAdapter({ ...original, run: (p, task, env) => codexAdapter.run({ ...p, cli: fixture.cli }, task, env) });
  try {
    const response = await w.c.post(w.url, { prompt: "가짜 왕관" });
    assert.equal(response.status, 409, response.text);
    assert.equal(fixture.seen().length, 1, "정상 JSON과 명령 이벤트를 실제 CLI에서 받았다");
    assert.deepEqual(fixture.seen()[0]!.slice(-codexArgs(hardened(w.p)).length), codexArgs(hardened(w.p)));
    const r = listRuns(w.app, { agentId: w.agent.id })[0]!;
    assert.equal(r.status, "held");
    assert.deepEqual(r.usage, { in: 12, out: 3, cacheRead: 0, cacheWrite: 0 });
    assert.equal(getAgent(w.app, w.agent.id).look, null);
  } finally { registerAdapter(original); }
});

test("r1 unavailable: 건강검진 실패·run 호출 0은 원장 none, 이후 같은 프로젝트 리뷰·오브 입장 허용", async () => {
  const w = await world();
  // 검진 캐시를 다른 시험과 나누지 않는 별도 프로필이다.
  const p = saveBrain(w.app, { name: "r1-unavailable", kind: "fake", options: { reply: JSON.stringify(look) } }, "test");
  const original = adapterOf("fake")!;
  let probes = 0;
  let calls = 0;
  registerAdapter({ ...original, probe: () => { probes++; return { status: "fail", checks: [], version: null, at: w.app.now().toISOString() }; }, run: async (...args) => { calls++; return original.run(...args); } });
  try {
    assert.deepEqual(w.reviewAdmission(), { ok: true });
    assert.equal((await w.c.post(w.url, { prompt: "가짜 왕관", brain: p.name })).status, 409);
    assert.equal(probes, 1);
    assert.equal(calls, 0);
    assert.deepEqual(w.reviewAdmission(), { ok: true }, "미호출이 BUDGET_UNKNOWN_USAGE로 다음 입장을 막으면 안 된다");
    const r = listRuns(w.app, { agentId: w.agent.id })[0]!;
    assert.equal(r.outcome, "unavailable");
    assert.equal(r.costStatus, "none");
    assert.equal(r.costUsd, null);
    assert.equal(r.usage, null);
    const cost = costOfRun(w.app, r.id)!;
    assert.equal(cost.usageKnown, true);
    assert.equal(cost.status, "none");
    assert.equal(cost.inTok, 0);
    assert.equal(cost.outTok, 0);
  } finally { registerAdapter(original); }
  assert.equal((await w.c.post(w.url, { prompt: "가짜 왕관" })).status, 200, "다른 정상 모델로 같은 프로젝트에서 다시 제안할 수 있다");
});

test("r1 unknown: 실제 실행한 모델의 사용량 모름은 여전히 BUDGET_UNKNOWN_USAGE", async () => {
  const w = await world();
  const original = adapterOf("fake")!;
  registerAdapter({ ...original, run: async () => ({ ...emptyRun("failed", "가짜 실행 뒤 사용량 모름"), providerStopped: true }) });
  try {
    assert.equal((await w.c.post(w.url, { prompt: "가짜 왕관" })).status, 409);
    const r = listRuns(w.app, { agentId: w.agent.id })[0]!;
    assert.equal(r.outcome, "orb-look-held");
    assert.equal(r.costStatus, "unpriced");
    assert.equal(costOfRun(w.app, r.id)!.usageKnown, false);
    const admission = w.reviewAdmission();
    assert.equal(admission.ok ? "" : admission.code, "BUDGET_UNKNOWN_USAGE");
  } finally { registerAdapter(original); }
});
