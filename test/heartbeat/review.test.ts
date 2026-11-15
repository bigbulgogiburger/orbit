// 자동 리뷰 입장 검사 — 하트비트가 새 변경을 검사한 뒤 부르는 AI 리뷰(reviewNow)는 두뇌를 부르는 일이라
// 입장 검사(review: ESTOP·예산)를 따로 거친다. 예산이 막으면(예산 미설정 등) 리뷰하지 않고 이유를 run 요약에 남긴다.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { createBudget, deleteBudget } from "../../src/budget/budget.ts";
import { costOfRun } from "../../src/budget/ledger.ts";
import { listAudit } from "../../src/core/audit.ts";
import { inTx } from "../../src/core/db.ts";
import { REQUIRED_ADMISSIONS, hasAdmission, registerAdmission } from "../../src/core/hooks.ts";
import { listWakes, reconcile } from "../../src/heartbeat/index.ts";
import { getRun, listRuns } from "../../src/org/runs.ts";
import { writeAgents } from "../runner/helpers.ts";
import { cleanup, clock } from "../web/helpers.ts";
import { unattendedCard, world } from "./helpers.ts";

// 예산 검사는 진짜(ORB-29)를 쓴다 — world() 의 무제한 전체 예산을 지우면 BUDGET_UNSET 으로 막히고, 다시 만들면 풀린다.
assert.equal(hasAdmission("budget"), true, "통합본에는 예산 입장 검사가 등록돼 있어야 한다");
for (const n of new Set(Object.values(REQUIRED_ADMISSIONS).flat())) if (!hasAdmission(n)) registerAdmission(n, () => ({ ok: true }));

after(cleanup);

// 리뷰 입장 검사가 어디서 도는지 엿보는 문 — 막지 않는다(늘 통과).
const probe: { inTx: boolean[] } = { inTx: [] };
registerAdmission("review-tx-probe", (app, r) => {
  if (r.kind === "review") probe.inTx.push(inTx(app.db));
  return { ok: true };
});

