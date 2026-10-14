// 로컬 머지 게이트(ORB-15) — 실제 임시 저장소에서 판정(mergeGate)과 사람의 병합(mergeNow).
// 통과: 검사·AI 리뷰·적용된 승인이 다 있을 때만. 막혀야 하는 것: 접수만 된 답, 새 커밋 뒤 옛 답, 그 사이 움직인 대상(CAS),
// 충돌, 합친 결과가 검사한 tree 와 다름, viewer·권한 없는 사람, 본 판정 해시와 다름, 비대화형 CLI, 더러운 체크아웃, 읽지 못한 기록.
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { listAudit } from "../../src/core/audit.ts";
import { type ErrorCode, OrbitError } from "../../src/core/errors.ts";
import { mergeGate } from "../../src/merge/gate.ts";
import { mergeNow, recordHumanReview, resolveFinding } from "../../src/merge/merge.ts";
import { loadMergeObservations, loadResolutions, saveResolution } from "../../src/merge/records.ts";
import { addPerson, addRepo, createProject, setMember } from "../../src/org/projects.ts";
import { runCheck } from "../../src/runner/check.ts";
import { pinPolicy } from "../../src/runner/policy.ts";
import { commonDir, git } from "../../src/runner/git.ts";
import { approveRepo } from "../../src/runner/repos.ts";
import { runReview } from "../../src/runner/review.ts";
import { storeFor } from "../../src/runner/store.ts";
import { applyGitCard, cardState } from "../../src/web/gitcards.ts";
import { commit, initRepo, policyText, projectFiles, tapScript, tmp, writeAgents } from "../runner/helpers.ts";
import { cleanup, memApp } from "../web/helpers.ts";
import { type World, decide, mergeWorld, moveMain, oidOf } from "./helpers.ts";

after(cleanup);

const web = { channel: "web" } as const;

function throwsCode(fn: () => unknown, code: ErrorCode, re?: RegExp): void {
  assert.throws(fn, (e: unknown) => {
    assert.ok(e instanceof OrbitError, `OrbitError 가 아니다: ${String(e)}`);
    assert.equal(e.code, code, e.message);
    if (re !== undefined) assert.match(e.message, re);
    return true;
  });
}

const gateOf = (w: World, extra: { head?: string; base?: string; targetRef?: string } = {}) => mergeGate(w.app, { projectId: w.projectId, path: w.path, ...extra });

test("검사·AI 리뷰·적용된 승인이 다 있으면 PASS → 사람이 병합하면 main 이 병합 커밋으로(부모 base·head, tree = head tree), 다시 보면 합칠 것 없음", async () => {
  const w = await mergeWorld();
  decide(w);
  const g = gateOf(w);
  assert.deepEqual([g.verdict, g.reasons, g.blockers], ["PASS", [], []], JSON.stringify(g.explain));
  assert.deepEqual([g.targetRef, g.targetOid, g.head, g.base, g.resultTree], ["refs/heads/main", w.s.base, w.s.head, w.s.base, oidOf(w.path, `${w.s.head}^{tree}`)]);
  assert.match(g.gateHash, /^sha256:[0-9a-f]{64}$/);
  assert.equal(gateOf(w).gateHash, g.gateHash, "같은 상태인데 판정 해시가 달라졌다");
  const featBefore = oidOf(w.path, "HEAD");

  const r = mergeNow(w.app, { projectId: w.projectId, path: w.path, person: w.owner, seenGateHash: g.gateHash, via: web });
  assert.equal(oidOf(w.path, "refs/heads/main"), r.newOid);
  assert.deepEqual(git(w.path, ["rev-list", "--parents", "-n", "1", r.newOid]).trim().split(" ").slice(1), [w.s.base, w.s.head]);
  assert.equal(r.mergedTree, g.resultTree);
  assert.equal(git(w.path, ["log", "-1", "--format=%an <%ae>", r.newOid]).trim(), "Orbit <orbit@localhost>");
  assert.equal(oidOf(w.path, "HEAD"), featBefore, "체크아웃한 가지(feat)가 움직였다");
  assert.equal(git(w.path, ["status", "--porcelain"]).trim(), "", "작업 폴더가 더러워졌다");
  assert.deepEqual(loadMergeObservations(storeFor(commonDir(w.path))).items.map((m) => [m.targetRef, m.oldOid, m.newOid, m.via]), [["refs/heads/main", w.s.base, r.newOid, "orbit-merge"]]);
  assert.ok(listAudit(w.app).some((a) => a.action === "merge.run"));

  const again = gateOf(w);
  assert.equal(again.verdict, "HOLD");
  assert.ok(again.blockers.some((b) => b.code === "ALREADY_MERGED"), JSON.stringify(again.blockers));
  assert.equal(again.recentMerges[0]?.newOid, r.newOid);
});

