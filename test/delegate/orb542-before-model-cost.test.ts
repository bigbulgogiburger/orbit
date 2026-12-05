// ORB-542 후보 1 · 2 - 위임 run 의 원장 상태.
// 1) 모델을 띄우기 전에 끝난 위임(연결 확인 중 멈춤 · 준비 단계 멈춤)은 쓴 것이 없다(none) - '가격 모름'으로 남아 금액 예산을 막지 않는다.
//    모델이 돈 뒤 멈춘 위임은 지금처럼 모름(unpriced)이다.
// 2) 기본으로 따라온 구독 모델의 위임에 금액을 아는 리뷰가 붙으면 run 금액은 리뷰 몫만이고 원장도 그 금액을 추정으로 센다 - 전체가 '가격 모름'이 되지 않고,
//    본 실행의 (구독이라 실제 지출이 아닌) 추정 금액이 더해지지도 않는다. 실행 기록 화면(run.costUsd)과 원장이 같은 값을 말한다.
//    리뷰 금액을 모르거나, 본 실행이 API 키(쓴 만큼)인데 금액을 모르면 지금처럼 모름이다.
// 되돌리면 빨개지는 곳: ledger.ts brainNotCalled 의 refs.brainNotCalled 갈래 · delegate.ts finish 의 brainNotCalled · finish 의 subscriptionMain(리뷰 몫만).
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { adapterOf, registerAdapter, saveBrain, type BrainAdapter } from "../../src/brains/index.ts";
import { fakeAdapter } from "../../src/brains/fake.ts";
import { emptyRun } from "../../src/brains/types.ts";
import { costOfRun, ensureBudget, recordRunCost, usageSum } from "../../src/budget/ledger.ts";
import { beginDelegate, cancelDelegate, delegate, isLive } from "../../src/delegate/index.ts";
import { claudeOut, codexOut, writeStructuredAgent } from "../runner/helpers.ts";
import { cleanup, fakeBrain, runOf, stubAdmissions, type World, world } from "./helpers.ts";

stubAdmissions();
after(() => {
  registerAdapter(fakeAdapter);
  cleanup();
});

const PREP = "orb542-prep";
const RUNNING = "orb542-running";
const PROBING = "orb542-probing";
const TURNED = "orb542-turned";
const PRICED = "orb542-priced";

let entered: () => void = () => {};
let probeEntered: () => void = () => {};
let releaseProbe: () => void = () => {};

// 이 시험의 두뇌 이름이면 abort 를 기다렸다가 준비 단계 끊김(unavailable) 또는 실행 중 끊김(cancelled)을 돌려준다.
registerAdapter({
  ...fakeAdapter,
  async run(p, task, env) {
    if (p.name !== PREP && p.name !== RUNNING && p.name !== TURNED && p.name !== PRICED) return fakeAdapter.run(p, task, env);
    entered();
    await new Promise<void>((r) => {
      if (task.signal?.aborted) r();
      else task.signal?.addEventListener("abort", () => r(), { once: true });
    });
    if (p.name === PREP) return { ...emptyRun("unavailable", "준비 단계에서 끊김", "[orbit] 원격 작업공간 정리 진단\n"), providerStopped: true }; // 원격 장소 준비 실패처럼 정리 로그가 있다(Codex d1)
    // orbit 어댑터처럼 앞 턴(사건)을 낸 뒤 사용량 없이 unavailable 로 끝난 경우 - 모델은 이미 불렸다
    // 장소를 거치지 않았다고 사건 수 없이 돌아왔지만 금액이 있는 결과 - 모델은 불렸다(Codex d2)
    if (p.name === PRICED) return { ...emptyRun("unavailable", "실행 환경을 거치지 않고 끝났어요"), cost: { usd: 0.25, status: "estimated" }, providerStopped: true };
    if (p.name === TURNED) return { ...emptyRun("unavailable", "요청 검사에서 멈춤"), events: 2, providerStopped: true };
    return { ...emptyRun("cancelled", "실행을 중단했어요"), providerStopped: true };
  },
  async probe(p, env) {
    if (p.name !== PROBING) return fakeAdapter.probe(p, env);
    const gate = new Promise<void>((r) => { releaseProbe = r; });
    probeEntered();
    await gate;
    return { status: "pass", checks: [], version: "fake", at: new Date().toISOString() };
  },
});

