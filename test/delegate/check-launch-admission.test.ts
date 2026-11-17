// ORB-145 리뷰 회귀 — 비동기 준비 뒤 실제 검사 명령을 띄우는 순간에도 같은 입장 조건을 본다.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after, afterEach } from "node:test";
import { type Approval, applyApproval, receiveApproval } from "../../src/approvals/approvals.ts";
import { requestUnattendedLocal } from "../../src/approvals/kinds.ts";
import { listAudit } from "../../src/core/audit.ts";
import { type CheckWrap, admit, registerCheckWrapper } from "../../src/core/hooks.ts";
import { beginDelegate, delegationDone, proposeDelegateStart, startQueued } from "../../src/delegate/index.ts";
import { createLocation, setProjectLocation } from "../../src/exec/store.ts";
import { setEstop } from "../../src/heartbeat/index.ts";
import { listNotifications } from "../../src/notify/notify.ts";
import { getProject, setUnattendedLocal } from "../../src/org/projects.ts";
import { getRun } from "../../src/org/runs.ts";
import { getWork } from "../../src/org/work.ts";
import { commonDir, git } from "../../src/runner/git.ts";
import { runCommand } from "../../src/runner/proc.ts";
import { childEnv } from "../../src/runner/secrets.ts";
import { loadReceipts, storeFor } from "../../src/runner/store.ts";
import { commit, tapScript } from "../runner/helpers.ts";
import { cleanup, fakeBrain, leftoverWorktrees, refOf, stubAdmissions, world, type World } from "./helpers.ts";

// 실제 ESTOP·무인 조건 게이트는 heartbeat 가 등록한다. 나머지 필수 검사만 대역으로 채운다.
stubAdmissions();
let wrap: CheckWrap | undefined;
let afterPick: (() => void) | undefined;
registerCheckWrapper(() => {
  // 선택하는 동기 tx 가 끝난 뒤 실행 조건을 바꾼다. local 감싸개는 undefined 그대로다.
  if (afterPick !== undefined) queueMicrotask(afterPick);
  return wrap;
});
afterEach(() => { wrap = undefined; afterPick = undefined; });
after(cleanup);

function approve(w: World, a: Approval): void {
  receiveApproval(w.app, { id: a.id, answer: "approve", personId: w.owner.id, seenViewHash: a.viewHash, channel: "web", identityVerified: true });
  applyApproval(w.app, a.id, "test");
}

for (const during of ["openBox", "assign"] as const) {
  test(`ORB-145 check-launch-local: ${during} 중 ESTOP - 명령 실행 없이 준비한 상자 정리`, { skip: process.platform !== "win32" }, async () => {
    const w = world();
    setUnattendedLocal(w.app, w.project.id, true, "test");
    const marker = join(w.home, "local-launches");
    writeFileSync(join(w.home, "launch.cjs"), `require('node:fs').appendFileSync(${JSON.stringify(marker)}, 'launch\\n');`);
    const stop = () => setEstop(w.app, { on: true, by: "person:test" });
    const denied = new Error("ESTOP 직전 입장 거절");
    let closed = 0;
    let assigned = 0;
    const box = {
      assign: async () => { assigned++; stop(); return "시험: 실제 상자 배정은 생략"; },
      count: async () => 0,
      kill: async () => false,
      settle: async () => true,
      close: async () => { closed++; return true; },
      abandon: async () => {},
    };
    await assert.rejects(runCommand("node launch.cjs", w.home, childEnv(w.app.env), 10, 1024, {
      openBox: async () => {
        if (during === "openBox") stop();
        return box;
      },
      beforeLaunch: () => {
        const a = admit(w.app, { kind: "delegate", trigger: "human", stage: "check", startCard: true, agentId: w.agent.id, projectId: w.project.id });
        if (!a.ok) { assert.equal(a.code, "ESTOP"); throw denied; }
      },
    }), (e) => e === denied);
    assert.equal(existsSync(marker), false, "작업 개체 준비 중 ESTOP 이 켜졌는데 명령이 실행됐다");
    assert.equal(assigned, during === "assign" ? 1 : 0);
    assert.equal(closed, 1, "준비한 상자를 닫지 않았다");
  });
}

