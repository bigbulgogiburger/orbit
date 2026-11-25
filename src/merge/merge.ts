// 사람이 시키는 병합 - 웹 버튼(세션의 사람) 또는 `orbit merge run`(터미널에서 사람이 직접)만. 자동 머지 길은 없다:
// 하트비트·두뇌·메신저는 이 함수를 부르지 않고, 부르더라도 사람(person)·화면에서 본 판정 해시 없이는 아무것도 하지 않는다.
// 순서: 권한 → 판정 다시(해시가 본 것과 같아야) → PASS 일 때만 → 임시 worktree 에서 `git merge --no-ff`(Orbit 신원, 훅 끔)
//      → 결과 tree 가 판정 때와 같아야 → 대상 ref 를 기대한 옛 값일 때만 바꾼다(CAS). 대상 가지가 체크아웃돼 있으면 깨끗할 때만 빨리 감기.
// 같은 곳에 사람 검토 기록·AI 지적 처리(고쳤음·수용)도 둔다 - 둘 다 게이트 입력이고, 사람이 남길 때만 신원 확인됨이다.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HumanReview, MergeObservation } from "../contract/types.ts";
import type { App } from "../core/app.ts";
import { cleanupWork } from "../core/drain.ts";
import { newId } from "../core/app.ts";
import { audit } from "../core/audit.ts";
import { OrbitError, oneOfValue, text } from "../core/errors.ts";
import { type Person, canApprove, getPerson, getProject } from "../org/projects.ts";
import { changeOf } from "../runner/change.ts";
import { type RepoContext, buildCurrent, contextApproved, readContext, resolvePolicyFor } from "../runner/context.ts";
import { type GitResult, tryGitAsync as tryGit, tryGit as tryGitSync } from "../runner/git.ts";
import { normalizePath } from "../runner/repos.ts";
import { statusOf } from "../runner/status.ts";
import { loadReceipts, loadReviews } from "../runner/store.ts";
import { type GateRequest, type GateResult, type Range, checkedOutAt, checkedOutAtSync, isClean, isCleanSync, judgeGate } from "./gate.ts";
import { saveHumanReview, saveMergeObservation, saveResolution } from "./records.ts";

/** 누가 어디서 시켰나. CLI 는 터미널에서 사람이 직접 칠 때(interactive)만 받는다. */
export type Via = { channel: "web" } | { channel: "cli"; interactive: boolean };

const ORBIT_IDENTITY = ["user.name=Orbit", "user.email=orbit@localhost", "commit.gpgsign=false"];
const HASH = /^sha256:[0-9a-f]{64}$/;

/** 사람·권한·경로 확인. viewer 는 프로젝트 구성원 역할과 상관없이 막는다. 비대화형 CLI 는 사람이 친 것이라 볼 수 없다. */
export function mustBeHuman(app: App, person: Person | undefined, projectId: string, via: Via, what: string): Person {
  if (person === undefined || person === null || typeof person.id !== "string") throw new OrbitError("FORBIDDEN", `${what} - 사람만 할 수 있어요`);
  if (via?.channel !== "web" && via?.channel !== "cli") throw new OrbitError("FORBIDDEN", `${what} - 웹 화면이나 터미널에서만 할 수 있어요`);
  if (via.channel === "cli" && via.interactive !== true) throw new OrbitError("FORBIDDEN", `NOT_INTERACTIVE: ${what} - 사람이 터미널에서 직접 해야 해요(파이프·에이전트가 돌린 명령은 받지 않아요)`);
  const current = getPerson(app, person.id);
  if (current.role === "viewer") throw new OrbitError("FORBIDDEN", `보기만 할 수 있는 계정이라 할 수 없어요 - ${what}`);
  if (!canApprove(app, person.id, projectId)) throw new OrbitError("FORBIDDEN", `${person.name} 님은 이 프로젝트의 결정 권한이 없어요`);
  return current;
}