test("reject: 접수만 된 승인은 효력이 없다 — HOLD(AI 지적 없음은 승인 아님)이고 그 해시로 병합해도 보류, 적용하면 PASS", async () => {
  const w = await mergeWorld();
  decide(w, "approve", false);
  const g = gateOf(w);
  assert.equal(g.verdict, "HOLD");
  assert.deepEqual(g.reasons, ["AI_NOT_APPROVAL"]);
  throwsCode(() => mergeNow(w.app, { projectId: w.projectId, path: w.path, person: w.owner, seenGateHash: g.gateHash, via: web }), "HOLD");
  assert.equal(oidOf(w.path, "refs/heads/main"), w.s.base, "보류인데 main 이 움직였다");
  const st = cardState(w.app, w.path, w.s.head, w.s.base);
  applyGitCard(w.app, w.projectId, w.path, "test", { cardId: st.cardId, version: st.latest, head: w.s.head, base: w.s.base });
  const g2 = gateOf(w);
  assert.equal(g2.verdict, "PASS", JSON.stringify(g2.explain));
  assert.notEqual(g2.gateHash, g.gateHash, "적용했는데 판정 해시가 그대로다");
});

test("reject: 보류·거절 답도 승인이 아니다 — 거절은 REJECTED", async () => {
  const hold = await mergeWorld();
  decide(hold, "hold");
  assert.equal(gateOf(hold).verdict, "HOLD");
  const rej = await mergeWorld();
  decide(rej, "reject");
  const g = gateOf(rej);
  assert.equal(g.verdict, "HOLD");
  assert.ok(g.reasons.includes("REJECTED"), g.reasons.join(","));
});

test("reject: 새 커밋이 오면 옛 답은 효력이 없다 — 새 head 판정은 HOLD(STALE), 옛 판정 해시로 병합하면 409", async () => {
  const w = await mergeWorld();
  decide(w);
  const g = gateOf(w);
  assert.equal(g.verdict, "PASS");
  commit(w.path, { "later.txt": "later\n" }, "later");
  const g2 = gateOf(w);
  assert.equal(g2.verdict, "HOLD");
  assert.ok(g2.reasons.includes("STALE"), g2.reasons.join(","));
  assert.ok(g2.reasons.includes("NO_EVIDENCE"), "새 tree 에 검사 영수증이 없는데 통과로 봤다");
  assert.notEqual(g2.gateHash, g.gateHash);
  throwsCode(() => mergeNow(w.app, { projectId: w.projectId, path: w.path, person: w.owner, seenGateHash: g.gateHash, via: web }), "CONFLICT", /GATE_CHANGED/);
  assert.equal(oidOf(w.path, "refs/heads/main"), w.s.base);
});