/** 원장 줄을 남기고 그 상태 · 그 달 '가격 모름' 수를 돌려준다. */
function ledgerOf(w: World, runId: string): { status: string | undefined; usd: number | null | undefined; unpriced: number } {
  ensureBudget(w.app);
  recordRunCost(w.app, runId);
  const ev = costOfRun(w.app, runId);
  const sum = usageSum(w.app, { scope: "global", scopeId: null }, "2000-01-01T00:00:00.000Z", "2999-01-01T00:00:00.000Z");
  return { status: ev?.status, usd: ev?.usd, unpriced: sum.unpriced };
}

async function runAndStop(w: World): Promise<string> {
  const inBrain = new Promise<void>((r) => { entered = r; });
  const s = await beginDelegate(w.app, { workItemId: w.work.id, actor: `person:${w.owner.id}`, trigger: "human" });
  try {
    assert.equal(s.status, "running", s.hold ?? "");
    await inBrain;
    await cancelDelegate(w.app, s.runId, `person:${w.owner.id}`);
    await s.done;
    return s.runId;
  } finally {
    if (isLive(s.runId)) await cancelDelegate(w.app, s.runId, "system");
    await s.done;
  }
}

test("ORB-542 후보 1: 연결 확인(probe) 중 사람이 멈춘 위임은 쓴 것 없음(none) - 금액 예산을 막는 '가격 모름'이 아니다", async () => {
  const w = world({ brain: PROBING });
  fakeBrain(w.app, PROBING, "hang");
  const inProbe = new Promise<void>((r) => { probeEntered = r; });
  const s = await beginDelegate(w.app, { workItemId: w.work.id, actor: `person:${w.owner.id}`, trigger: "human" });
  assert.equal(s.status, "running", s.hold ?? "");
  await inProbe;
  const stopping = cancelDelegate(w.app, s.runId, `person:${w.owner.id}`);
  releaseProbe();
  await stopping;
  await s.done;
  const run = runOf(w.app, s.runId);
  // 전제: #534 대로 멈춤(시작 전)이고 모델은 불리지 않았다(사용량 없음)
  assert.deepEqual([run.status, run.outcome, run.usage], ["cancelled", "cancelled", null], run.summary ?? "");
  assert.match(run.summary ?? "", /시작 전/);
  const l = ledgerOf(w, s.runId);
  assert.equal(l.status, "none", "모델을 띄우기 전에 멈춘 위임이 '가격 모름'으로 남았다");
  assert.equal(l.unpriced, 0, "금액 예산을 막는 가격 모름 줄이 생겼다(BUDGET_UNPRICED)");
});

test("ORB-542 후보 1: 준비 단계(모델이 뜨기 전, unavailable)에서 사람이 멈춘 위임도 쓴 것 없음(none)", async () => {
  const w = world({ brain: PREP });
  fakeBrain(w.app, PREP, "hang");
  const runId = await runAndStop(w);
  const run = runOf(w.app, runId);
  assert.match(run.summary ?? "", /시작 전/);
  assert.equal(ledgerOf(w, runId).status, "none", "준비 단계에서 멈춘 위임이 '가격 모름'으로 남았다");
});

test("ORB-542 후보 1 반대 사례(Codex r1): 앞 턴을 낸 뒤 사용량 없이 unavailable 로 끝난 위임은 '부르지 않음'이 아니다 - 모름(unpriced)", async () => {
  const w = world({ brain: TURNED });
  fakeBrain(w.app, TURNED, "hang");
  const runId = await runAndStop(w);
  const run = runOf(w.app, runId);
  assert.equal(run.refs.brainNotCalled, undefined, "모델이 불린 위임에 '부르지 않음' 표지를 남겼다");
  assert.equal(ledgerOf(w, runId).status, "unpriced");
});