function seenHash(v: unknown): string {
  if (typeof v !== "string" || !HASH.test(v)) throw new OrbitError("BAD_INPUT", "화면에서 본 판정 해시(seenGateHash)가 없어요");
  return v;
}

/**
 * 지금 다시 판정하고, 사람이 본 판정과 같은지 본다. 다르면 409(그 사이 바뀜).
 * 판정에 쓴 범위(저장소 문맥)도 돌려준다 - 뒤 단계는 저장소를 다시 읽지 않고 이 범위만 쓴다(본 커밋과 다른 커밋에 기록이 붙지 않게).
 */
async function sameGate(app: App, req: GateRequest, seen: string): Promise<{ gate: GateResult; range: Range | null }> {
  const judged = (await judgeGate(app, req));
  const gate = judged.gate;
  if (gate.gateHash !== seen) throw new OrbitError("CONFLICT", "GATE_CHANGED: 화면에서 본 뒤 판정이 바뀌었어요 - 새로 고쳐 다시 확인하세요", { gateHash: gate.gateHash, verdict: gate.verdict });
  return judged;
}

export type MergeRequest = GateRequest & {
  person: Person;
  seenGateHash: unknown;
  via: Via;
  /** 시험용: 병합 커밋을 만든 뒤 대상 ref 를 바꾸기 직전에 부른다(그 사이 대상이 움직이는 경우를 만든다). */
  beforeRef?: () => void;
};

export type MergeResult = {
  targetRef: string;
  oldOid: string;
  newOid: string;
  mergedTree: string;
  head: string;
  base: string;
  /** 대상 가지를 체크아웃한 작업 폴더를 빨리 감기로 맞췄으면 그 경로. */
  syncedWorktree: string | null;
  gateHash: string;
};

const mergesInProgress = new Set<string>();

export async function mergeNow(app: App, req: MergeRequest): Promise<MergeResult> {
  const person = mustBeHuman(app, req.person, req.projectId, req.via, "merge");
  const seen = seenHash(req.seenGateHash);
  const { gate, range } = (await sameGate(app, req, seen));
  if (gate.verdict !== "PASS" || range === null || gate.targetOid === null || gate.head === null || gate.base === null || gate.resultTree === null) {
    throw new OrbitError("HOLD", `머지 게이트가 보류예요: ${gate.explain.map((x) => x.code).join(", ") || "이유 모름"}`, { reasons: gate.reasons, blockers: gate.blockers });
  }
  // 여러 branch와 연결 worktree가 같은 Git 저장소를 쓴다.
  const key = normalizePath(range.ctx.store.dir);
  if (mergesInProgress.has(key)) throw new OrbitError("CONFLICT", "MERGE_IN_PROGRESS: 이 저장소에서 merge가 이미 진행 중이에요. 끝난 뒤 다시 눌러 주세요.");
  mergesInProgress.add(key);
  try {
    return await mergePrepared(app, req, person, seen, { ...gate, targetOid: gate.targetOid, head: gate.head }, range);
  } finally {
    mergesInProgress.delete(key);
  }
}