test("reject: 대상 가지가 판정 뒤 움직이면 TARGET_MOVED(HOLD) — 옛 해시는 409", async () => {
  const w = await mergeWorld();
  decide(w);
  const g = gateOf(w);
  assert.equal(g.verdict, "PASS");
  const moved = moveMain(w.path);
  const g2 = gateOf(w, { base: w.s.base });
  assert.equal(g2.verdict, "HOLD");
  assert.ok(g2.reasons.includes("TARGET_MOVED"), g2.reasons.join(","));
  throwsCode(() => mergeNow(w.app, { projectId: w.projectId, path: w.path, person: w.owner, seenGateHash: g.gateHash, via: web }), "CONFLICT", /GATE_CHANGED/);
  assert.equal(oidOf(w.path, "refs/heads/main"), moved);
});

test("reject: 병합 커밋을 만든 뒤 대상 ref 가 움직이면 CAS 로 거절 — main 은 남이 옮긴 그대로", async () => {
  const w = await mergeWorld();
  decide(w);
  const g = gateOf(w);
  let moved = "";
  throwsCode(
    () => mergeNow(w.app, { projectId: w.projectId, path: w.path, person: w.owner, seenGateHash: g.gateHash, via: web, beforeRef: () => void (moved = moveMain(w.path)) }),
    "CONFLICT",
    /TARGET_MOVED/,
  );
  assert.equal(oidOf(w.path, "refs/heads/main"), moved, "CAS 가 남이 옮긴 main 을 덮어썼다");
  assert.deepEqual(loadMergeObservations(storeFor(commonDir(w.path))).items, [], "실패한 병합이 관측으로 남았다");
});

test("reject: 충돌하는 변경은 HOLD(CONFLICT, 합친 결과 모름) — 병합도 보류", async () => {
  const { dir } = initRepo(projectFiles(tapScript({ pass: 3 }), policyText(), { "a.txt": "1\n" }));
  git(dir, ["checkout", "-q", "-b", "feat"]);
  const head = commit(dir, { "a.txt": "feat\n" }, "feat");
  git(dir, ["checkout", "-q", "main"]);
  const tip = commit(dir, { "a.txt": "main\n" }, "main");
  git(dir, ["checkout", "-q", "feat"]);
  const home = tmp("orbit-home-");
  approveRepo({ home, repoDir: dir, now: new Date() });
  writeAgents(home, "clean");
  await runCheck({ repoDir: dir, home, env: process.env, base: tip, head });
  const app = memApp({ home });
  const owner = addPerson(app, { name: "주인" }, "test");
  const project = addRepo(app, { repoDir: dir, actor: "test" });
  for (const base of [undefined, tip]) {
    const g = mergeGate(app, { projectId: project.id, path: dir, base });
    assert.equal(g.verdict, "HOLD");
    assert.ok(g.blockers.some((b) => b.code === "CONFLICT"), JSON.stringify(g.blockers));
    assert.equal(g.resultTree, null);
    if (base === undefined) assert.ok(g.reasons.includes("TARGET_MOVED"), "base 가 대상 끝이 아닌데 TARGET_MOVED 가 없다");
    throwsCode(() => mergeNow(app, { projectId: project.id, path: dir, base, person: owner, seenGateHash: g.gateHash, via: web }), "HOLD");
  }
  assert.equal(oidOf(dir, "refs/heads/main"), tip);
});

