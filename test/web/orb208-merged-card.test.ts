import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { mergedCardState, type MergeGate } from "../../ui/src/lib/merge-gate.ts";
const card = { head: "b".repeat(40), base: "a".repeat(40) };
const gate = (edit: Partial<MergeGate> = {}): MergeGate => ({ verdict: "HOLD", blockers: [{ code: "ALREADY_MERGED", message: "이미 merge" }], head: card.head, base: card.base, targetRef: "refs/heads/main", mergedRecord: { targetRef: "refs/heads/main", newOid: "c".repeat(40), at: "2026-11-13T00:00:00Z" }, ...edit }) as MergeGate;
test("서버 merge 사실이면 카드 표시용 기록", () => assert.equal(mergedCardState(gate(), card)?.newOid, "c".repeat(40)));
for (const [name, edit] of Object.entries({ "기록 없음": { mergedRecord: null }, "다른 head": { head: "d".repeat(40) }, "다른 base": { base: "d".repeat(40) }, "다른 대상": { targetRef: "refs/heads/release" }, "merge 아닌 보류": { blockers: [] }, "PASS만 있음": { verdict: "PASS" } })) test(`거부: ${name}`, () => assert.equal(mergedCardState(gate(edit as Partial<MergeGate>), card), null));
test("조회 중 값 없음은 기존 표시", () => assert.equal(mergedCardState(undefined, card), null));
test("오류 뒤 남은 옛 데이터는 기존 표시", () => assert.equal(mergedCardState(gate(), card, true), null));
test("표시가 원래 HOLD와 입력을 바꾸지 않음", () => { const g = gate(); const s = JSON.stringify(g); mergedCardState(g, card); assert.equal(g.verdict, "HOLD"); assert.equal(JSON.stringify(g), s); });
test("한 요청을 두 화면이 공유, merge 됨은 표시 분기만", () => { const repo = readFileSync(new URL("../../ui/src/pages/repo.tsx", import.meta.url), "utf8"); const panel = readFileSync(new URL("../../ui/src/components/merge-gate.tsx", import.meta.url), "utf8"); assert.match(repo, /merged \? "merge 했어요" : noDecision === "empty" \? "바뀐 것이 없어요"/); assert.equal((repo.match(/useApi<MergeGate>/g) ?? []).length, 1); assert.equal((panel.match(/useApi<MergeGate>/g) ?? []).length, 0); });
test("viewer 답 차단과 isEffective 계산 유지", () => {
  const s = readFileSync(new URL("../../ui/src/pages/repo.tsx", import.meta.url), "utf8");
  assert.match(s, /const viewBlock = why \?\? rangeProblem/);
  assert.match(s, /disabledReason=\{blocked\}/);
  assert.match(s, /cardStatusOf\(latest, c\.viewHash\)/);
});