test("reject: 자동 리뷰는 입장 검사(review)를 거친다 — 예산이 막으면 리뷰하지 않고 이유를 남기며, 검사 영수증·카드는 그대로 — 풀리면 리뷰가 돈다", async () => {
  const w = world({ agent: { reviewBrain: "fake" }, reviewProfile: (home) => writeAgents(home, "clean") });
  unattendedCard(w);
  await reconcile(w.app);

  deleteBudget(w.app, w.budgetId, "test");
  w.commit();
  const r1 = await reconcile(w.app);
  assert.deepEqual(r1.results.map((x) => [x.work, x.status, x.reason]), [["watch", "done", "PASS"]], JSON.stringify(r1));
  const watchRuns = () => listRuns(w.app, { projectId: w.project.id }).filter((r) => r.kind === "watch");
  const [blocked] = watchRuns();
  assert.deepEqual(blocked?.refs.reviewIds, [], "예산이 막았는데 리뷰를 돌렸다");
  assert.equal(blocked?.refs.receiptIds?.length, 1, "검사 영수증이 없다");
  assert.equal(blocked?.refs.cardIds?.length, 1, "결정 카드가 없다");
  assert.match(blocked?.summary ?? "", /리뷰 입장 검사에서 막혀 리뷰를 건너뜀\(BUDGET_UNSET\)/);
  assert.equal(listAudit(w.app, {}).some((e) => e.action === "review.run"), false, "막혔는데 리뷰 기록이 있다");

  createBudget(w.app, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
  w.commit();
  await reconcile(w.app);
  const [reviewed] = watchRuns();
  assert.notEqual(reviewed?.id, blocked?.id);
  assert.equal(reviewed?.refs.reviewIds?.length, 1, `입장 검사를 통과했는데 리뷰가 없다: ${reviewed?.summary}`);
});

test("reject: 자동 리뷰는 run(kind review) 하나로 예산 원장에 잡힌다 — runs/day 한도 1 이면 다음 변경의 리뷰는 막히고 리뷰 run 이 늘지 않는다(Codex r1)", async () => {
  const w = world({ agent: { reviewBrain: "fake" }, reviewProfile: (home) => writeAgents(home, "clean") });
  unattendedCard(w);
  await reconcile(w.app);
  deleteBudget(w.app, w.budgetId, "test");
  createBudget(w.app, { scope: "global", metric: "runs", window: "day", limit: 1 }, "test");
  const runsOf = (kind: string) => listRuns(w.app, { projectId: w.project.id }).filter((r) => r.kind === kind);

  w.commit();
  await reconcile(w.app);
  const [rv] = runsOf("review");
  assert.equal(runsOf("review").length, 1, "자동 리뷰가 자기 run 을 남기지 않았다(예산 원장 밖)");
  assert.equal(rv?.status, "succeeded");
  assert.equal(rv?.refs.reviewIds?.length, 1);
  assert.equal(runsOf("watch")[0]?.refs.reviewIds?.length, 1);

  w.commit();
  await reconcile(w.app);
  assert.equal(runsOf("review").length, 1, "runs 한도 1 인데 두 번째 리뷰를 돌렸다");
  assert.match(runsOf("watch")[0]?.summary ?? "", /리뷰 입장 검사에서 막혀 리뷰를 건너뜀/);
  assert.deepEqual(runsOf("watch")[0]?.refs.reviewIds, []);
});

test("reject: 리뷰 입장 검사와 리뷰 run 만들기는 한 덩어리(BEGIN IMMEDIATE) 안에서 한다 — 두 실행이 같은 runs 자리를 함께 차지하지 않게(Codex r2)", async () => {
  const w = world({ agent: { reviewBrain: "fake" }, reviewProfile: (home) => writeAgents(home, "clean") });
  unattendedCard(w);
  await reconcile(w.app);
  probe.inTx.length = 0;
  w.commit();
  await reconcile(w.app);
  assert.deepEqual(probe.inTx, [true], "리뷰 입장 검사가 run 만들기와 다른 덩어리에서 돌았다");
});

test("reject: 에이전트를 부르지 않고 끝난 리뷰(not-run)는 run 을 held 로 닫아 runs 예산을 쓰지 않는다 — 한도 1 이어도 다음 진짜 리뷰는 돈다(Codex r2)", async () => {
  const w = world({ agent: { reviewBrain: "fake" }, reviewProfile: (home) => writeAgents(home, "clean", { cli: "orbit-no-such-review-cli" }) });
  unattendedCard(w);
  await reconcile(w.app);
  deleteBudget(w.app, w.budgetId, "test");
  createBudget(w.app, { scope: "global", metric: "runs", window: "day", limit: 1 }, "test");
  const reviews = () => listRuns(w.app, { projectId: w.project.id }).filter((r) => r.kind === "review");

  w.commit();
  await reconcile(w.app);
  const [nr] = reviews();
  assert.deepEqual([nr?.status, nr?.outcome], ["held", "review-not-run"], "돌지 않은 리뷰를 성공으로 닫았다");

  writeAgents(w.home, "clean");
  w.commit();
  await reconcile(w.app);
  assert.equal(reviews().length, 2, `돌지 않은 리뷰가 runs 한도를 써 버렸다: ${listRuns(w.app, { projectId: w.project.id }).map((r) => r.summary).join(" | ")}`);
  assert.equal(reviews()[0]?.status, "succeeded");
});

test("reject: 리뷰 run 의 임대는 리뷰 에이전트의 제한 시간보다 길다 — 긴 리뷰 도중 회수되지 않게(Codex r2)", async () => {
  const w = world({ agent: { reviewBrain: "fake" }, reviewProfile: (home) => writeAgents(home, "clean", { timeoutSec: 3000 }) });
  unattendedCard(w);
  await reconcile(w.app);
  const leases: number[] = [];
  const off = w.app.bus.on((e) => {
    if (e.topic !== "run" || e.id === undefined) return;
    const r = getRun(w.app, e.id);
    if (r.kind === "review" && r.status === "running" && r.leaseUntil !== null) leases.push(Date.parse(r.leaseUntil) - Date.parse(r.startedAt));
  });
  try {
    w.commit();
    await reconcile(w.app);
  } finally {
    off();
  }
  assert.equal(leases.length, 1, "리뷰 run 이 시작되지 않았다");
  assert.ok((leases[0] as number) > 3000_000, `임대 ${leases[0]}ms 가 제한 시간 3000초보다 짧다`);
});

test("reject: ORB-91 감시의 실패 리뷰는 실패 run·요약 이유·예산 한 줄을 남기고, 같은 변경을 무한 재시도하지 않는다", async () => {
  const c = clock();
  const w = world({ now: c.now, agent: { reviewBrain: "fake" }, reviewProfile: (home) => writeAgents(home, "exit3") });
  unattendedCard(w);
  await reconcile(w.app);
  w.commit();
  c.advance(1000);
  await reconcile(w.app);
  const reviews = () => listRuns(w.app, { projectId: w.project.id, kind: "review" });
  const review = reviews()[0]!;
  const watch = listRuns(w.app, { projectId: w.project.id, kind: "watch" })[0]!;
  // 감시는 검사·카드까지 마친 기존 결과를 유지하되, 그 안의 실패한 리뷰를 숨기지 않는다.
  assert.match(watch.summary, /AI 리뷰 실패: 에이전트가 종료 코드 3 로 끝났어요/);
  assert.deepEqual([review.status, review.outcome], ["failed", "FAILED"]);
  assert.deepEqual(watch.refs.reviewIds, review.refs.reviewIds);
  assert.equal(review.refs.watchRunId, watch.id);
  assert.equal(watch.refs.receiptIds?.length, 1);
  assert.equal(watch.refs.cardIds?.length, 1);
  assert.deepEqual([costOfRun(w.app, review.id)?.usageKnown, costOfRun(w.app, review.id)?.inTok], [false, null]);
  for (let i = 0; i < 4; i++) {
    c.advance(60_000);
    await reconcile(w.app);
  }
  assert.equal(reviews().length, 1, "리뷰 실패만으로 같은 변경을 다시 돌렸다");
  assert.equal(listWakes(w.app).filter((x) => x.source === "retry").length, 0);
});
