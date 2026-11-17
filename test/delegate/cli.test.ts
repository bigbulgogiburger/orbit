// orbit work delegate 시험 — 같은 프로세스에서 main([...], io) 를 부른다.
// 사람이 터미널에서 친 명령(interactive)만 사람이 시킨 일(trigger human)이다. 파이프·에이전트가 돌린 명령은 자동(auto)으로 보고
// 무인 실행 조건·비상 정지 입장 검사를 거친다(reject: 두뇌가 이 명령으로 무인 조건을 건너뛰지 못한다).
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { EXIT, main } from "../../src/cli/main.ts";
import { saveBrain } from "../../src/brains/index.ts";
import { openApp } from "../../src/daemon/daemon.ts";
import { createAgent } from "../../src/org/agents.ts";
import { addPerson, addRepo } from "../../src/org/projects.ts";
import { createWork, getWork } from "../../src/org/work.ts";
import { applyApproval, receiveApproval } from "../../src/approvals/approvals.ts";
import { proposeDelegateStart } from "../../src/delegate/index.ts";
import { requestUnattendedLocal } from "../../src/approvals/kinds.ts";
import { listRuns } from "../../src/org/runs.ts";
import { createBudget } from "../../src/budget/budget.ts";
import { initRepo, projectFiles, tapScript, tmp } from "../runner/helpers.ts";
import { cleanup } from "../web/helpers.ts";
import { gate, stubAdmissions } from "./helpers.ts";

stubAdmissions();
after(cleanup);

/** 디스크 DB 가 있는 설정 폴더에 저장소·담당·일감을 만들고 닫는다(CLI 가 같은 DB 를 연다). */
function setup(): { home: string; workId: string } {
  const home = tmp("orbit-dlg-cli-home-");
  const app = openApp(home, { ...process.env, ORBIT_DEV: "1" });
  try {
    const owner = addPerson(app, { name: "주인" }, "test");
    const { dir } = initRepo(projectFiles(tapScript({ pass: 3 })));
    const p = addRepo(app, { repoDir: dir, actor: "test" });
    saveBrain(app, { name: "fake-ok", kind: "fake", permission: "workspace-write", timeoutSec: 10, inactivitySec: 10, options: { scenario: "ok" } }, "test");
    createAgent(app, { name: "cli-lead", projectId: p.id, role: "lead", brain: "fake-ok" }, "test");
    return { home, workId: createWork(app, { projectId: p.id, title: "터미널에서 위임할 일" }, `person:${owner.id}`).id };
  } finally {
    app.db.close();
  }
}

async function orbit(home: string, interactive: boolean, extraEnv: Record<string, string>, ...args: string[]): Promise<{ code: number; out: string; err: string }> {
  const out: string[] = [];
  const err: string[] = [];
  // 이 시험이 orbit check(검사 자식, ORBIT_CHECK=1) 안에서 돌아도 "사람이 친 명령" 대조가 흔들리지 않게 표시를 지우고 시작한다.
  const env: NodeJS.ProcessEnv = { ...process.env, ORBIT_HOME: home, ORBIT_DEV: "1" };
  delete env.ORBIT_BRAIN;
  delete env.ORBIT_CHECK;
  const code = await main(args, { out: (s) => out.push(s), err: (s) => err.push(s), cwd: home, env: { ...env, ...extraEnv }, interactive });
  return { code, out: out.join(""), err: err.join("") };
}

test("work delegate: 터미널(interactive)이면 trigger human, 아니면 auto - auto 를 막는 사전 검사에 걸려 보류(종료 1)", async () => {
  const s = setup();
  gate.block = (r) => r.trigger === "auto";
  try {
    const piped = await orbit(s.home, false, {}, "work", "delegate", s.workId, "--json");
    assert.equal(piped.code, EXIT.notPass, piped.err);
    const pj = JSON.parse(piped.out) as { status: string; outcome: string; refs: Record<string, unknown> };
    assert.equal(pj.status, "held");
    assert.match(pj.outcome, /^admission:/, "사전 검사에서 막혔다(실제 무인 조건이 붙으면 그 코드)");
    assert.equal(pj.refs.trigger, "auto");

    const tty = await orbit(s.home, true, {}, "work", "delegate", s.workId, "--json");
    const tj = JSON.parse(tty.out) as { status: string; outcome: string; refs: Record<string, unknown> };
    assert.equal(tj.refs.trigger, "human");
    assert.notEqual(tj.outcome, "admission:TEST_GATE", "사람 명령은 auto 막음에 걸리지 않는다");
    assert.equal(tty.code, tj.status === "succeeded" ? EXIT.ok : EXIT.notPass);
  } finally {
    gate.block = null;
  }
});

