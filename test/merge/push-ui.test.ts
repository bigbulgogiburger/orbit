// 원격 push 화면 규칙(ORB-199) — React 없이 ui/src/lib/merge-gate.ts 순수 함수와 merge-gate.tsx 소스 글자만 본다.
// 병합 전·게이트 보류에는 버튼이 없고, 병합 뒤에만 그린다. 본문은 viewHash 하나, 결과는 서버 응답으로만.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { type MergeGate, type MergeResult, type PushPreview, canPush, canShowPush, pushBody, pushResultText } from "../../ui/src/lib/merge-gate.ts";

const H = (c: string) => c.repeat(40);
const SRC = readFileSync(new URL("../../ui/src/components/merge-gate.tsx", import.meta.url), "utf8");

function gate(o: Partial<MergeGate> = {}): MergeGate {
  return {
    verdict: "HOLD", reasons: [], blockers: [], explain: [], notes: [], gateHash: `sha256:${"1".repeat(64)}`, projectId: "p", targetRef: "refs/heads/main",
    targetOid: H("a"), head: H("b"), base: H("a"), headTree: H("c"), resultTree: H("c"), changeId: "c", policy: null, requiredScopes: [], evidence: null,
    checkedOut: null, branches: ["refs/heads/main"], recentMerges: [], ...o,
  };
}
const preview = (o: Partial<PushPreview> = {}): PushPreview => ({
  ok: true, state: "ready", code: null, reason: null, remote: "origin", url: "https://host/x.git", branch: "refs/heads/main", localBranch: "refs/heads/main", sha: H("e"), remoteOid: H("a"), viewHash: `sha256:${"9".repeat(64)}`, ...o,
});
const merged: MergeResult = { targetRef: "refs/heads/main", oldOid: H("a"), newOid: H("e"), mergedTree: H("c"), head: H("b"), base: H("a"), syncedWorktree: null, gateHash: "x" };

test("ORB-199-화면: merge 전(보류·통과)에는 push 버튼이 없고, merge 기록이 있거나 방금 merge 했을 때만 그린다", () => {
  assert.equal(canShowPush(gate({ verdict: "HOLD", blockers: [{ code: "NO_APPLIED_APPROVAL", message: "x" }] }), null), false, "게이트 보류에서 버튼");
  assert.equal(canShowPush(gate({ verdict: "PASS" }), null), false, "merge 전 통과에서 버튼");
  assert.equal(canShowPush(gate({ blockers: [{ code: "ALREADY_MERGED", message: "x" }] }), null), false, "서버 merge 기록 없이 추측");
  assert.equal(canShowPush(gate({ blockers: [{ code: "ALREADY_MERGED", message: "x" }], mergedRecord: { targetRef: "refs/heads/main", newOid: H("e"), at: "t" } }), null), true);
  assert.equal(canShowPush(gate(), merged), true);
  assert.equal(canShowPush(undefined, null), false);
  // 추가 props는 허용하되 이 표시 조건과 API 범위는 유지한다. 실제 렌더는 orb355-async-ui.test.ts에서도 검증한다.
  assert.match(SRC, /\{canShowPush\(g, last\) && <PushBox\b(?:[^>]|=>)*\bbase=\{base\}(?:[^>]|=>)*\bprojectId=\{g\.projectId\}(?:[^>]|=>)*\/>\}/);
});

test("ORB-199-화면: [push] 는 서버 미리 보기가 ready 일 때만, 본문은 viewHash 하나 - 거절·이미 올라감·모름은 못 보낸다", () => {
  assert.equal(canPush(preview()), true);
  assert.deepEqual(pushBody(preview()), { viewHash: `sha256:${"9".repeat(64)}` });
  for (const p of [preview({ state: "refused", ok: false, code: "REMOTE_AHEAD", viewHash: null }), preview({ state: "up-to-date" }), preview({ viewHash: null }), preview({ remote: null }), null, undefined]) {
    assert.equal(canPush(p), false, JSON.stringify(p));
    assert.equal(pushBody(p), null);
  }
  // 화면은 본문을 pushBody 로만 만들고 원격·브랜치·force 를 보내지 않는다.
  assert.match(SRC, /post<PushResult>\(`\$\{base\}\/push`, body\)/);
  assert.doesNotMatch(SRC.slice(SRC.indexOf("function PushBox")), /force|remote:/);
});

test("ORB-199-화면: 거절 이유를 보이고, 결과 글은 서버 응답 그대로(올라감 / 이미 올라가 있음)", () => {
  const box = SRC.slice(SRC.indexOf("function PushBox"));
  assert.match(box, /p\.state === "refused"/);
  assert.match(box, /\{p\.reason\}/);
  assert.match(box, /원격으로 push/);
  assert.equal(pushResultText({ state: "pushed", remote: "origin", url: "u", branch: "refs/heads/main", sha: H("e"), viewHash: "v" }), `push 했어요 - origin main ← ${"e".repeat(7)}`);
  assert.equal(pushResultText({ state: "up-to-date", remote: "origin", url: "u", branch: "refs/heads/main", sha: H("e"), viewHash: "v" }), `이미 올라가 있어요 - origin main = ${"e".repeat(7)}`);
  // 결과는 after(서버 응답)에서만 세운다 — 누르기 전에 결과를 그리지 않는다.
  assert.match(box, /after=\{\(r\) => \{\s*setResult\(r\);/);
});
