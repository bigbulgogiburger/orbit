// ORB-194 화면 규칙 — 카드 효력 표시·위임 후보 카드 링크·병합 뒤 맨 위 상태·권리 표기. React 없이 순수 함수와 소스 글자만 본다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import * as decision from "../../ui/src/lib/decision.ts";
import * as merge from "../../ui/src/lib/merge-gate.ts";

const read = (p: string): string => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");

type Ver = decision.VersionLike;
const ver = (o: Partial<Ver>): Ver => ({ version: 1, state: "APPLIED", answer: "approve", answeredBy: "주인", applied: true, fresh: true, staleReason: null, expiredReason: null, issuedViewHash: "H1", identityVerified: true, ...o });
const H = (c: string): string => c.repeat(40);

// ── A. 카드의 효력 표시 ──

test("ORB-194-A: 신원 확인된 승인만 '효력 있음' - 확인 못 했거나(false) 값이 없거나(null·undefined·'unknown') 모르면 '적용됨 · 효력 없음'과 이유 한 줄", () => {
  assert.equal(decision.isEffective(ver({})), true, "대조: 확인된 승인은 효력 있음");
  assert.equal(decision.cardStatusOf(ver({}), "H1").kind, "effective");
  for (const identityVerified of [false, null, undefined, "unknown"] as unknown as boolean[]) {
    const v = ver({ identityVerified });
    assert.equal(decision.isEffective(v), false, String(identityVerified));
    const text = decision.cardStatusText(decision.cardStatusOf(v, "H1"));
    assert.equal(text.title, "적용됨 · 효력 없음", String(identityVerified));
    assert.match(text.detail, /신원을 확인하지 못한 답이라/);
    assert.match(text.detail, /머지 게이트/);
    assert.equal(text.tone, "warn");
    assert.doesNotMatch(JSON.stringify(text), /효력 있음|입력\(승인\)이 돼요|'사람 승인' 조건이 채워져요/); // ORB-432: 새 긍정 글도
    assert.equal(decision.needIssue(decision.cardStatusOf(v, "H1")), true, "다시 정하려면 새 카드");
    assert.equal(decision.versionBadgeKey(v), "VOID");
    assert.match(decision.versionLine(v), /신원 미확인/);
    assert.doesNotMatch(decision.versionLine(v), /효력 있음/);
  }
});

test("ORB-194-A: 신원 미확인 거절은 게이트처럼 효력 있음(막음) - 값이 없어도 같고, 이유 줄에 신원 미확인을 말한다", () => {
  for (const identityVerified of [false, null, undefined, "unknown"] as unknown as boolean[]) {
    const v = ver({ answer: "reject", identityVerified });
    assert.equal(decision.isEffective(v), true, String(identityVerified));
    const status = decision.cardStatusOf(v, "H1");
    assert.equal(status.kind, "effective", String(identityVerified));
    const text = decision.cardStatusText(status);
    assert.equal(text.title, "적용됨 · 효력 있음");
    assert.match(text.detail, /머지 게이트가 이 tree 를 거절로 막아요/);
    assert.match(text.detail, /신원을 확인하지 못한 답이지만 거절은 안전을 위해 그대로 막아요/);
    assert.equal(decision.needIssue(status), true);
    assert.equal(decision.versionBadgeKey(v), "APPLIED");
    assert.match(decision.versionLine(v), /적용됨\(효력 있음\)/);
  }
  const verified = decision.cardStatusText(decision.cardStatusOf(ver({ answer: "reject" }), "H1"));
  assert.equal(verified.title, "적용됨 · 효력 있음", "대조: 확인된 거절");
  assert.doesNotMatch(verified.detail, /신원을 확인하지 못한/);
});

test("ORB-194-A: 보류는 신원과 무관하게 '기록만', 낡은 카드는 신원이 확인돼도 효력 없음(둘 다 그대로)", () => {
  assert.equal(decision.cardStatusOf(ver({ answer: "hold", identityVerified: false }), "H1").kind, "recorded");
  assert.equal(decision.cardStatusOf(ver({ fresh: false, staleReason: "STALE_POLICY" }), "H1").kind, "void");
});

