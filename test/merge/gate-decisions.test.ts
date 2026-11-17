// 로컬 머지 게이트(ORB-15) — 접수·적용·사람 검토·정책 변경. 원래 gate.test.ts 의 시험 본문을 그대로 나눴다.
import assert from "node:assert/strict";
import { join } from "node:path";
import test, { after } from "node:test";
import { mergeNow, recordHumanReview } from "../../src/merge/merge.ts";
import { addPerson } from "../../src/org/projects.ts";
import { pinPolicy } from "../../src/runner/policy.ts";
import { applyGitCard, cardState } from "../../src/web/gitcards.ts";
import { policyText } from "../runner/helpers.ts";
import { cleanup } from "../web/helpers.ts";
import { decide, mergeWorld, oidOf, gateOf, throwsCode, web } from "./helpers.ts";

after(cleanup);

test("reject: 접수만 된 승인은 효력이 없다 - HOLD(AI 지적 없음은 승인 아님)이고 그 해시로 merge 해도 보류, 적용하면 PASS", async () => {
  const w = await mergeWorld();
  (await decide(w, "approve", false));
  const g = (await gateOf(w));
  assert.equal(g.verdict, "HOLD");
  assert.deepEqual(g.reasons, ["AI_NOT_APPROVAL"]);
  (await throwsCode(async () => (await mergeNow(w.app, { projectId: w.projectId, path: w.path, person: w.owner, seenGateHash: g.gateHash, via: web })), "HOLD"));
  assert.equal(oidOf(w.path, "refs/heads/main"), w.s.base, "보류인데 main 이 움직였다");
  const st = (await cardState(w.app, w.path, w.s.head, w.s.base));
  (await applyGitCard(w.app, w.projectId, w.path, "test", { cardId: st.cardId, version: st.latest, head: w.s.head, base: w.s.base }));
  const g2 = (await gateOf(w));
  assert.equal(g2.verdict, "PASS", JSON.stringify(g2.explain));
  assert.notEqual(g2.gateHash, g.gateHash, "적용했는데 판정 해시가 그대로다");
});

test("reject: 보류·거절 답도 승인이 아니다 - 거절은 REJECTED", async () => {
  const hold = await mergeWorld();
  (await decide(hold, "hold"));
  assert.equal((await gateOf(hold)).verdict, "HOLD");
  const rej = await mergeWorld();
  (await decide(rej, "reject"));
  const g = (await gateOf(rej));
  assert.equal(g.verdict, "HOLD");
  assert.ok(g.reasons.includes("REJECTED"), g.reasons.join(","));
});

test("모델 없는 길: AI 리뷰가 없으면 NO_REVIEW·NO_APPROVAL, 사람 검토 기록 → 카드 승인·적용 → PASS - 거절 기록은 REJECTED", async () => {
  const w = await mergeWorld({ check: "pass", review: "none" });
  const g = (await gateOf(w));
  assert.equal(g.verdict, "HOLD");
  assert.deepEqual(g.reasons, ["NO_REVIEW", "NO_APPROVAL"]);
  const outsider = addPerson(w.app, { name: "남", role: "approver" }, "test");
  (await throwsCode(async () => (await recordHumanReview(w.app, { projectId: w.projectId, path: w.path, person: outsider, via: web, seenGateHash: g.gateHash, verdict: "approve", checkedScope: "diff 전체" })), "FORBIDDEN"));
  (await throwsCode(async () => (await recordHumanReview(w.app, { projectId: w.projectId, path: w.path, person: w.owner, via: { channel: "cli", interactive: false }, seenGateHash: g.gateHash, verdict: "approve", checkedScope: "diff 전체" })), "FORBIDDEN"));
  (await throwsCode(async () => (await recordHumanReview(w.app, { projectId: w.projectId, path: w.path, person: w.owner, via: web, seenGateHash: `sha256:${"1".repeat(64)}`, verdict: "approve", checkedScope: "diff 전체" })), "CONFLICT"));
  (await throwsCode(async () => (await recordHumanReview(w.app, { projectId: w.projectId, path: w.path, person: w.owner, via: web, seenGateHash: g.gateHash, verdict: "merge", checkedScope: "diff 전체" })), "BAD_INPUT"));

  const h = (await recordHumanReview(w.app, { projectId: w.projectId, path: w.path, person: w.owner, via: web, seenGateHash: g.gateHash, verdict: "approve", checkedScope: "diff 전체를 읽었다" }));
  assert.equal(h.reviewer.identityVerified, true);
  assert.equal(h.checkReceiptIds.length, 1);
  // 사람 검토 기록은 리뷰를 채울 뿐 — 승인은 적용된 카드 답만이라 아직 보류다(명세 §5.10).
  const gh = (await gateOf(w));
  assert.equal(gh.verdict, "HOLD", "사람 검토 기록만으로 통과했다(적용된 승인 결정 없음)");
  assert.deepEqual(gh.reasons, [], "계약 칸(리뷰)은 사람 검토 기록으로 채워진다");
  assert.deepEqual(gh.blockers.map((b) => b.code), ["NO_APPLIED_APPROVAL"]);
  assert.equal(gh.evidence?.decision.effective, false);
  (await decide(w));
  const g2 = (await gateOf(w));
  assert.deepEqual([g2.verdict, g2.reasons, g2.blockers], ["PASS", [], []], JSON.stringify(g2.explain));
  assert.equal(g2.evidence?.humanReviews[0]?.fresh, true);
  assert.equal(g2.evidence?.humanReviews[0]?.selfReview, false, "주인은 이 커밋을 쓴 사람(Test)이 아니다");
  assert.equal(g2.evidence?.decision.effective, true);

  const h2 = (await recordHumanReview(w.app, { projectId: w.projectId, path: w.path, person: w.owner, via: web, seenGateHash: g2.gateHash, verdict: "reject", checkedScope: "다시 보니 문제" }));
  assert.equal(h2.verdict, "reject");
  const g3 = (await gateOf(w));
  assert.equal(g3.verdict, "HOLD");
  assert.ok(g3.reasons.includes("REJECTED"), g3.reasons.join(","));
});