async function mergePrepared(app: App, req: MergeRequest, person: Person, seen: string, gate: GateResult & { targetOid: string; head: string }, range: Range): Promise<MergeResult> {
  const top = range.top;
  const old = gate.targetOid;
  const head = gate.head;
  const ref = gate.targetRef;

  // 대상 가지를 체크아웃한 작업 폴더가 있으면 - 더러우면 손대지 않고 거절, 깨끗하면 뒤에서 빨리 감기로 맞춘다.
  const wt = (await checkedOutAt(top, ref));
  if (wt !== null && !(await isClean(wt))) throw new OrbitError("CONFLICT", `작업 폴더(${wt})가 ${ref} 를 체크아웃한 채 커밋 안 한 변경이 있어요 - 정리한 뒤 다시 하세요(작업 트리는 건드리지 않았어요)`);

  const work = mkdtempSync(join(tmpdir(), "orbit-merge-"));
  const tmpWt = join(work, "w");
  const noHooks = join(work, "no-hooks");
  mkdirSync(noHooks);
  // 내 저장소·작업 폴더에 심긴 훅이 내 권한으로 돌지 않게 빈 훅 폴더를 준다.
  const hooksOff = `core.hooksPath=${noHooks}`;
  try {
    let added = false;
    let newOid: string;
    let mergedTree: string;
    try {
      const add = tryGitSync(top, ["worktree", "add", "--detach", "--quiet", tmpWt, old], { configs: [hooksOff] });
      if (add.status !== 0) throw new OrbitError("UNAVAILABLE", `임시 작업 폴더를 못 만들었어요: ${add.stderr.trim().slice(0, 300)}`);
      added = true;
      const msg = [`orbit: ${head.slice(0, 12)} 를 ${ref} 에 합침`, `머지 게이트 통과 ${gate.gateHash} · 시킨 사람 ${person.name}`];
      const m = tryGitSync(tmpWt, ["merge", "--no-ff", "--no-edit", "--quiet", ...msg.flatMap((x) => ["-m", x]), head], { configs: [...ORBIT_IDENTITY, hooksOff, "merge.verifySignatures=false"] });
      if (m.status !== 0) {
        cleanupWork(() => tryGitSync(tmpWt, ["merge", "--abort"], { configs: [hooksOff] }));
        throw new OrbitError("HOLD", "CONFLICT: 실제로 합치다 충돌이 났어요 - 다시 판정해야 해요(대상 branch 는 그대로예요)");
      }
      newOid = (await tryGit(tmpWt, ["rev-parse", "HEAD"])).stdout.trim();
      mergedTree = (await tryGit(tmpWt, ["rev-parse", "HEAD^{tree}"])).stdout.trim();
      const parents = (await tryGit(tmpWt, ["rev-list", "--parents", "-n", "1", "HEAD"])).stdout.trim().split(/\s+/).slice(1);
      if (mergedTree !== gate.resultTree) throw new OrbitError("HOLD", "RECHECK_REQUIRED: 합친 결과 tree 가 판정 때와 달라요 - 다시 판정해야 해요(대상 branch 는 그대로예요)");
      if (parents.length !== 2 || parents[0] !== old || parents[1] !== head) throw new OrbitError("HOLD", "합친 커밋의 부모가 예상과 달라요 - 대상 branch 는 그대로예요");
    } finally {
      // 병합 커밋은 저장소 객체로 남는다 - 임시 작업 폴더만 지운다.
      if (added) {
        try { cleanupWork(() => tryGitSync(top, ["worktree", "remove", "--force", tmpWt], { configs: [hooksOff] })); }
        catch { /* 폴더 정리와 prune은 별도로 계속한다 */ }
      }
    }

    // 모든 준비 조회 뒤, 실제 ref 쓰기 직전에 승인·정책·리뷰·범위를 다시 확인한다.
    const beforeWrite = (): void => {
      mustBeHuman(app, req.person, req.projectId, req.via, "merge"); // GUARD:orb79-final-admit
      if (!contextApproved(range.ctx, app.home)) throw new OrbitError("FORBIDDEN", "저장소 승인이 철회됐어요");
    };

    // 기록에 필요한 값도 쓰기 전에 준비한다. 쓰기가 끝난 뒤 취소돼도 새 Git 조회 없이 기록할 수 있게.
    const changeId = gate.changeId ?? (await changeOf(range.ctx)).id;
    // 대상 ref 바꾸기 - 기대한 옛 값일 때만(CAS).
    let synced: string | null = null;
    await sameGate(app, req, seen);
    // 여기서 ref 쓰기·실제 값 확인·관측·감사 기록까지 await 없이 끝낸다.
    req.beforeRef?.(); // GUARD:orb79-target-recheck
    const wtNow = checkedOutAtSync(top, ref);
    if (wtNow === null) {
      beforeWrite();
      const u = tryGitSync(top, ["update-ref", "-m", `orbit merge ${head.slice(0, 12)}`, ref, newOid, old]);
      if (u.status !== 0) verifyRefWrite(top, ref, old, newOid, u, true); // GUARD:orb79-r2-ref-reconcile
    } else {
      // 체크아웃된 가지: 작업 트리를 그 가지와 함께 빨리 감기로 맞춘다. 더러워졌거나 대상이 움직였으면 손대지 않는다.
      const tip = tryGitSync(top, ["rev-parse", "--verify", "--quiet", ref]).stdout.trim();
      if (tip !== old) throw new OrbitError("CONFLICT", `TARGET_MOVED: ${ref} 가 그 사이 움직였어요 - 바꾸지 않았어요. 새로 고쳐 다시 판정하세요`);
      if (!isCleanSync(wtNow)) throw new OrbitError("CONFLICT", `작업 폴더(${wtNow})에 커밋 안 한 변경이 생겼어요 - 바꾸지 않았어요`);
      beforeWrite();
      const ff = tryGitSync(wtNow, ["merge", "--ff-only", "--quiet", newOid], { configs: [hooksOff] });
      verifyRefWrite(top, ref, old, newOid, ff, false);
      synced = wtNow;
    }
    return recordMerge(app, req, person, gate, range.ctx, { changeId, newOid, mergedTree, synced }); // GUARD:orb79-r3-record-span
  } finally {
    try {
      rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      /* 임시 폴더 정리 실패는 병합 결과를 바꾸지 않는다 */
    }
    try { cleanupWork(() => tryGitSync(top, ["worktree", "prune"])); }
    catch { /* 폴더 정리 뒤 등록 정리를 별도로 시도한다 */ }
  }
}