test("ORB-194-A: 신원 미확인 답을 적용하는 확인창·알림·접수 안내가 '게이트 입력이 된다'고 말하지 않는다", () => {
  const answered = ver({ state: "ANSWERED", applied: false, identityVerified: false });
  const target = decision.gitApplyTargetOf("card-1", answered);
  assert.ok(target !== null);
  const dialog = decision.gitApplyText(target);
  assert.match(dialog, /신원을 확인하지 못한 답이라/);
  assert.doesNotMatch(dialog, /입력\(승인\)이 돼요|'사람 승인' 조건이 채워져요/);
  assert.match(decision.gitApplyText({ ...target, identityVerified: true }), /'사람 승인' 조건이 채워져요/, "대조: 확인된 답은 그대로"); // ORB-432 기준서 35번

  const status = decision.cardStatusText(decision.cardStatusOf(answered, "H1"));
  assert.match(status.detail, /신원을 확인하지 못한 답이라/);
  assert.doesNotMatch(status.detail, /적용해야 생겨요/);

  const toast = decision.gitApplyToast(target, "승인", false);
  assert.equal(toast.tone, "warn");
  assert.doesNotMatch(toast.text, /이제 효력이 있어요/);
  assert.deepEqual(decision.gitApplyToast({ ...target, identityVerified: true }, "승인", false), decision.applyToast("approve", "승인", false), "대조: 확인된 답은 기존 알림");
  assert.deepEqual(decision.gitApplyToast(target, "승인", true), decision.applyToast("approve", "승인", true), "이미 적용은 기존 알림");
  assert.match(read("ui/src/pages/repo.tsx"), /ok=\{\(r\) => gitApplyToast\(applyTarget, chosenLabel\(\{ options: v\.options, answer: applyTarget\.answer \}\), r\.already\)\}/);
});

// ── B. 위임 후보 카드 링크 ──

test("ORB-194-B: 이슈의 카드 링크는 후보 범위(head·base)를 붙이고, 저장소 화면이 그 범위로 읽는다", () => {
  const repo = "#/projects/prj-1/repos/root-1";
  const href = decision.candidateCardHref(repo, H("a"), H("b"));
  assert.equal(href, `${repo}?head=${H("a")}&base=${H("b")}`);
  const q = new URLSearchParams((href as string).split("?")[1]);
  assert.deepEqual(decision.repoRangeOf(q.get("head"), q.get("base")), { head: H("a"), base: H("b") });
});

test("ORB-194-B: 범위를 모르면 링크를 만들지 않는다 - 기본 변경을 그 카드인 척 열지 않는다", () => {
  const repo = "#/projects/prj-1/repos/root-1";
  for (const [head, base] of [[null, H("b")], [H("a"), null], ["abc", H("b")], [H("a"), "main"], [null, null]] as const) {
    assert.equal(decision.candidateCardHref(repo, head, base), null, `${head} ${base}`);
  }
});

