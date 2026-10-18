import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { after, test } from "node:test";
import { CODEX_WEAK_ISOLATION } from "../../src/brains/types.ts";
import { createBudget } from "../../src/budget/budget.ts";
import { doctorReport } from "../../src/cli/doctor.ts";
import { reconcile } from "../../src/heartbeat/index.ts";
import { addPerson, addRepo } from "../../src/org/projects.ts";
import { listRuns, type Run } from "../../src/org/runs.ts";
import { commonDir } from "../../src/runner/git.ts";
import { loadReviews, storeFor } from "../../src/runner/store.ts";
import { reviewAsRun } from "../../src/web/gitcards.ts";
import { unattendedCard, world } from "../heartbeat/helpers.ts";
import { cardScenario } from "../runner/helpers.ts";
import { writeCodexReview } from "../runner/codex-review-fixture.ts";
import { cleanup, client, login, memApp, serve } from "./helpers.ts";

after(cleanup);

test("ORB89 r3: 사람 리뷰 API 의 run·저장 리뷰에 실행 당시 경고를 남기고 기본 프로필이면 경고가 없다", async () => {
  for (const weak of [true, false]) {
    const s = await cardScenario({ check: "none", review: "none" });
    const app = memApp({ home: s.home }), owner = addPerson(app, { name: "주인" }, "test");
    createBudget(app, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
    const project = addRepo(app, { repoDir: s.dir, actor: "test" });
    writeCodexReview(s.home, weak, weak);
    const ws = await serve(app), c = client(ws, await login(app, ws, owner.id));
    const res = await c.post(`/api/projects/${project.id}/repos/${project.repos[0]!.rootCommit}/review`, { agent: "codex", base: s.base, head: s.head });
    assert.equal(res.status, 200, res.text);
    const result = res.json as { runId: string; reviewId: string };
    const run = ((await c.get(`/api/runs/${result.runId}`)).json as { run: Run }).run;
    assert.equal(run.kind, "review");
    assert.deepEqual(run.refs.reviewIds, [result.reviewId]);
    assert.equal(run.refs.reviewWindowsSandbox, weak ? "unelevated" : undefined);
    assert.equal(run.refs.reviewIsolationWarning, weak ? CODEX_WEAK_ISOLATION : undefined);
    const saved = loadReviews(storeFor(commonDir(s.dir)));
    assert.deepEqual(saved.invalid, []);
    const review = saved.reviews.find((r) => r.id === result.reviewId);
    assert.ok(review);
    assert.equal(Object.hasOwn(review, "execution"), false);
  }
});

test("ORB89 r3: 하트비트 감시의 리뷰 run 은 wake 연결과 리뷰 경고를 끝까지 보존한다", async () => {
  const w = world({ agent: { reviewBrain: "codex" } });
  writeCodexReview(w.home);
  unattendedCard(w);
  await reconcile(w.app);
  w.commit();
  await reconcile(w.app);
  const runs = listRuns(w.app, { projectId: w.project.id }), run = runs.find((r) => r.kind === "review");
  assert.ok(run);
  assert.equal(run.refs.reviewWindowsSandbox, "unelevated");
  assert.equal(run.refs.reviewIsolationWarning, CODEX_WEAK_ISOLATION);
  assert.ok(run.refs.wakeId && run.refs.watchRunId);
  assert.equal(run.refs.usageComplete, true);
});

test("ORB89 r3: doctor 의 리뷰 에이전트 줄은 unelevated 일 때만 격리 약함 warn 이다", async () => {
  const app = memApp();
  for (const weak of [true, false]) {
    writeCodexReview(app.home, weak);
    const row = (await doctorReport(app, app.home, process.env)).items.find((r) => r.section === "리뷰 에이전트" && r.name === "codex");
    assert.ok(row);
    assert.equal(row.detail.includes(CODEX_WEAK_ISOLATION), weak);
    assert.equal(row.level, weak ? "warn" : "ok");
  }
});

test("ORB89 r3: 리뷰 기록 저장이 실패해도 실제 호출 전에 남긴 run 경고는 사라지지 않는다", async () => {
  const s = await cardScenario({ check: "none", review: "none" });
  const app = memApp({ home: s.home });
  createBudget(app, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
  const project = addRepo(app, { repoDir: s.dir, actor: "test" });
  writeCodexReview(s.home);
  const store = storeFor(commonDir(s.dir));
  mkdirSync(store.dir, { recursive: true });
  writeFileSync(store.reviews, "not a directory");
  await assert.rejects(reviewAsRun(app, s.dir, "test", { trigger: "human", projectId: project.id, agent: "codex", base: s.base, head: s.head }));
  const run = listRuns(app, { projectId: project.id }).find((r) => r.kind === "review");
  assert.equal(run?.outcome, "review-error");
  assert.equal(run?.refs.reviewIsolationWarning, CODEX_WEAK_ISOLATION);
});