test("ORB-542 후보 1 반대 사례(Codex d2): 금액이 있는 unavailable 위임은 '부르지 않음'이 아니다 - 금액이 원장에 남는다", async () => {
  const w = world({ brain: PRICED });
  fakeBrain(w.app, PRICED, "hang");
  const runId = await runAndStop(w);
  const run = runOf(w.app, runId);
  assert.equal(run.refs.brainNotCalled, undefined, "금액이 있는 위임에 '부르지 않음' 표지를 남겼다");
  const ev = ledgerOf(w, runId);
  assert.notEqual(ev.status, "none", "금액이 있는 위임을 쓴 것 없음으로 셌다");
  assert.equal(ev.usd, 0.25, "어댑터가 낸 금액이 원장에 남지 않았다");
});

test("ORB-542 후보 1 반대 사례: 모델이 돈 뒤 멈춘 위임은 지금처럼 모름(unpriced) - 쓴 것 없음으로 치지 않는다", async () => {
  const w = world({ brain: RUNNING });
  fakeBrain(w.app, RUNNING, "hang");
  const runId = await runAndStop(w);
  const run = runOf(w.app, runId);
  assert.match(run.summary ?? "", /모델 실행 중/);
  assert.equal(run.refs.brainNotCalled, undefined, "모델이 돈 위임에 '부르지 않음' 표지를 남겼다");
  const l = ledgerOf(w, runId);
  assert.equal(l.status, "unpriced", "모델이 돈 뒤 멈춘 위임을 쓴 것 없음으로 셌다");
  assert.equal(l.unpriced, 1);
});

// ── 후보 2: 기본 구독 본 실행 + 금액을 아는 리뷰 ──

/** 본 실행이 금액을 모르는(codex 처럼 usd null) 시험 모델 - kind 는 codex(이 PC 로그인 = 기본 구독)거나 fake(env = 기본 쓴 만큼). */
function noUsdBrain(w: World, kind: "codex" | "fake"): void {
  saveBrain(w.app, { name: "main-model", kind, permission: "workspace-write", timeoutSec: 30, inactivitySec: 30, options: { scenario: "edit" } }, "test");
}

async function withNoUsdAdapters<T>(fn: () => Promise<T>, keepUsd = false): Promise<T> {
  const realCodex = adapterOf("codex") as BrainAdapter;
  const realFake = adapterOf("fake") as BrainAdapter;
  const strip = (a: BrainAdapter, kind: BrainAdapter["kind"]): BrainAdapter => ({
    ...a,
    kind,
    async run(p, task, env) {
      const r = await realFake.run(p, task, env);
      return p.name === "main-model" && !keepUsd ? { ...r, cost: { usd: null, status: "unpriced" } } : r;
    },
    async probe(p, env) { return realFake.probe(p, env); },
  });
  registerAdapter(strip(realFake, "codex"));
  registerAdapter(strip(realFake, "fake"));
  try {
    return await fn();
  } finally {
    registerAdapter(realCodex);
    registerAdapter(realFake);
  }
}

const REVIEW_USD = 0.28472499999999995; // 표본(review-claude-2.1.300.json)의 total_cost_usd