/** 쓰기 결과를 모르면 취소되지 않는 조회로 실제 ref를 읽는다. 새 값만 성공, 옛 값만 미변경, 나머지는 모름이다. */
function verifyRefWrite(top: string, ref: string, old: string, next: string, result: GitResult, cas: boolean): void {
  const after = cleanupWork(() => tryGitSync(top, ["rev-parse", "--verify", "--quiet", ref])); // GUARD:orb79-r2-post-write-read
  const observed = after.stdout.trim();
  if (after.status === 0 && observed === next) return; // GUARD:orb79-r2-observed-new
  // Git이 CAS 비교 실패를 명시했으면 우리가 쓴 것은 아니다. 다른 실패/알 수 없는 종료에는 이 추론을 쓰지 않는다.
  const definiteCasFailure = cas && result.status !== null && result.status !== 0 && result.stderr.includes(`cannot lock ref '${ref}': is at `) && result.stderr.includes(`but expected ${old}`);
  if (after.status === 0 && (observed === old || definiteCasFailure)) throw new OrbitError("CONFLICT", `TARGET_MOVED: ${ref} 쓰기가 반영되지 않았어요 - 새로 고쳐 다시 판정하세요`);
  throw new OrbitError("HOLD", `MERGE_RESULT_UNKNOWN: merge 뒤 ${ref} 의 최종 상태를 확인하지 못했어요 - 'git log' 와 작업 폴더를 확인하세요`, { targetRef: ref, expectedOld: old, expectedNew: next, observed: after.status === 0 ? observed : null }); // GUARD:orb79-r2-unknown-ref
}

/** 병합 관측(계약 MergeObservation)·감사·화면 갱신. */
function recordMerge(app: App, req: MergeRequest, person: Person, gate: GateResult, ctx: RepoContext, r: { changeId: string; newOid: string; mergedTree: string; synced: string | null }): MergeResult {
  const head = gate.head as string;
  const base = gate.base as string;
  const old = gate.targetOid as string;
  const ref = gate.targetRef;
  const obs: MergeObservation = {
    schemaVersion: 0,
    changeId: r.changeId,
    repo: ctx.repo,
    targetRef: ref,
    oldOid: old,
    newOid: r.newOid,
    mergedTree: r.mergedTree,
    via: "orbit-merge",
    provenance: "self-reported",
    at: app.now().toISOString(),
    adapter: null,
  };
  saveMergeObservation(ctx.store, obs);
  audit(app, `person:${person.id}`, "merge.run", `repo:${ctx.repo.rootCommit}`, { projectId: req.projectId, targetRef: ref, oldOid: old, newOid: r.newOid, head, base, gateHash: gate.gateHash, channel: req.via.channel });
  app.bus.emit("merge", { id: r.newOid, projectId: req.projectId });
  return { targetRef: ref, oldOid: old, newOid: r.newOid, mergedTree: r.mergedTree, head, base, syncedWorktree: r.synced, gateHash: gate.gateHash };
}