test("reject: 대상이 head 에 없는 커밋을 가졌으면 합친 결과 tree 가 검사한 tree 와 달라 HOLD(OTHER_TREE·RECHECK_REQUIRED) — 승인이 살아 있어도", async () => {
  const { dir, head: a } = initRepo(projectFiles(tapScript({ pass: 3 })));
  git(dir, ["checkout", "-q", "-b", "feat"]);
  const head = commit(dir, { "feature.txt": "f\n" }, "feature");
  git(dir, ["checkout", "-q", "main"]);
  const tip = commit(dir, { "other.txt": "o\n" }, "other");
  git(dir, ["checkout", "-q", "feat"]);
  assert.notEqual(tip, a);
  const home = tmp("orbit-home-");
  approveRepo({ home, repoDir: dir, now: new Date() });
  writeAgents(home, "clean");
  await runCheck({ repoDir: dir, home, env: process.env, base: tip, head });
  await runReview({ repoDir: dir, home, env: process.env, base: tip, head });
  const app = memApp({ home });
  const owner = addPerson(app, { name: "주인" }, "test");
  const project = addRepo(app, { repoDir: dir, actor: "test" });
  const w = { s: { dir, home, base: tip, head }, app, owner, project, projectId: project.id, path: dir } as World;
  decide(w);
  const g = gateOf(w, { base: tip });
  assert.equal(g.verdict, "HOLD");
  assert.notEqual(g.resultTree, g.headTree);
  assert.ok(g.reasons.includes("OTHER_TREE") && g.reasons.includes("RECHECK_REQUIRED"), g.reasons.join(","));
});

test("reject: viewer·구성원 아닌 approver·다른 프로젝트 owner 는 병합 403 이고 아무것도 바꾸지 않는다", async () => {
  const w = await mergeWorld();
  decide(w);
  const g = gateOf(w);
  const viewer = addPerson(w.app, { name: "보는이", role: "viewer" }, "test");
  setMember(w.app, w.projectId, viewer.id, "approver", "test"); // 구성원 역할이 approver 여도 전체 역할이 viewer 면 막는다
  const outsider = addPerson(w.app, { name: "남", role: "approver" }, "test");
  const otherOwner = addPerson(w.app, { name: "옆집 주인", role: "approver" }, "test");
  const other = createProject(w.app, { name: "옆집" }, "test");
  setMember(w.app, other.id, otherOwner.id, "owner", "test");
  for (const p of [viewer, outsider, otherOwner]) {
    throwsCode(() => mergeNow(w.app, { projectId: w.projectId, path: w.path, person: p, seenGateHash: g.gateHash, via: web }), "FORBIDDEN");
  }
  assert.equal(oidOf(w.path, "refs/heads/main"), w.s.base);
  assert.equal(listAudit(w.app).some((a) => a.action === "merge.run"), false);
  // 이 프로젝트의 approver 구성원은 된다
  const member = addPerson(w.app, { name: "구성원", role: "approver" }, "test");
  setMember(w.app, w.projectId, member.id, "approver", "test");
  assert.ok(mergeNow(w.app, { projectId: w.projectId, path: w.path, person: member, seenGateHash: g.gateHash, via: web }).newOid);
});

test("reject: 본 판정 해시가 다르거나 없으면 병합하지 않는다(409·400)", async () => {
  const w = await mergeWorld();
  decide(w);
  throwsCode(() => mergeNow(w.app, { projectId: w.projectId, path: w.path, person: w.owner, seenGateHash: `sha256:${"0".repeat(64)}`, via: web }), "CONFLICT", /GATE_CHANGED/);
  throwsCode(() => mergeNow(w.app, { projectId: w.projectId, path: w.path, person: w.owner, seenGateHash: undefined, via: web }), "BAD_INPUT");
  assert.equal(oidOf(w.path, "refs/heads/main"), w.s.base);
});

test("reject: 자동 머지 길 없음 — 비대화형 CLI·모르는 창구·사람 없음은 거절", async () => {
  const w = await mergeWorld();
  decide(w);
  const g = gateOf(w);
  throwsCode(() => mergeNow(w.app, { projectId: w.projectId, path: w.path, person: w.owner, seenGateHash: g.gateHash, via: { channel: "cli", interactive: false } }), "FORBIDDEN", /NOT_INTERACTIVE/);
  throwsCode(() => mergeNow(w.app, { projectId: w.projectId, path: w.path, person: w.owner, seenGateHash: g.gateHash, via: { channel: "messenger" } as never }), "FORBIDDEN");
  throwsCode(() => mergeNow(w.app, { projectId: w.projectId, path: w.path, person: undefined as never, seenGateHash: g.gateHash, via: web }), "FORBIDDEN");
  assert.equal(oidOf(w.path, "refs/heads/main"), w.s.base);
});