test("ORB-542 후보 2: 기본 구독(이 PC 로그인) 본 실행 + 금액을 아는 리뷰 → 리뷰 금액만 추정으로 센다(가격 모름 아님)", async () => {
  const w = world({ brain: "main-model", reviewBrain: "fake", reviewProfile: (home) => writeStructuredAgent(home, "claude-json", claudeOut({ result: '{"findings":[]}' })) });
  noUsdBrain(w, "codex");
  const r = await withNoUsdAdapters(() => delegate(w.app, { workItemId: w.work.id, actor: "person:test", trigger: "human" }));
  assert.equal(r.status, "succeeded", `${r.outcome} ${r.hold ?? ""}`);
  const run = runOf(w.app, r.runId);
  assert.equal(run.refs.brainAuth, "cli-login", "전제: 본 실행은 이 PC 로그인(기본 구독)");
  assert.equal(run.refs.reviewSpend, true);
  assert.equal(run.refs.reviewOnlySpend, true, "리뷰 몫만 남겼다는 표지가 없다 - 정산 때 가격 글이 바뀌면 구독으로 빠진다");
  assert.deepEqual([run.costStatus, run.costUsd], ["estimated", REVIEW_USD], "실행 기록(run 줄) 금액이 리뷰 몫이 아니다 - 화면과 원장이 어긋난다");
  const l = ledgerOf(w, r.runId);
  assert.equal(l.status, "estimated", "구독 본 실행에 금액 리뷰가 붙자 전체가 가격 모름이 됐다");
  assert.equal(l.usd, REVIEW_USD, "리뷰 금액만 세야 한다");
  assert.equal(l.unpriced, 0);
});

test("ORB-542 후보 2: 기본 구독 본 실행이 (API 단가) 추정 금액을 내도 run · 원장 금액은 리뷰 몫만 - 구독 몫을 금액 예산에 더하지 않는다", async () => {
  const w = world({ brain: "main-model", reviewBrain: "fake", reviewProfile: (home) => writeStructuredAgent(home, "claude-json", claudeOut({ result: '{"findings":[]}' })) });
  noUsdBrain(w, "codex");
  const r = await withNoUsdAdapters(() => delegate(w.app, { workItemId: w.work.id, actor: "person:test", trigger: "human" }), true);
  assert.equal(r.status, "succeeded", `${r.outcome} ${r.hold ?? ""}`);
  const run = runOf(w.app, r.runId);
  assert.equal(run.costUsd, REVIEW_USD, "구독 본 실행의 추정 금액(0.01)이 run 금액에 더해졌다");
  assert.deepEqual([ledgerOf(w, r.runId).status, ledgerOf(w, r.runId).usd], ["estimated", REVIEW_USD]);
});

test("ORB-542 후보 2 반대 사례: 리뷰 금액을 모르면(codex 리뷰) 지금처럼 가격 모름", async () => {
  const w = world({ brain: "main-model", reviewBrain: "fake", reviewProfile: (home) => writeStructuredAgent(home, "codex-jsonl", codexOut({ answer: '{"findings":[]}' })) });
  noUsdBrain(w, "codex");
  const r = await withNoUsdAdapters(() => delegate(w.app, { workItemId: w.work.id, actor: "person:test", trigger: "human" }));
  assert.equal(r.status, "succeeded", `${r.outcome} ${r.hold ?? ""}`);
  assert.equal(ledgerOf(w, r.runId).status, "unpriced", "리뷰 금액을 모르는데 가격을 안다고 셌다");
});

test("ORB-542 후보 2 반대 사례: 본 실행이 API 키(쓴 만큼)인데 금액을 모르면 리뷰 금액이 있어도 가격 모름 - 리뷰 몫만 세지 않는다", async () => {
  const w = world({ brain: "main-model", reviewBrain: "fake", reviewProfile: (home) => writeStructuredAgent(home, "claude-json", claudeOut({ result: '{"findings":[]}' })) });
  noUsdBrain(w, "fake");
  const r = await withNoUsdAdapters(() => delegate(w.app, { workItemId: w.work.id, actor: "person:test", trigger: "human" }));
  assert.equal(r.status, "succeeded", `${r.outcome} ${r.hold ?? ""}`);
  const run = runOf(w.app, r.runId);
  assert.notEqual(run.refs.brainAuth, "cli-login", "전제: 본 실행은 쓴 만큼");
  assert.deepEqual([run.costStatus, run.costUsd], ["unpriced", null], "쓴 만큼 본 실행의 모르는 금액을 리뷰 금액으로 덮었다(run 줄)");
  const l = ledgerOf(w, r.runId);
  assert.equal(l.status, "unpriced", "쓴 만큼 본 실행의 모르는 금액을 리뷰 금액으로 덮었다");
  assert.equal(l.usd, null);
});
