// #536-8 스킬 시험 · 채점 실행의 요약이 만들기 대화 글이 아니다(서버 - 새로 끝나는 run).
// 이미 저장된 옛 줄을 화면 표에서 같은 새 말로 바꾸는 쪽은 test/web/orb536-537-skills.test.ts 의 R08- 시험.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { saveBrain } from "../../src/brains/index.ts";
import { createBudget } from "../../src/budget/budget.ts";
import { type App } from "../../src/core/app.ts";
import { openDb } from "../../src/core/db.ts";
import { bootstrap } from "../../src/daemon/daemon.ts";
import { addPerson } from "../../src/org/projects.ts";
import { listRuns } from "../../src/org/runs.ts";
import { DRAFT_RUN_SUMMARY, buildTurn, stopDraftRuns, testDraft } from "../../src/skills/draft-runs.ts";
import { createDraft } from "../../src/skills/drafts.ts";
import { SKILL_RUN_SUMMARY, runLine } from "../../ui/src/lib/run-text.ts";
import { makeApp } from "../helpers/app.ts";
import { tmp } from "../runner/helpers.ts";
import { cleanup, trackDb } from "../web/helpers.ts";

after(async () => { await stopDraftRuns(); await cleanup(); });

const SKILL = "---\nname: summary-skill\ndescription: 시험 절차\n---\n1. 결과를 확인\n";
const cases = [{ id: 1, prompt: "첫 시험", expectations: ["contains answer"] }];
const answer = JSON.stringify({ reply: "초안을 만들었어요", draft: { files: [{ path: "SKILL.md", content: SKILL }] }, evals: cases });
const grade = JSON.stringify({ expectations: [{ text: "contains answer", passed: true, evidence: "answer" }] });

function brain(app: App, name: string, reply: string): void {
  saveBrain(app, { name, kind: "fake", permission: "workspace-write", timeoutSec: 20, inactivitySec: 10, options: { reply } }, "test");
}

test("R08- 서버: 스킬 시험 · 채점 실행 요약은 그 종류의 말이고 만들기 대화 글이 아니다 - 만들기 실행은 그대로", async () => {
  const app = makeApp({ home: tmp("orbit-orb536-"), db: trackDb(openDb(":memory:")), env: { PATH: process.env.PATH } });
  bootstrap(app);
  const owner = addPerson(app, { name: "주인" }, "test");
  createBudget(app, { scope: "global", metric: "runs", window: "month", unlimited: true }, "test");
  brain(app, "builder", answer); brain(app, "tester", "answer content"); brain(app, "grader", grade);
  const actor = `person:${owner.id}`;
  const draft = createDraft(app, { scope: "global", brain: "builder" }, actor);
  const built = await buildTurn(app, draft.id, "결과를 확인하는 스킬이 필요해요", actor);
  assert.equal(built.status, "done", built.reason ?? "");
  await testDraft(app, draft.id, actor, { testBrain: "tester", gradeBrain: "grader" });

  const done = (kind: string) => listRuns(app).filter((r) => r.kind === kind && r.status === "succeeded");
  for (const kind of ["skill-test", "skill-grade"] as const) {
    const runs = done(kind);
    assert.ok(runs.length > 0, `${kind} 실행이 끝나지 않았다`);
    for (const r of runs) {
      assert.equal(r.summary, DRAFT_RUN_SUMMARY[kind], kind);
      assert.doesNotMatch(r.summary, /만들기 대화/, `${kind} 줄에 만들기 대화 글이 붙었다`);
      // 화면 실행 줄(실행 기록 · 홈 · 이슈 기록)도 그 말 그대로
      assert.equal(runLine({ kind: r.kind, status: r.status, outcome: r.outcome, summary: r.summary, refs: {} }).text, DRAFT_RUN_SUMMARY[kind]);
    }
  }
  assert.match(DRAFT_RUN_SUMMARY["skill-test"], /^스킬 시험에서/);
  assert.match(DRAFT_RUN_SUMMARY["skill-grade"], /^스킬 채점에서/);
  const builds = done("skill-build");
  assert.ok(builds.length > 0);
  for (const r of builds) assert.equal(r.summary, "만들기 대화에서 모델 답을 받았어요 - 답은 시키는 말로 따르지 않고 초안 내용으로만 써요", "만들기 실행 요약은 그대로");
  // 화면 옛 줄 표의 새 말과 글자까지 같다 - 새 줄과 옛 줄이 같은 말로 보인다
  assert.equal(SKILL_RUN_SUMMARY["skill-test"], DRAFT_RUN_SUMMARY["skill-test"]);
  assert.equal(SKILL_RUN_SUMMARY["skill-grade"], DRAFT_RUN_SUMMARY["skill-grade"]);
});