// ── 사람 검토 기록 ──

export type HumanReviewRequest = GateRequest & { person: Person; via: Via; seenGateHash: unknown; verdict: unknown; checkedScope: unknown };

/**
 * 사람이 이 변경(head tree·patch-id·정책)을 직접 봤다는 기록 - 계약 HumanReview. 승인 기록은 이 변경의 검사 영수증을 가리켜야 한다.
 * 화면에서 본 판정과 지금 판정이 같아야 남긴다(그 사이 새 커밋이 오면 409).
 */
export async function recordHumanReview(app: App, req: HumanReviewRequest): Promise<HumanReview> {
  const person = mustBeHuman(app, req.person, req.projectId, req.via, "사람 검토 기록");
  const verdict = oneOfValue(req.verdict, ["approve", "reject"] as const, "검토 결과");
  const checkedScope = text(req.checkedScope, "확인한 범위", { max: 200 });
  const { gate, range } = (await sameGate(app, req, seenHash(req.seenGateHash)));
  if (range === null) throw new OrbitError("HOLD", `변경을 읽지 못했어요: ${gate.blockers.map((b) => b.message).join(" · ")}`);
  const ctx = range.ctx;
  const pol = (await resolvePolicyFor(ctx, app.home));
  if (!pol.ok) throw new OrbitError("HOLD", `정책을 읽지 못했어요(${pol.code}): ${pol.message}`);
  // 본 판정의 정책과 지금 정책이 다르면(그 사이 고정본이 바뀜) 남기지 않는다.
  if (gate.policy === null || pol.value.contract.fingerprint !== gate.policy.fingerprint) throw new OrbitError("CONFLICT", "GATE_CHANGED: 판정 뒤 검사 정책이 바뀌었어요 - 새로 고쳐 다시 확인하세요");
  if (ctx.patchId === "unknown") throw new OrbitError("HOLD", "변경 내용(patch-id)을 읽지 못했어요 - 빈 변경에는 검토를 남기지 않아요");
  const change = (await changeOf(ctx));
  const st = statusOf(
    loadReceipts(ctx.store).receipts.filter((r) => r.changeId === change.id),
    buildCurrent(ctx, pol.value.contract.fingerprint),
  );
  const receiptIds = st.receiptId === null || st.state === "STALE" ? [] : [st.receiptId];
  if (verdict === "approve" && receiptIds.length === 0) throw new OrbitError("HOLD", "이 변경의 최신 검사 기록이 없어요 - 먼저 검사한 뒤 검토를 남기세요");
  const author = (await tryGit(ctx.top, ["log", "-1", "--format=%an", ctx.headCommit])).stdout.trim();
  const review: HumanReview = {
    schemaVersion: 0,
    id: newId("hrv", app.now()),
    changeId: change.id,
    provenance: "human-decision",
    reviewer: { name: person.name, selfReview: author !== "" && author === person.name, identityVerified: true },
    subject: { repo: ctx.repo, baseCommit: ctx.baseCommit, headCommit: ctx.headCommit, tree: ctx.headTree, patchId: ctx.patchId, policyFingerprint: pol.value.contract.fingerprint },
    checkedScope,
    checkReceiptIds: receiptIds,
    findings: [],
    verdict,
    at: app.now().toISOString(),
  };
  await sameGate(app, req, seenHash(req.seenGateHash));
  mustBeHuman(app, req.person, req.projectId, req.via, "사람 검토 기록");
  if (!contextApproved(ctx, app.home)) throw new OrbitError("FORBIDDEN", "저장소 승인이 철회됐어요");
  if (!saveHumanReview(ctx.store, review)) throw new OrbitError("CONFLICT", "같은 id 의 검토 기록이 이미 있어요 - 다시 시도하세요");
  audit(app, `person:${person.id}`, "merge.human-review", `repo:${ctx.repo.rootCommit}`, { projectId: req.projectId, id: review.id, verdict, head: ctx.headCommit, channel: req.via.channel });
  app.bus.emit("review", { id: review.id, projectId: req.projectId });
  return review;
}

