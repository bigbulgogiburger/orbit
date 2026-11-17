// ORB-91: 리뷰 기록의 실패·중단은 감싼 run 에도 실패로 남는다. 원장·기억·카드·머지 판정까지 같은 실제 기록을 읽는다.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import test, { after } from "node:test";
import { createBudget, deleteBudget } from "../../src/budget/budget.ts";
import { costOfRun, listCosts } from "../../src/budget/ledger.ts";
import { admit } from "../../src/core/hooks.ts";
import { searchMemory } from "../../src/memory/memory.ts";
import { mergeGate } from "../../src/merge/gate.ts";
import { addPerson, addRepo } from "../../src/org/projects.ts";
import { getRun, listRuns, type Run } from "../../src/org/runs.ts";
import { readContext } from "../../src/runner/context.ts";
import { git } from "../../src/runner/git.ts";
import { loadReviews } from "../../src/runner/store.ts";
import { cardState, checkNow, reviewAsRun } from "../../src/web/gitcards.ts";
import { claudeOut, codexOut, commit, initRepo, projectFiles, tapScript, writeAgents, writeStructuredAgent } from "../runner/helpers.ts";
import { cleanup, client, login, memApp, serve } from "./helpers.ts";

after(cleanup);

function world() {
  const { dir, head: base } = initRepo(projectFiles(tapScript({ pass: 3 })));
  git(dir, ["checkout", "-q", "-b", "feat"]);
  const head = commit(dir, { "change.txt": "change\n" });
  const app = memApp();
  const owner = addPerson(app, { name: "주인" }, "test");
  const project = addRepo(app, { repoDir: dir, actor: "test" });
  const budget = createBudget(app, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
  const review = (agent?: string) => reviewAsRun(app, dir, "test", { agent, base, head, trigger: "human", projectId: project.id, refs: { probe: "ORB-91" } });
  const stored = async () => {
    const c = (await readContext({ repoDir: dir, home: app.home, base, head }));
    assert.ok(c.ok);
    return loadReviews(c.ctx.store).reviews[0]!;
  };
  const costs = () => listCosts(app, { projectId: project.id, from: "2000-01-01", to: "2100-01-01" });
  return { app, owner, project, dir, base, head, budget, review, stored, costs };
}

for (const [mode, status] of [["exit3", "failed"], ["prose", "failed"], ["hang", "aborted"]] as const) {
  test(`reject: ORB-91 ${status}(${mode}) 리뷰는 run·목록·메모리에서도 실패 - 원장은 한 번, 사용량은 모름`, async () => {
    const w = world();
    writeAgents(w.app.home, mode, { timeoutSec: 10 });
    const r = await w.review();
    const review = await w.stored();
    assert.equal(review.status, status, "실제로 에이전트가 실패·중단했는가");
    assert.ok(r.runId);
    const run = getRun(w.app, r.runId);
    assert.deepEqual([run.status, run.outcome], ["failed", "FAILED"]);
    assert.equal(run.error, review.notRunReason?.slice(0, 300));
    assert.equal(run.summary, "AI 리뷰 실패");
    assert.deepEqual(run.refs.reviewIds, [review.id]);
    assert.equal(run.refs.probe, "ORB-91");
    assert.equal(run.refs.usageComplete, false);
    assert.deepEqual([run.usage, run.costUsd, run.costStatus], [null, null, "unpriced"]);
    assert.deepEqual(listRuns(w.app, { status: "failed", kind: "review" }).map((x) => x.id), [run.id]);
    const memories = searchMemory(w.app, { projectId: w.project.id, q: "", limit: 50 }).results.filter((m) => m.ref === run.id);
    assert.ok(memories.some((m) => m.kind === "run" && m.title.includes("실패")));
    assert.ok(memories.some((m) => m.kind === "failure" && m.body.includes(run.error!)));
    assert.deepEqual([w.costs().events.length, w.costs().totals.runs, w.costs().totals.unknownUsage], [1, 1, 1]);
    assert.deepEqual([costOfRun(w.app, run.id)?.usageKnown, costOfRun(w.app, run.id)?.inTok], [false, null]);
    const tokens = createBudget(w.app, { scope: "global", metric: "tokens", window: "day", limit: 1_000_000 }, "test");
    const adm = admit(w.app, { kind: "review", trigger: "human", projectId: w.project.id, agentId: null });
    assert.equal(adm.ok, false);
    assert.equal(adm.ok ? "" : adm.code, "BUDGET_UNKNOWN_USAGE");
    deleteBudget(w.app, tokens.id, "test");
    deleteBudget(w.app, w.budget.id, "test");
    createBudget(w.app, { scope: "global", metric: "runs", window: "day", limit: 1 }, "test");
    const next = await w.review();
    assert.equal(next.outcome, "held", "실패 run 이 runs 한도에서 빠졌다");
    assert.equal(listRuns(w.app, { kind: "review" }).length, 1);
  });
}

test("reject: ORB-91 실패해도 구조화 출력의 usage·costUsd·costStatus·usageComplete 를 보존한다", async () => {
  const w = world();
  writeStructuredAgent(w.app.home, "claude-json", claudeOut({ subtype: "error_during_execution", is_error: true }));
  const r = await w.review();
  assert.ok(r.runId);
  const run = getRun(w.app, r.runId);
  assert.equal(run.status, "failed");
  assert.deepEqual(run.usage, { in: 4, out: 992, cacheRead: 52505, cacheWrite: 31796 });
  assert.deepEqual([run.costUsd, run.costStatus, run.refs.usageComplete], [0.28472499999999995, "estimated", true]);
  assert.equal(costOfRun(w.app, run.id)?.usd, run.costUsd, "개별 원장 줄은 원래 금액 그대로");
  assert.deepEqual([w.costs().totals.runs, w.costs().totals.unknownUsage, w.costs().totals.usd], [1, 0, 0.284725], "합계는 기존 원장 규칙대로 소수 여섯 자리");
  createBudget(w.app, { scope: "global", metric: "tokens", window: "day", limit: 1_000_000 }, "test");
  assert.equal(admit(w.app, { kind: "review", trigger: "human", projectId: w.project.id, agentId: null }).ok, true);
});

test("reject: ORB-91 실패 이유는 리뷰 기록에서 이미 가린 글을 가져와 300자로 자른다", async () => {
  const w = world();
  const tokenShape = `ghp_${"x".repeat(20)}`; // 실제 자격 정보가 아닌 가림 시험용 글자.
  writeStructuredAgent(w.app.home, "codex-jsonl", `${codexOut()}${JSON.stringify({ type: "error", message: `${tokenShape} ${"설명".repeat(200)}` })}\n`);
  const r = await w.review();
  assert.ok(r.runId);
  const run = getRun(w.app, r.runId);
  const reason = (await w.stored()).notRunReason!;
  assert.equal(run.status, "failed");
  assert.ok(reason.length > 300);
  assert.equal(reason.includes(tokenShape), false);
  assert.equal(run.error, reason.slice(0, 300));
  assert.equal(run.error?.length, 300);
});

test("reject: ORB-91 사람 리뷰 API 와 실행 목록은 실패, 카드·머지 게이트는 여전히 HOLD AI_REVIEW_FAILED", async () => {
  const w = world();
  writeAgents(w.app.home, "prose");
  await checkNow(w.app, w.dir, "test", { base: w.base, head: w.head });
  const ws = await serve(w.app);
  const api = client(ws, await login(w.app, ws, w.owner.id));
  const root = w.project.repos[0]!.rootCommit;
  const r = await api.post(`/api/projects/${w.project.id}/repos/${root}/review`, { agent: "fake", base: w.base, head: w.head });
  assert.equal(r.status, 200, r.text);
  const result = r.json as { runId: string; state: string };
  assert.equal(result.state, "FAILED");
  const rows = (await api.get(`/api/runs?projectId=${w.project.id}`)).json as { runs: Run[] };
  assert.ok(rows.runs.some((x) => x.id === result.runId && x.status === "failed"));
  const card = (await cardState(w.app, w.dir, w.head, w.base));
  assert.equal(card.view?.ai.state, "FAILED");
  assert.equal(card.view?.recommend.answer, "hold");
  const gate = (await mergeGate(w.app, { projectId: w.project.id, path: w.dir, base: w.base, head: w.head }));
  assert.equal(gate.verdict, "HOLD");
  assert.ok(gate.reasons.includes("AI_REVIEW_FAILED"), JSON.stringify(gate));
});

for (const mode of ["clean", "findings"]) {
  test(`ORB-91 대조: 성공한 리뷰(${mode})는 기존 성공 run 을 유지한다`, async () => {
    const w = world();
    writeAgents(w.app.home, mode);
    const r = await w.review();
    assert.ok(r.runId);
    const run = getRun(w.app, r.runId);
    assert.deepEqual([run.status, run.summary, run.error], ["succeeded", "AI 리뷰", null]);
    assert.equal(run.outcome, mode === "clean" ? "NO_FINDINGS" : "FINDINGS");
  });
}

test("ORB-91 대조: 거절·미실행은 held 두 종류와 예산 미사용을 유지한다", async () => {
  const w = world();
  writeAgents(w.app.home, "clean");
  const refused = await w.review("missing");
  assert.ok(refused.runId);
  assert.deepEqual([getRun(w.app, refused.runId).status, getRun(w.app, refused.runId).outcome], ["held", "review-refused"]);
  writeAgents(w.app.home, "clean", { cli: "orbit91-no-such-cli" });
  const notRun = await w.review();
  assert.ok(notRun.runId);
  assert.deepEqual([getRun(w.app, notRun.runId).status, getRun(w.app, notRun.runId).outcome], ["held", "review-not-run"]);
  assert.equal(w.costs().totals.runs, 0);
  assert.ok(w.costs().events.every((x) => x.status === "none" && x.usageKnown));
});

test("ORB-91 대조: 기록 저장 예외는 기존 review-error 로 닫고 다시 던진다", async () => {
  const w = world();
  writeAgents(w.app.home, "clean");
  const c = (await readContext({ repoDir: w.dir, home: w.app.home, base: w.base, head: w.head }));
  assert.ok(c.ok);
  mkdirSync(dirname(c.ctx.store.logs), { recursive: true });
  writeFileSync(c.ctx.store.logs, "not a directory");
  await assert.rejects(w.review());
  const run = listRuns(w.app, { kind: "review" })[0]!;
  assert.deepEqual([run.status, run.outcome, run.summary], ["failed", "review-error", "AI 리뷰 중 오류"]);
});
