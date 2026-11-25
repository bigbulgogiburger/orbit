// 위임 무결성 반례(리뷰 뒤 더함) - 후보는 "Orbit 이 base 바로 위에 만든 커밋 하나" 여야 하고, 본 것과 다른 일을 맡기지 않는다.
// 막혀야 하는 것(reject:):
//  · 두뇌가 스스로 git 커밋으로 HEAD 를 옮긴 작업공간 - 그 위에 Orbit 이 커밋하면 후보 이력에 두뇌가 내 git 신원으로 만든 커밋이 섞인다.
//  · 덩어리 밖 확인과 run 자리 잡기 사이에 일감 version·담당 에이전트 설정이 바뀜(다른 프로세스·입장 검사) - run 을 남기지 않고 거절.
// 이 파일은 시험용 두뇌(fake) 어댑터를 감싸므로 다른 시험 파일과 프로세스를 나눠 돈다(node --test 는 파일마다 따로 돈다).
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { adapterOf, registerAdapter } from "../../src/brains/index.ts";
import { OrbitError } from "../../src/core/errors.ts";
import { beginDelegate, delegate } from "../../src/delegate/index.ts";
import { listRuns } from "../../src/org/runs.ts";
import { getWork } from "../../src/org/work.ts";
import { commonDir, git } from "../../src/runner/git.ts";
import { loadReceipts, storeFor } from "../../src/runner/store.ts";
import { cleanup, fakeBrain, gate, leftoverWorktrees, refOf, runOf, stubAdmissions, world } from "./helpers.ts";

stubAdmissions();
after(cleanup);

// options.thenCommit 이면: 원래 fake 두뇌(edit)를 돌린 뒤 작업공간에서 스스로 git commit 하고, 커밋하지 않은 변경도 하나 남긴다.
const fake = adapterOf("fake");
assert.ok(fake !== undefined);
registerAdapter({
  ...fake,
  async run(p, task, env) {
    const r = await fake.run(p, task, env);
    if (p.options.thenCommit === true && r.outcome === "completed") {
      git(task.cwd, ["add", "-A"]);
      git(task.cwd, ["commit", "-q", "-m", "brain made this"], { configs: ["user.name=Brain", "user.email=brain@example.invalid", "commit.gpgsign=false"] });
      writeFileSync(join(task.cwd, "LEFT.md"), "커밋하지 않은 변경\n");
    }
    return r;
  },
});

const human = (workItemId: string) => ({ workItemId, actor: "person:test", trigger: "human" as const });

test("대조: 같은 감싼 모델이 커밋하지 않으면(edit) 후보가 생긴다 - 감싸기가 시험 결과를 바꾸지 않는다", async () => {
  const w = world();
  const r = await delegate(w.app, human(w.work.id));
  assert.equal(r.status, "succeeded", `${r.outcome} ${r.hold ?? ""}`);
  const commit = String(runOf(w.app, r.runId).refs.commit);
  assert.equal(git(w.dir, ["rev-list", "--parents", "-n", "1", commit]).trim(), `${commit} ${w.base}`, "후보의 부모는 base 하나");
});

test("reject: 모델이 스스로 커밋해 HEAD 를 옮겼다 - 보류(brain-git)·막힘, 후보 ref·검사 기록 없음, 작업공간 치움", async () => {
  const w = world();
  w.app.db.prepare("UPDATE agents SET brain = ? WHERE id = ?").run(fakeBrain(w.app, "fake-commit", "edit", { thenCommit: true }), w.agent.id);
  const r = await delegate(w.app, human(w.work.id));
  assert.equal(r.status, "held");
  assert.equal(r.outcome, "brain-git");
  assert.match(String(r.hold), /HEAD/);
  assert.equal(getWork(w.app, w.work.id).status, "blocked");
  const run = runOf(w.app, r.runId);
  assert.equal(run.refs.commit, undefined);
  assert.equal(run.refs.receiptIds, undefined);
  assert.equal(refOf(w.dir, `refs/heads/orbit/${w.work.id}`), null, "모델 커밋이 섞인 후보를 ref 로 남겼다");
  assert.deepEqual(loadReceipts(storeFor(commonDir(w.dir))).receipts, []);
  assert.deepEqual(leftoverWorktrees(w), []);
});

test("reject: 확인 뒤 run 자리 잡기 덩어리 안에서 이슈 version·에이전트 설정이 바뀌었으면 거절하고 run·체크아웃을 남기지 않는다", async () => {
  const cases: [string, (w: ReturnType<typeof world>) => void][] = [
    ["이슈 version", (w) => void w.app.db.prepare("UPDATE work_items SET version = version + 1 WHERE id = ?").run(w.work.id)],
    ["에이전트 설정", (w) => void w.app.db.prepare("UPDATE agents SET version = version + 1 WHERE id = ?").run(w.agent.id)],
  ];
  for (const [what, change] of cases) {
    const w = world();
    // 입장 검사 자리에서 바꾼다 - 덩어리 밖 확인은 이미 지난 뒤다(다른 프로세스가 그 사이 고친 것과 같다).
    gate.block = (q) => {
      if (q.kind === "delegate") change(w);
      return false;
    };
    try {
      await assert.rejects(async () => (await beginDelegate(w.app, human(w.work.id))), (e: unknown) => e instanceof OrbitError && e.code === "CONFLICT", what);
    } finally {
      gate.block = null;
    }
    assert.equal(listRuns(w.app).filter((r) => r.kind === "delegate").length, 0, `${what}: run 을 남겼다`);
    const wi = getWork(w.app, w.work.id);
    assert.equal(wi.status, "todo", what);
    assert.equal(wi.checkoutRunId, null, what);
  }
});