// ── AI 지적 처리(고쳤음·수용) ──

export type ResolveRequest = { projectId: string; path: string; person: Person; via: Via; reviewId: unknown; findingId: unknown; kind: unknown; reason: unknown };

/** AI 리뷰의 지적 하나를 사람이 "고쳤음" 또는 "수용"으로 처리한다. 지적마다 한 번만(먼저 남긴 것이 이긴다). */
export async function resolveFinding(app: App, req: ResolveRequest): Promise<{ reviewId: string; findingId: string; kind: "fixed" | "accepted" }> {
  const person = mustBeHuman(app, req.person, req.projectId, req.via, "지적 처리");
  const kind = oneOfValue(req.kind, ["fixed", "accepted"] as const, "처리");
  const reason = text(req.reason, "처리 이유", { max: 300 });
  if (typeof req.reviewId !== "string" || !/^[A-Za-z0-9._-]{1,120}$/.test(req.reviewId)) throw new OrbitError("BAD_INPUT", "리뷰 번호가 올바르지 않아요");
  if (typeof req.findingId !== "string" || !/^[A-Za-z0-9._-]{1,60}$/.test(req.findingId)) throw new OrbitError("BAD_INPUT", "지적 번호가 올바르지 않아요");
  // 지적 처리는 서랍만 쓴다 - 대상 가지·base 를 몰라도 된다. 이 프로젝트의 저장소인지만 확인한다.
  const read = (await readContext({ repoDir: req.path, home: app.home }));
  if (!read.ok) throw new OrbitError(read.code === "NOT_APPROVED" ? "FORBIDDEN" : "BAD_INPUT", read.message);
  if (!getProject(app, req.projectId).repos.some((r) => r.rootCommit === read.ctx.repo.rootCommit)) throw new OrbitError("NOT_FOUND", "이 프로젝트에 붙은 저장소가 아니에요");
  mustBeHuman(app, req.person, req.projectId, req.via, "지적 처리");
  if (!contextApproved(read.ctx, app.home)) throw new OrbitError("FORBIDDEN", "저장소 승인이 철회됐어요");
  const store = read.ctx.store;
  const review = loadReviews(store).reviews.find((r) => r.id === req.reviewId);
  if (review === undefined) throw new OrbitError("NOT_FOUND", "그런 AI 리뷰가 없어요");
  const finding = review.findings.find((f) => f.id === req.findingId);
  if (finding === undefined) throw new OrbitError("NOT_FOUND", "그런 지적이 없어요");
  if (finding.resolution !== null) throw new OrbitError("CONFLICT", "이미 처리된 지적이에요");
  const ok = saveResolution(store, { schemaVersion: 0, reviewId: review.id, findingId: finding.id, resolution: { kind, reason }, by: { name: person.name, identityVerified: true }, at: app.now().toISOString() });
  if (!ok) throw new OrbitError("CONFLICT", "이미 처리된 지적이에요(먼저 남긴 처리가 그대로예요)");
  audit(app, `person:${person.id}`, "merge.resolve", `review:${review.id}`, { projectId: req.projectId, findingId: finding.id, kind, channel: req.via.channel });
  app.bus.emit("review", { id: review.id, projectId: req.projectId });
  return { reviewId: review.id, findingId: finding.id, kind };
}