for (const during of ["prepare", "wrap", "permission", "allowed"] as const) {
  test(`ORB-145 check-launch: ${during} - 준비 뒤 입장 재확인과 장소 정리`, async () => {
    const w = world();
    const brain = fakeBrain(w.app, "edit", "edit");
    w.app.db.prepare("UPDATE agents SET brain = ? WHERE id = ?").run(brain, w.agent.id);
    approve(w, requestUnattendedLocal(w.app, w.project.id, true, "test"));
    const a = proposeDelegateStart(w.app, { workItemId: w.work.id, actor: "test" }).approval as Approval;
    approve(w, a);
    const marker = join(w.home, "check-launches");
    const script = tapScript({ pass: 3 }, 0, `import { appendFileSync } from 'node:fs'; appendFileSync(${JSON.stringify(marker)}, 'launch\\n');`);
    let prepared = 0;
    let wrapped = 0;
    let cleaned = 0;
    let checkWorktree: string | undefined;
    wrap = Object.assign(async ({ cwd }: { run: string; cwd: string }) => {
      wrapped++;
      checkWorktree = cwd;
      if (during === "wrap") setEstop(w.app, { on: true, by: "person:test" });
      return { cli: process.execPath, args: ["--input-type=module", "-e", script], after: async () => { cleaned++; return null; } };
    }, { prepare: async () => {
      prepared++;
      if (during === "prepare") setEstop(w.app, { on: true, by: "person:test" });
      if (during === "permission") setUnattendedLocal(w.app, w.project.id, false, "test");
    } });

    const out = (await startQueued(w.app));
    assert.equal(out.started.length, 1);
    await delegationDone(out.started[0]!);
    const r = getRun(w.app, out.started[0]!);
    const launches = existsSync(marker) ? readFileSync(marker, "utf8").trim().split("\n").length : 0;
    assert.equal(prepared, 1, "준비 단계 주입점에 도달하지 않았다");
    assert.equal(wrapped, 1, "검사 러너의 비동기 준비에 도달하지 않았다");
    assert.equal(cleaned, 1, "막힌 검사도 준비한 장소를 정리해야 한다");
    assert.ok(checkWorktree !== undefined);
    assert.equal(existsSync(checkWorktree), false, "검사 임시 작업공간이 남았다");
    assert.deepEqual(leftoverWorktrees(w), []);
    assert.equal(refOf(w.dir, `refs/heads/orbit/${w.work.id}`), r.refs.commit);
    assert.equal(git(w.dir, ["worktree", "list", "--porcelain"]).match(/^worktree /gm)?.length, 1, "임시 git worktree 등록이 남았다");
    assert.equal(r.refs.approvalId, a.id);
    if (during === "allowed") {
      assert.equal(launches, 1, "열린 입장에서는 검사 명령이 한 번 실행돼야 한다");
      assert.deepEqual([r.status, r.outcome], ["succeeded", "candidate"], String(r.error));
      assert.equal(loadReceipts(storeFor(commonDir(w.dir))).receipts.length, 1);
      return;
    }
    assert.equal(launches, 0, "준비 중 입장이 막혔는데 검사 자식 프로세스가 실행됐다");
    const code = during === "permission" ? "no_isolated_executor" : "ESTOP";
    assert.deepEqual([r.status, r.outcome], ["held", `admission:${code}`]);
    assert.match(String(r.error), new RegExp(code));
    assert.equal(r.refs.receiptIds, undefined);
    assert.deepEqual(loadReceipts(storeFor(commonDir(w.dir))), { receipts: [], invalid: [] });
    assert.equal(getWork(w.app, w.work.id).status, "blocked");
    assert.equal(listAudit(w.app, { subject: r.id }).some((e) => e.action === "delegate.check"), false);
    assert.equal(listNotifications(w.app, {}).filter((n) => n.dedupeKey === `delegate:${r.id}` && n.kind === "delegate.held").length, 1);
  });
}