test("대상 가지가 다른 작업 폴더에 체크아웃돼 있으면: 깨끗하면 빨리 감기로 맞추고, 더러우면 손대지 않고 거절", async () => {
  const w = await mergeWorld();
  decide(w);
  const wt = join(tmp("orbit-mainwt-"), "m");
  git(w.path, ["worktree", "add", "-q", wt, "main"]);
  writeFileSync(join(wt, ".orbit", "policy.json"), "더러움\n");
  const g = gateOf(w);
  assert.equal(g.verdict, "PASS");
  assert.equal(g.checkedOut?.clean, false);
  throwsCode(() => mergeNow(w.app, { projectId: w.projectId, path: w.path, person: w.owner, seenGateHash: g.gateHash, via: web }), "CONFLICT", /커밋 안 한 변경/);
  assert.equal(oidOf(w.path, "refs/heads/main"), w.s.base);
  assert.equal(readFileSync(join(wt, ".orbit", "policy.json"), "utf8"), "더러움\n", "더러운 작업 폴더를 건드렸다");

  git(wt, ["checkout", "--", "."]);
  const g2 = gateOf(w);
  assert.equal(g2.checkedOut?.clean, true);
  const r = mergeNow(w.app, { projectId: w.projectId, path: w.path, person: w.owner, seenGateHash: g2.gateHash, via: web });
  assert.notEqual(r.syncedWorktree, null);
  assert.equal(oidOf(wt, "HEAD"), r.newOid);
  assert.ok(existsSync(join(wt, "feature.txt")), "작업 폴더가 병합 결과로 맞춰지지 않았다");
  assert.equal(git(wt, ["status", "--porcelain"]).trim(), "");
});

test("두뇌 없는 길: AI 리뷰가 없으면 NO_REVIEW·NO_APPROVAL, 사람 검토 기록 → 카드 승인·적용 → PASS — 거절 기록은 REJECTED", async () => {
  const w = await mergeWorld({ check: "pass", review: "none" });
  const g = gateOf(w);
  assert.equal(g.verdict, "HOLD");
  assert.deepEqual(g.reasons, ["NO_REVIEW", "NO_APPROVAL"]);
  const outsider = addPerson(w.app, { name: "남", role: "approver" }, "test");
  throwsCode(() => recordHumanReview(w.app, { projectId: w.projectId, path: w.path, person: outsider, via: web, seenGateHash: g.gateHash, verdict: "approve", checkedScope: "diff 전체" }), "FORBIDDEN");
  throwsCode(() => recordHumanReview(w.app, { projectId: w.projectId, path: w.path, person: w.owner, via: { channel: "cli", interactive: false }, seenGateHash: g.gateHash, verdict: "approve", checkedScope: "diff 전체" }), "FORBIDDEN");
  throwsCode(() => recordHumanReview(w.app, { projectId: w.projectId, path: w.path, person: w.owner, via: web, seenGateHash: `sha256:${"1".repeat(64)}`, verdict: "approve", checkedScope: "diff 전체" }), "CONFLICT");
  throwsCode(() => recordHumanReview(w.app, { projectId: w.projectId, path: w.path, person: w.owner, via: web, seenGateHash: g.gateHash, verdict: "merge", checkedScope: "diff 전체" }), "BAD_INPUT");

  const h = recordHumanReview(w.app, { projectId: w.projectId, path: w.path, person: w.owner, via: web, seenGateHash: g.gateHash, verdict: "approve", checkedScope: "diff 전체를 읽었다" });
  assert.equal(h.reviewer.identityVerified, true);
  assert.equal(h.checkReceiptIds.length, 1);
  // 사람 검토 기록은 리뷰를 채울 뿐 — 승인은 적용된 카드 답만이라 아직 보류다(명세 §5.10).
  const gh = gateOf(w);
  assert.equal(gh.verdict, "HOLD", "사람 검토 기록만으로 통과했다(적용된 승인 결정 없음)");
  assert.deepEqual(gh.reasons, [], "계약 칸(리뷰)은 사람 검토 기록으로 채워진다");
  assert.deepEqual(gh.blockers.map((b) => b.code), ["NO_APPLIED_APPROVAL"]);
  assert.equal(gh.evidence?.decision.effective, false);
  decide(w);
  const g2 = gateOf(w);
  assert.deepEqual([g2.verdict, g2.reasons, g2.blockers], ["PASS", [], []], JSON.stringify(g2.explain));
  assert.equal(g2.evidence?.humanReviews[0]?.fresh, true);
  assert.equal(g2.evidence?.humanReviews[0]?.selfReview, false, "주인은 이 커밋을 쓴 사람(Test)이 아니다");
  assert.equal(g2.evidence?.decision.effective, true);

  const h2 = recordHumanReview(w.app, { projectId: w.projectId, path: w.path, person: w.owner, via: web, seenGateHash: g2.gateHash, verdict: "reject", checkedScope: "다시 보니 문제" });
  assert.equal(h2.verdict, "reject");
  const g3 = gateOf(w);
  assert.equal(g3.verdict, "HOLD");
  assert.ok(g3.reasons.includes("REJECTED"), g3.reasons.join(","));
});