test("ORB-194-B: 이슈 화면이 후보 링크 함수를 쓰고, 범위 없는 옛 링크가 남아 있지 않다", () => {
  const work = read("ui/src/pages/work.tsx");
  assert.match(work, /candidateCardHref\(`#\/projects\/\$\{enc\(w\.projectId\)\}\/repos\/\$\{enc\(root\)\}`, commit, strOf\(r\.refs\.base\)\)/);
  assert.match(work, /label === "결정 카드" && cardHref !== null \? \(\s*<span[^\n]+<a[^\n]+href=\{cardHref\}/);
  assert.doesNotMatch(work, /<a href=\{`#\/projects\/\$\{enc\(w\.projectId\)\}\/repos\/\$\{enc\(root\)\}`\}/);
});

// ── C. 병합 뒤 맨 위 상태 ──

function gate(o: Partial<merge.MergeGate> = {}): merge.MergeGate {
  return {
    verdict: "HOLD",
    reasons: ["NO_EVIDENCE", "STALE", "TARGET_MOVED", "NO_REVIEW"],
    blockers: [{ code: "ALREADY_MERGED", message: "x" }],
    explain: [{ code: "ALREADY_MERGED", text: "x" }],
    notes: [],
    gateHash: `sha256:${"1".repeat(64)}`,
    projectId: "prj-a-00000000",
    targetRef: "refs/heads/main",
    targetOid: H("a"),
    head: H("b"),
    base: H("b"),
    headTree: H("c"),
    resultTree: H("c"),
    changeId: "chg-1",
    policy: null,
    requiredScopes: ["test"],
    evidence: null,
    checkedOut: null,
    branches: ["refs/heads/main"],
    recentMerges: [],
    ...o,
  };
}
const record = { targetRef: "refs/heads/main", newOid: H("d"), at: "2026-11-10T00:00:00.000Z" };

test("ORB-194-C: 서버가 준 '이 head 의 merge 기록' + ALREADY_MERGED 일 때만 '합쳤어요' 상태다", () => {
  assert.deepEqual(merge.mergedStateOf(gate({ mergedRecord: record })), record);
});

test("ORB-194-C: 기록이 없거나 모르거나 판정이 어긋나면 지금처럼 보류 - 화면이 추측하지 않는다", () => {
  assert.equal(merge.mergedStateOf(gate()), null, "ALREADY_MERGED 만으로는(빈 변경·Orbit 밖 merge) 합쳤다고 하지 않는다");
  assert.equal(merge.mergedStateOf(gate({ mergedRecord: null })), null);
  assert.equal(merge.mergedStateOf(gate({ mergedRecord: record, blockers: [] })), null, "기록만 있고 지금 대상 branch 에 없으면(되돌린 branch) 합쳤다고 하지 않는다");
  assert.equal(merge.mergedStateOf(gate({ mergedRecord: { ...record, targetRef: "refs/heads/release" } })), null, "다른 branch 의 기록");
  assert.equal(merge.mergedStateOf(gate({ mergedRecord: record, verdict: "PASS" })), null, "통과 판정과 모순되면 합쳤다고 하지 않는다");
  assert.equal(merge.mergedStateOf(null), null);
  assert.equal(merge.mergedStateOf(undefined), null);
});

test("ORB-194-C: 합친 상태에서도 merge 단추는 꺼져 있고, 판정 값은 그대로 보류다", () => {
  const g = gate({ mergedRecord: record });
  assert.equal(merge.canMerge(g), false);
  assert.equal(g.verdict, "HOLD");
});

test("ORB-194-C: 칸 맨 위는 합친 상태를 먼저 보이고(merge commit·시각), 경고는 접힌 보조 정보로 내린다", () => {
  const s = read("ui/src/components/merge-gate.tsx");
  assert.match(s, /const merged = mergedStateOf\(g\);/);
  assert.match(s, /gate\.refreshing \? "판정을 기다려요" : merged \|\| settling \? "합쳤어요" : pass \? "합쳐도 돼요" : nothing \? "합칠 것이 없어요" : "아직 합치면 안 돼요"/, "방금 끝낸 요청과 서버 기록이 없으면 현재 판정을 표시");
  assert.match(s, /k=\{gate\.refreshing \? "HOLD" : merged \|\| settling \? "succeeded" : pass \? "PASS" : "HOLD"\}/);
  assert.match(s, /<IdChip id=\{merged\.newOid\}/);
  assert.match(s, /<When iso=\{merged\.at\}/);
  // 병합 기록이 있으면 접고, 합칠 것이 없는 변경(기록 없음)도 접는다(ORB-318) — 그 밖에는 그대로 펼친다
  assert.match(s, /\{gate\.refreshing \? null : merged \? \(\s*<details(?![^>]*\bopen\b)[^>]*>\s*<summary[^>]*>[\s\S]*?\{warnings\}<\/div>\s*<\/details>\s*\) : nothing \? \([\s\S]*?<details(?![^>]*\bopen\b)[^>]*data-testid="nothing-to-merge"[\s\S]*?\{warnings\}<\/div>\s*<\/details>\s*<\/>\s*\) : \(\s*warnings\s*\)\}/);
  assert.match(s, /const mergeReady = !mergeInProgress && canSubmitMerge\(g, gate\.refreshing, settling\);/);
  assert.match(s, /disabled=\{!mergeReady\}/, "merge 단추가 현재 판정에 연결된다");
  const summary = /<summary[^>]*>([\s\S]*?)<\/summary>/.exec(s)?.[1] ?? "";
  assert.match(summary, /합친 뒤에 남은 안내/);
});

// ── D. 권리 표기 ──

test("ORB-194-D: package.json 과 lock 의 루트 패키지가 UNLICENSED 다", () => {
  assert.equal(JSON.parse(read("package.json")).license, "UNLICENSED");
  assert.equal(JSON.parse(read("package-lock.json")).packages[""].license, "UNLICENSED");
  assert.equal(JSON.parse(read("ui/package.json")).license ?? "UNLICENSED", "UNLICENSED", "ui 에 칸이 있으면 같이");
});