test("reject: 사람 검토 승인 기록이 있어도 카드 답이 접수만이면 HOLD(merge도 보류), 카드 거절을 사람 검토 승인으로 뒤집지 못한다", async () => {
  // ① 두뇌 없음 + 사람 검토 승인 + 카드 승인 접수만(적용 안 함) → 계약은 사람 검토를 승인으로 읽지만 게이트는 보류
  const w = await mergeWorld({ check: "pass", review: "none" });
  (await recordHumanReview(w.app, { projectId: w.projectId, path: w.path, person: w.owner, via: web, seenGateHash: (await gateOf(w)).gateHash, verdict: "approve", checkedScope: "diff 전체를 읽었다" }));
  (await decide(w, "approve", false));
  const g = (await gateOf(w));
  assert.deepEqual([g.verdict, g.reasons], ["HOLD", []], JSON.stringify(g.explain));
  assert.ok(g.blockers.some((b) => b.code === "NO_APPLIED_APPROVAL"), JSON.stringify(g.blockers));
  assert.equal(g.evidence?.decision.answer, null, "접수만 된 답을 적용된 답으로 보였다");
  assert.equal(g.evidence?.decision.effective, false);
  (await throwsCode(async () => (await mergeNow(w.app, { projectId: w.projectId, path: w.path, person: w.owner, seenGateHash: g.gateHash, via: web })), "HOLD", /NO_APPLIED_APPROVAL/));
  assert.equal(oidOf(w.path, "refs/heads/main"), w.s.base, "적용된 승인 없이 main 이 움직였다");

  // ② AI 리뷰 통과 + 카드 거절 적용 → 같은 사람이 뒤에 사람 검토 승인을 남겨도(계약상 거절을 뒤집음) 게이트는 보류
  const r = await mergeWorld();
  (await decide(r, "reject"));
  const before = (await gateOf(r));
  assert.ok(before.reasons.includes("REJECTED"), before.reasons.join(","));
  (await recordHumanReview(r.app, { projectId: r.projectId, path: r.path, person: r.owner, via: web, seenGateHash: before.gateHash, verdict: "approve", checkedScope: "다시 읽었다" }));
  const g2 = (await gateOf(r));
  assert.deepEqual(g2.reasons, [], "대조: 계약은 같은 사람의 늦은 사람 검토 승인으로 거절을 뒤집는다");
  assert.equal(g2.verdict, "HOLD", "카드 거절이 사람 검토 기록으로 풀렸다");
  // ORB-290 S33: 문장 속 영어 코드(REJECTED) 대신 한국어로 거절이라고 말한다 — 이유 코드는 판정·코드 표지에 그대로.
  assert.ok(g2.blockers.some((b) => b.code === "NO_APPLIED_APPROVAL" && /거절이 적용돼 있어요/.test(b.message) && !/[A-Z]{3,}_?[A-Z]*/.test(b.message)), JSON.stringify(g2.blockers));
  (await throwsCode(async () => (await mergeNow(r.app, { projectId: r.projectId, path: r.path, person: r.owner, seenGateHash: g2.gateHash, via: web })), "HOLD"));
  assert.equal(oidOf(r.path, "refs/heads/main"), r.s.base);
});

test("reject: 적용된 승인이라도 지금 정책에서 오래됐으면 '효력 없음' - 뱃지가 승인으로 보이지 않고 HOLD", async () => {
  const w = await mergeWorld();
  (await decide(w));
  const g = (await gateOf(w));
  assert.deepEqual([g.verdict, g.evidence?.decision.answer, g.evidence?.decision.effective], ["PASS", "approve", true]);
  pinPolicy(w.s.home, w.project.repos[0]?.rootCommit as string, policyText({ minRun: 2 }));
  const g2 = (await gateOf(w));
  assert.equal(g2.verdict, "HOLD");
  assert.equal(g2.evidence?.decision.answer, "approve", "적용된 답 자체는 남아 있다");
  assert.equal(g2.evidence?.decision.effective, false, "정책이 바뀐 옛 승인을 효력 있음으로 보였다");
});