test("reject: 사람 검토 승인 기록이 있어도 카드 답이 접수만이면 HOLD(병합도 보류), 카드 거절을 사람 검토 승인으로 뒤집지 못한다", async () => {
  // ① 두뇌 없음 + 사람 검토 승인 + 카드 승인 접수만(적용 안 함) → 계약은 사람 검토를 승인으로 읽지만 게이트는 보류
  const w = await mergeWorld({ check: "pass", review: "none" });
  recordHumanReview(w.app, { projectId: w.projectId, path: w.path, person: w.owner, via: web, seenGateHash: gateOf(w).gateHash, verdict: "approve", checkedScope: "diff 전체를 읽었다" });
  decide(w, "approve", false);
  const g = gateOf(w);
  assert.deepEqual([g.verdict, g.reasons], ["HOLD", []], JSON.stringify(g.explain));
  assert.ok(g.blockers.some((b) => b.code === "NO_APPLIED_APPROVAL"), JSON.stringify(g.blockers));
  assert.equal(g.evidence?.decision.answer, null, "접수만 된 답을 적용된 답으로 보였다");
  assert.equal(g.evidence?.decision.effective, false);
  throwsCode(() => mergeNow(w.app, { projectId: w.projectId, path: w.path, person: w.owner, seenGateHash: g.gateHash, via: web }), "HOLD", /NO_APPLIED_APPROVAL/);
  assert.equal(oidOf(w.path, "refs/heads/main"), w.s.base, "적용된 승인 없이 main 이 움직였다");

  // ② AI 리뷰 통과 + 카드 거절 적용 → 같은 사람이 뒤에 사람 검토 승인을 남겨도(계약상 거절을 뒤집음) 게이트는 보류
  const r = await mergeWorld();
  decide(r, "reject");
  const before = gateOf(r);
  assert.ok(before.reasons.includes("REJECTED"), before.reasons.join(","));
  recordHumanReview(r.app, { projectId: r.projectId, path: r.path, person: r.owner, via: web, seenGateHash: before.gateHash, verdict: "approve", checkedScope: "다시 읽었다" });
  const g2 = gateOf(r);
  assert.deepEqual(g2.reasons, [], "대조: 계약은 같은 사람의 늦은 사람 검토 승인으로 거절을 뒤집는다");
  assert.equal(g2.verdict, "HOLD", "카드 거절이 사람 검토 기록으로 풀렸다");
  assert.ok(g2.blockers.some((b) => b.code === "NO_APPLIED_APPROVAL" && /REJECTED/.test(b.message)), JSON.stringify(g2.blockers));
  throwsCode(() => mergeNow(r.app, { projectId: r.projectId, path: r.path, person: r.owner, seenGateHash: g2.gateHash, via: web }), "HOLD");
  assert.equal(oidOf(r.path, "refs/heads/main"), r.s.base);
});