test("reject: work delegate 에 id 가 없으면 사용법(64), 없는 이슈는 2", async () => {
  const s = setup();
  assert.equal((await orbit(s.home, true, {}, "work", "delegate")).code, EXIT.usage);
  assert.equal((await orbit(s.home, true, {}, "work", "delegate", "work-zzzzzz-00000000")).code, EXIT.refused);
  // 원래 work 하위 명령은 그대로 돈다
  assert.equal((await orbit(s.home, true, {}, "work", "list")).code, EXIT.ok);
  assert.equal((await orbit(s.home, true, {}, "work", "nope")).code, EXIT.usage);
});

test("reject: 터미널(TTY)처럼 보여도 모델·검사의 자식 프로세스(ORBIT_BRAIN·ORBIT_CHECK)가 친 명령은 auto - 무인 조건 자리에서 막힌다", async () => {
  gate.block = (r) => r.trigger === "auto";
  try {
    for (const marker of ["ORBIT_BRAIN", "ORBIT_CHECK"]) {
      const s = setup();
      const r = await orbit(s.home, true, { [marker]: "1" }, "work", "delegate", s.workId, "--json");
      assert.equal(r.code, EXIT.notPass, `${marker}: ${r.err}`);
      const j = JSON.parse(r.out) as { status: string; outcome: string; refs: Record<string, unknown> };
      assert.equal(j.refs.trigger, "auto", `${marker}: 모델이 사람(human)으로 위임을 시작했다`);
      assert.equal(j.status, "held", marker);
      assert.match(j.outcome, /^admission:/, marker);
    }
  } finally {
    gate.block = null;
  }
});

test("heartbeat tick(CLI): 적용된 착수 카드로 시작한 위임을 DB 를 닫기 전에 끝까지 기다린다 - run 이 '실행 중'·회수(orphaned)로 남지 않는다", async () => {
  const home = tmp("orbit-dlg-tick-home-");
  const app = openApp(home, { ...process.env, ORBIT_DEV: "1" });
  let workId: string;
  try {
    const owner = addPerson(app, { name: "주인" }, "test");
    const { dir } = initRepo(projectFiles(tapScript({ pass: 3 })));
    const p = addRepo(app, { repoDir: dir, actor: "test" });
    saveBrain(app, { name: "fake-edit", kind: "fake", permission: "workspace-write", timeoutSec: 30, inactivitySec: 30, options: { scenario: "edit" } }, "test");
    createAgent(app, { name: "tick-lead", projectId: p.id, role: "lead", brain: "fake-edit" }, "test");
    createBudget(app, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
    workId = createWork(app, { projectId: p.id, title: "틱으로 위임할 일" }, `person:${owner.id}`).id;
    const card = proposeDelegateStart(app, { workItemId: workId, actor: "test" });
    assert.ok(card.approval !== null, "착수 카드가 나오지 않았다");
    receiveApproval(app, { id: card.approval.id, answer: "approve", personId: owner.id, seenViewHash: card.approval.viewHash, channel: "web", identityVerified: true });
    applyApproval(app, card.approval.id, "test");
    // D-024 (2026-11-07 변경, #145): a start-card delegation's candidate check runs only with an applied
    // "unattended local execution" card (or an isolated executor) — without it the run is held (start-card-unattended.test.ts).
    const local = requestUnattendedLocal(app, p.id, true, "test");
    receiveApproval(app, { id: local.id, answer: "approve", personId: owner.id, seenViewHash: local.viewHash, channel: "web", identityVerified: true });
    applyApproval(app, local.id, "test");
  } finally {
    app.db.close();
  }
  const r = await orbit(home, true, {}, "heartbeat", "tick", "--json");
  assert.equal(r.code, EXIT.ok, r.err);
  const back = openApp(home, { ...process.env, ORBIT_DEV: "1" });
  try {
    const runs = listRuns(back).filter((x) => x.kind === "delegate");
    assert.equal(runs.length, 1, "틱이 위임을 시작하지 않았다");
    const run = runs[0] as (typeof runs)[number];
    assert.notEqual(run.status, "running", "CLI 가 위임이 끝나기 전에 DB 를 닫았다");
    assert.notEqual(run.outcome, "orphaned");
    assert.equal(run.status, "succeeded", `${run.status} ${run.outcome ?? ""} ${run.error ?? ""}`);
    assert.equal(getWork(back, workId).status, "in_review");
  } finally {
    back.db.close();
  }
});