for (const trigger of ["human", "auto"] as const) {
  for (const from of ["local", "docker-check"] as const) {
    const to = from === "local" ? "docker-check" : "local";
    test(`ORB-145 check-location-bind: ${trigger} ${from}->${to} - 고른 장소가 바뀌면 검사하지 않는다`, async () => {
      const w = world();
      const brain = fakeBrain(w.app, "edit", "edit");
      w.app.db.prepare("UPDATE agents SET brain = ? WHERE id = ?").run(brain, w.agent.id);
      const marker = join(w.home, "location-check-launches");
      const script = tapScript({ pass: 3 }, 0, `import { appendFileSync } from 'node:fs'; appendFileSync(${JSON.stringify(marker)}, 'launch\\n');`);
      commit(w.dir, { "tap.mjs": script });
      createLocation(w.app, { kind: "docker", name: "docker-check", config: { image: "node:22" } }, "test");
      setProjectLocation(w.app, w.project.id, from, "test");
      approve(w, requestUnattendedLocal(w.app, w.project.id, true, "test"));
      if (trigger === "human") approve(w, proposeDelegateStart(w.app, { workItemId: w.work.id, actor: "test" }).approval as Approval);
      let wrapped = 0;
      let cleaned = 0;
      let picked = 0;
      wrap = from === "local" ? undefined : async () => {
        wrapped++;
        return { cli: process.execPath, args: ["--input-type=module", "-e", script], after: async () => { cleaned++; return null; } };
      };
      afterPick = () => {
        picked++;
        assert.equal(getProject(w.app, w.project.id).execLocation, from);
        setProjectLocation(w.app, w.project.id, to, "test");
        // local 감싸개(undefined)를 고른 뒤 격리 장소로 바꾸고 적용된 로컬 허용을 철회하는 리뷰 재현.
        if (from === "local") approve(w, requestUnattendedLocal(w.app, w.project.id, false, "test"));
      };
      const id = trigger === "human"
        ? (await startQueued(w.app)).started[0]
        : (await beginDelegate(w.app, { workItemId: w.work.id, actor: "test", trigger, reason: "장소 변경 회귀" })).runId;
      assert.ok(id !== undefined);
      await delegationDone(id);
      const r = getRun(w.app, id);
      const launches = existsSync(marker) ? readFileSync(marker, "utf8").trim().split("\n").length : 0;
      assert.equal(picked, 1, "감싸개 선택 뒤 변경 주입점에 도달하지 않았다");
      assert.equal(getProject(w.app, w.project.id).execLocation, to);
      assert.equal(getProject(w.app, w.project.id).allowUnattendedLocal, from !== "local");
      assert.equal(launches, 0, "고른 실행 환경이 바뀌었는데 후보 검사 프로세스가 실행됐다");
      assert.deepEqual([r.status, r.outcome], ["held", "admission:EXEC_LOCATION_CHANGED"], String(r.error));
      assert.match(String(r.error), new RegExp(`${from} → ${to}`));
      assert.equal(r.refs.receiptIds, undefined);
      assert.deepEqual(loadReceipts(storeFor(commonDir(w.dir))), { receipts: [], invalid: [] });
      assert.equal(getWork(w.app, w.work.id).status, "blocked");
      assert.equal(listNotifications(w.app, {}).filter((n) => n.dedupeKey === `delegate:${r.id}` && n.kind === "delegate.held").length, 1);
      assert.equal(wrapped, from === "local" ? 0 : 1);
      assert.equal(cleaned, wrapped);
      assert.deepEqual(leftoverWorktrees(w), []);
      assert.equal(git(w.dir, ["worktree", "list", "--porcelain"]).match(/^worktree /gm)?.length, 1);
      assert.equal(refOf(w.dir, `refs/heads/orbit/${w.work.id}`), r.refs.commit);
    });
  }
}