test("reject: 적용된 승인이라도 지금 정책에서 오래됐으면 '효력 없음' — 뱃지가 승인으로 보이지 않고 HOLD", async () => {
  const w = await mergeWorld();
  decide(w);
  const g = gateOf(w);
  assert.deepEqual([g.verdict, g.evidence?.decision.answer, g.evidence?.decision.effective], ["PASS", "approve", true]);
  pinPolicy(w.s.home, w.project.repos[0]?.rootCommit as string, policyText({ minRun: 2 }));
  const g2 = gateOf(w);
  assert.equal(g2.verdict, "HOLD");
  assert.equal(g2.evidence?.decision.answer, "approve", "적용된 답 자체는 남아 있다");
  assert.equal(g2.evidence?.decision.effective, false, "정책이 바뀐 옛 승인을 효력 있음으로 보였다");
});

test("자동 머지 길 없음(소스): mergeNow·recordHumanReview·resolveFinding 을 부르는 곳은 웹 API·CLI 의 merge 모듈뿐이다", () => {
  const root = join(import.meta.dirname, "..", "..", "src");
  const IMPORTS = /from\s+["'][./]*(?:merge\/)?merge\.ts["']/;
  const CALLS = /\b(?:mergeNow|recordHumanReview|resolveFinding)\b/;
  const hits = (src: string): boolean => IMPORTS.test(src) && CALLS.test(src);
  const files = (readdirSync(root, { recursive: true }) as string[]).filter((f) => f.endsWith(".ts")).map((f) => f.replace(/\\/g, "/"));
  const callers = files.filter((f) => f !== "merge/merge.ts" && hits(readFileSync(join(root, f), "utf8")));
  assert.deepEqual(callers.sort(), ["cli/merge.ts", "web/api/merge.ts"]);
  // reject: 하트비트·두뇌 쪽 사본이 병합을 부르면 걸린다
  assert.equal(hits(`import { mergeNow } from "../merge/merge.ts";\nmergeNow(app, req);\n`), true);
});

test("열린 필수 AI 지적은 HOLD — 사람이 '수용'으로 처리하면 풀린다, 두 번 처리·신원 미확인 처리 기록은 안 된다", async () => {
  const w = await mergeWorld({ check: "pass", review: "required-only" });
  decide(w);
  const g = gateOf(w);
  assert.equal(g.verdict, "HOLD");
  assert.ok(g.reasons.includes("REQUIRED_FINDING_OPEN"), g.reasons.join(","));
  const f = g.evidence?.openFindings[0];
  assert.ok(f !== undefined, "열린 필수 지적 목록이 비었다");
  const store = storeFor(commonDir(w.path));
  // 신원 미확인 처리 기록(파일로 직접 넣음)은 게이트가 쓰지 않는다
  assert.equal(saveResolution(store, { schemaVersion: 0, reviewId: f.reviewId, findingId: f.findingId, resolution: { kind: "accepted", reason: "몰래" }, by: { name: "누군가", identityVerified: false }, at: new Date().toISOString() }), true);
  assert.ok(gateOf(w).reasons.includes("REQUIRED_FINDING_OPEN"), "신원 미확인 처리로 지적이 풀렸다");
  throwsCode(() => resolveFinding(w.app, { projectId: w.projectId, path: w.path, person: w.owner, via: web, reviewId: f.reviewId, findingId: f.findingId, kind: "accepted", reason: "알고 받아들임" }), "CONFLICT");
  assert.equal(loadResolutions(store).items.length, 1);
});

test("지적 처리: 권한 있는 사람이 '수용'하면 REQUIRED_FINDING_OPEN 이 빠지고 PASS, 권한 없는 사람·없는 지적은 거절", async () => {
  const w = await mergeWorld({ check: "pass", review: "required-only" });
  decide(w);
  const f = gateOf(w).evidence?.openFindings[0];
  assert.ok(f !== undefined);
  const viewer = addPerson(w.app, { name: "보는이", role: "viewer" }, "test");
  throwsCode(() => resolveFinding(w.app, { projectId: w.projectId, path: w.path, person: viewer, via: web, reviewId: f.reviewId, findingId: f.findingId, kind: "accepted", reason: "x" }), "FORBIDDEN");
  throwsCode(() => resolveFinding(w.app, { projectId: w.projectId, path: w.path, person: w.owner, via: web, reviewId: f.reviewId, findingId: "f99", kind: "accepted", reason: "x" }), "NOT_FOUND");
  throwsCode(() => resolveFinding(w.app, { projectId: w.projectId, path: w.path, person: w.owner, via: web, reviewId: f.reviewId, findingId: f.findingId, kind: "ignore", reason: "x" }), "BAD_INPUT");
  const r = resolveFinding(w.app, { projectId: w.projectId, path: w.path, person: w.owner, via: web, reviewId: f.reviewId, findingId: f.findingId, kind: "accepted", reason: "알고 받아들임" });
  assert.equal(r.kind, "accepted");
  const g = gateOf(w);
  assert.deepEqual([g.verdict, g.reasons], ["PASS", []], JSON.stringify(g.explain));
  throwsCode(() => resolveFinding(w.app, { projectId: w.projectId, path: w.path, person: w.owner, via: web, reviewId: f.reviewId, findingId: f.findingId, kind: "fixed", reason: "다시" }), "CONFLICT");
});

test("reject: 실패한 검사·읽지 못한 기록 파일은 HOLD", async () => {
  const failed = await mergeWorld({ check: "fail", review: "clean" });
  decide(failed);
  const g = gateOf(failed);
  assert.equal(g.verdict, "HOLD");
  assert.ok(g.reasons.includes("NO_EVIDENCE"), g.reasons.join(","));

  const w = await mergeWorld();
  decide(w);
  assert.equal(gateOf(w).verdict, "PASS", "대조군");
  writeFileSync(join(storeFor(commonDir(w.path)).receipts, `${"0".repeat(40)}-broken.json`), "{ 깨짐");
  const g2 = gateOf(w);
  assert.equal(g2.verdict, "HOLD");
  assert.ok(g2.blockers.some((b) => b.code === "CORRUPT"), JSON.stringify(g2.blockers));
});

test("reject: 안전하지 않은 대상 가지 이름은 400, 없는 가지는 NO_TARGET(HOLD)", async () => {
  const w = await mergeWorld();
  for (const t of ["-x", "../evil", "refs/heads/a..b", "main.lock", "a//b", ".hidden", "a b"]) throwsCode(() => gateOf(w, { targetRef: t }), "BAD_INPUT");
  const g = gateOf(w, { targetRef: "release" });
  assert.equal(g.verdict, "HOLD");
  assert.deepEqual(g.blockers.map((b) => b.code), ["NO_TARGET"]);
  assert.deepEqual([...g.branches].sort(), ["refs/heads/feat", "refs/heads/main"], "없는 대상이어도 고를 가지 목록은 보여야 한다");
  // 다른 프로젝트의 이름으로 이 저장소를 부르면 거절
  const other = createProject(w.app, { name: "옆집" }, "test");
  throwsCode(() => mergeGate(w.app, { projectId: other.id, path: w.path }), "NOT_FOUND");
});
