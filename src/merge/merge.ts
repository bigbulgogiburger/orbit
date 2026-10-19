// 사람이 시키는 병합 — 웹 버튼(세션의 사람) 또는 `orbit merge run`(터미널에서 사람이 직접)만. 자동 머지 길은 없다:
// 하트비트·두뇌·메신저는 이 함수를 부르지 않고, 부르더라도 사람(person)·화면에서 본 판정 해시 없이는 아무것도 하지 않는다.
// 순서: 권한 → 판정 다시(해시가 본 것과 같아야) → PASS 일 때만 → 임시 worktree 에서 `git merge --no-ff`(Orbit 신원, 훅 끔)
//      → 결과 tree 가 판정 때와 같아야 → 대상 ref 를 기대한 옛 값일 때만 바꾼다(CAS). 대상 가지가 체크아웃돼 있으면 깨끗할 때만 빨리 감기.
// 같은 곳에 사람 검토 기록·AI 지적 처리(고쳤음·수용)도 둔다 — 둘 다 게이트 입력이고, 사람이 남길 때만 신원 확인됨이다.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HumanReview, MergeObservation } from "../contract/types.ts";
import type { App } from "../core/app.ts";
import { cleanupWork } from "../core/drain.ts";
import { newId } from "../core/app.ts";
import { audit } from "../core/audit.ts";
import { OrbitError, oneOfValue, text } from "../core/errors.ts";
import { type Person, canApprove, getProject } from "../org/projects.ts";
import { changeOf } from "../runner/change.ts";
import { type RepoContext, buildCurrent, readContext, resolvePolicyFor } from "../runner/context.ts";
import { tryGit } from "../runner/git.ts";
import { statusOf } from "../runner/status.ts";
import { loadReceipts, loadReviews } from "../runner/store.ts";
import { type GateRequest, type GateResult, type Range, checkedOutAt, isClean, judgeGate } from "./gate.ts";
import { saveHumanReview, saveMergeObservation, saveResolution } from "./records.ts";

/** 누가 어디서 시켰나. CLI 는 터미널에서 사람이 직접 칠 때(interactive)만 받는다. */
export type Via = { channel: "web" } | { channel: "cli"; interactive: boolean };

const ORBIT_IDENTITY = ["user.name=Orbit", "user.email=orbit@localhost", "commit.gpgsign=false"];
const HASH = /^sha256:[0-9a-f]{64}$/;

/** 사람·권한·경로 확인. viewer 는 프로젝트 구성원 역할과 상관없이 막는다. 비대화형 CLI 는 사람이 친 것이라 볼 수 없다. */
function mustBeHuman(app: App, person: Person | undefined, projectId: string, via: Via, what: string): Person {
  if (person === undefined || person === null || typeof person.id !== "string") throw new OrbitError("FORBIDDEN", `${what}는 사람만 할 수 있다`);
  if (via?.channel !== "web" && via?.channel !== "cli") throw new OrbitError("FORBIDDEN", `${what}는 웹 화면이나 터미널에서만 할 수 있다`);
  if (via.channel === "cli" && via.interactive !== true) throw new OrbitError("FORBIDDEN", `NOT_INTERACTIVE: ${what}는 사람이 터미널에서 직접 해야 한다(파이프·에이전트가 돌린 명령은 받지 않는다)`);
  if (person.role === "viewer") throw new OrbitError("FORBIDDEN", `${person.name} 은 보기만 하는 사람(viewer)이라 ${what}를 할 수 없다`);
  if (!canApprove(app, person.id, projectId)) throw new OrbitError("FORBIDDEN", `${person.name} 은 이 프로젝트의 결정 권한이 없다`);
  return person;
}

function seenHash(v: unknown): string {
  if (typeof v !== "string" || !HASH.test(v)) throw new OrbitError("BAD_INPUT", "화면에서 본 판정 해시(seenGateHash)가 없다");
  return v;
}

/**
 * 지금 다시 판정하고, 사람이 본 판정과 같은지 본다. 다르면 409(그 사이 바뀜).
 * 판정에 쓴 범위(저장소 문맥)도 돌려준다 — 뒤 단계는 저장소를 다시 읽지 않고 이 범위만 쓴다(본 커밋과 다른 커밋에 기록이 붙지 않게).
 */
function sameGate(app: App, req: GateRequest, seen: string): { gate: GateResult; range: Range | null } {
  const judged = judgeGate(app, req);
  const gate = judged.gate;
  if (gate.gateHash !== seen) throw new OrbitError("CONFLICT", "GATE_CHANGED: 화면에서 본 뒤 판정이 바뀌었다 — 새로 고쳐 다시 확인하세요", { gateHash: gate.gateHash, verdict: gate.verdict });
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

export function mergeNow(app: App, req: MergeRequest): MergeResult {
  const person = mustBeHuman(app, req.person, req.projectId, req.via, "병합");
  const seen = seenHash(req.seenGateHash);
  const { gate, range } = sameGate(app, req, seen);
  if (gate.verdict !== "PASS" || range === null || gate.targetOid === null || gate.head === null || gate.base === null || gate.resultTree === null) {
    throw new OrbitError("HOLD", `머지 게이트가 보류다: ${gate.explain.map((x) => x.code).join(", ") || "이유 모름"}`, { reasons: gate.reasons, blockers: gate.blockers });
  }
  const top = range.top;
  const old = gate.targetOid;
  const head = gate.head;
  const ref = gate.targetRef;

  // 대상 가지를 체크아웃한 작업 폴더가 있으면 — 더러우면 손대지 않고 거절, 깨끗하면 뒤에서 빨리 감기로 맞춘다.
  const wt = checkedOutAt(top, ref);
  if (wt !== null && !isClean(wt)) throw new OrbitError("CONFLICT", `작업 폴더(${wt})가 ${ref} 를 체크아웃한 채 커밋 안 한 변경이 있다 — 정리한 뒤 다시 하세요(작업 트리는 건드리지 않았다)`);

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
      const add = tryGit(top, ["worktree", "add", "--detach", "--quiet", tmpWt, old], { configs: [hooksOff] });
      if (add.status !== 0) throw new OrbitError("UNAVAILABLE", `임시 작업 폴더를 못 만들었다: ${add.stderr.trim().slice(0, 300)}`);
      added = true;
      const msg = [`orbit: ${head.slice(0, 12)} 를 ${ref} 에 합침`, `머지 게이트 통과 ${gate.gateHash} · 시킨 사람 ${person.name}`];
      const m = tryGit(tmpWt, ["merge", "--no-ff", "--no-edit", "--quiet", ...msg.flatMap((x) => ["-m", x]), head], { configs: [...ORBIT_IDENTITY, hooksOff, "merge.verifySignatures=false"] });
      if (m.status !== 0) {
        tryGit(tmpWt, ["merge", "--abort"], { configs: [hooksOff] });
        throw new OrbitError("HOLD", "CONFLICT: 실제로 합치다 충돌이 났다 — 다시 판정해야 한다(대상 가지는 그대로다)");
      }
      newOid = tryGit(tmpWt, ["rev-parse", "HEAD"]).stdout.trim();
      mergedTree = tryGit(tmpWt, ["rev-parse", "HEAD^{tree}"]).stdout.trim();
      const parents = tryGit(tmpWt, ["rev-list", "--parents", "-n", "1", "HEAD"]).stdout.trim().split(/\s+/).slice(1);
      if (mergedTree !== gate.resultTree) throw new OrbitError("HOLD", "RECHECK_REQUIRED: 합친 결과 tree 가 판정 때와 다르다 — 다시 판정해야 한다(대상 가지는 그대로다)");
      if (parents.length !== 2 || parents[0] !== old || parents[1] !== head) throw new OrbitError("HOLD", "합친 커밋의 부모가 예상과 다르다 — 대상 가지는 그대로다");
    } finally {
      // 병합 커밋은 저장소 객체로 남는다 — 임시 작업 폴더만 지운다.
      if (added) {
        try { cleanupWork(() => tryGit(top, ["worktree", "remove", "--force", tmpWt], { configs: [hooksOff] })); }
        catch { /* 폴더 정리와 prune은 별도로 계속한다 */ }
      }
    }

    req.beforeRef?.();

    // 대상 ref 바꾸기 — 기대한 옛 값일 때만(CAS).
    let synced: string | null = null;
    const wtNow = checkedOutAt(top, ref);
    if (wtNow === null) {
      const u = tryGit(top, ["update-ref", "-m", `orbit merge ${head.slice(0, 12)}`, ref, newOid, old]);
      if (u.status !== 0) throw new OrbitError("CONFLICT", `TARGET_MOVED: ${ref} 가 그 사이 움직였다 — 바꾸지 않았다. 새로 고쳐 다시 판정하세요`);
    } else {
      // 체크아웃된 가지: 작업 트리를 그 가지와 함께 빨리 감기로 맞춘다. 더러워졌거나 대상이 움직였으면 손대지 않는다.
      const tip = tryGit(top, ["rev-parse", "--verify", "--quiet", ref]).stdout.trim();
      if (tip !== old) throw new OrbitError("CONFLICT", `TARGET_MOVED: ${ref} 가 그 사이 움직였다 — 바꾸지 않았다. 새로 고쳐 다시 판정하세요`);
      if (!isClean(wtNow)) throw new OrbitError("CONFLICT", `작업 폴더(${wtNow})에 커밋 안 한 변경이 생겼다 — 바꾸지 않았다`);
      const ff = tryGit(wtNow, ["merge", "--ff-only", "--quiet", newOid], { configs: [hooksOff] });
      if (ff.status !== 0) throw new OrbitError("CONFLICT", `작업 폴더(${wtNow})를 빨리 감기로 맞추지 못했다 — ${ref} 는 그대로다: ${ff.stderr.trim().slice(0, 200)}`);
      const after = tryGit(top, ["rev-parse", "--verify", "--quiet", ref]).stdout.trim();
      if (after !== newOid) throw new OrbitError("CONFLICT", `${ref} 가 예상한 병합 커밋이 아니다 — 'git log' 로 확인하세요`);
      synced = wtNow;
    }
    return recordMerge(app, req, person, gate, range.ctx, { newOid, mergedTree, synced });
  } finally {
    try {
      rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      /* 임시 폴더 정리 실패는 병합 결과를 바꾸지 않는다 */
    }
    try { cleanupWork(() => tryGit(top, ["worktree", "prune"])); }
    catch { /* 폴더 정리 뒤 등록 정리를 별도로 시도한다 */ }
  }
}

/** 병합 관측(계약 MergeObservation)·감사·화면 갱신. */
function recordMerge(app: App, req: MergeRequest, person: Person, gate: GateResult, ctx: RepoContext, r: { newOid: string; mergedTree: string; synced: string | null }): MergeResult {
  const head = gate.head as string;
  const base = gate.base as string;
  const old = gate.targetOid as string;
  const ref = gate.targetRef;
  const obs: MergeObservation = {
    schemaVersion: 0,
    changeId: gate.changeId ?? changeOf(ctx).id,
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
 * 사람이 이 변경(head tree·patch-id·정책)을 직접 봤다는 기록 — 계약 HumanReview. 승인 기록은 이 변경의 검사 영수증을 가리켜야 한다.
 * 화면에서 본 판정과 지금 판정이 같아야 남긴다(그 사이 새 커밋이 오면 409).
 */
export function recordHumanReview(app: App, req: HumanReviewRequest): HumanReview {
  const person = mustBeHuman(app, req.person, req.projectId, req.via, "사람 검토 기록");
  const verdict = oneOfValue(req.verdict, ["approve", "reject"] as const, "검토 결과");
  const checkedScope = text(req.checkedScope, "확인한 범위", { max: 200 });
  const { gate, range } = sameGate(app, req, seenHash(req.seenGateHash));
  if (range === null) throw new OrbitError("HOLD", `변경을 읽지 못했다: ${gate.blockers.map((b) => b.message).join(" · ")}`);
  const ctx = range.ctx;
  const pol = resolvePolicyFor(ctx, app.home);
  if (!pol.ok) throw new OrbitError("HOLD", `정책을 읽지 못했다(${pol.code}): ${pol.message}`);
  // 본 판정의 정책과 지금 정책이 다르면(그 사이 고정본이 바뀜) 남기지 않는다.
  if (gate.policy === null || pol.value.contract.fingerprint !== gate.policy.fingerprint) throw new OrbitError("CONFLICT", "GATE_CHANGED: 판정 뒤 검사 정책이 바뀌었다 — 새로 고쳐 다시 확인하세요");
  if (ctx.patchId === "unknown") throw new OrbitError("HOLD", "변경 내용(patch-id)을 읽지 못했다 — 빈 변경에는 검토를 남기지 않는다");
  const change = changeOf(ctx);
  const st = statusOf(
    loadReceipts(ctx.store).receipts.filter((r) => r.changeId === change.id),
    buildCurrent(ctx, pol.value.contract.fingerprint),
  );
  const receiptIds = st.receiptId === null || st.state === "STALE" ? [] : [st.receiptId];
  if (verdict === "approve" && receiptIds.length === 0) throw new OrbitError("HOLD", "이 변경의 최신 검사 영수증이 없다 — 먼저 검사한 뒤 검토를 남기세요");
  const author = tryGit(ctx.top, ["log", "-1", "--format=%an", ctx.headCommit]).stdout.trim();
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
  if (!saveHumanReview(ctx.store, review)) throw new OrbitError("CONFLICT", "같은 id 의 검토 기록이 이미 있다 — 다시 시도하세요");
  audit(app, `person:${person.id}`, "merge.human-review", `repo:${ctx.repo.rootCommit}`, { projectId: req.projectId, id: review.id, verdict, head: ctx.headCommit, channel: req.via.channel });
  app.bus.emit("review", { id: review.id, projectId: req.projectId });
  return review;
}

// ── AI 지적 처리(고쳤음·수용) ──

export type ResolveRequest = { projectId: string; path: string; person: Person; via: Via; reviewId: unknown; findingId: unknown; kind: unknown; reason: unknown };

/** AI 리뷰의 지적 하나를 사람이 "고쳤음" 또는 "수용"으로 처리한다. 지적마다 한 번만(먼저 남긴 것이 이긴다). */
export function resolveFinding(app: App, req: ResolveRequest): { reviewId: string; findingId: string; kind: "fixed" | "accepted" } {
  const person = mustBeHuman(app, req.person, req.projectId, req.via, "지적 처리");
  const kind = oneOfValue(req.kind, ["fixed", "accepted"] as const, "처리");
  const reason = text(req.reason, "처리 이유", { max: 300 });
  if (typeof req.reviewId !== "string" || !/^[A-Za-z0-9._-]{1,120}$/.test(req.reviewId)) throw new OrbitError("BAD_INPUT", "리뷰 id 모양이 아니다");
  if (typeof req.findingId !== "string" || !/^[A-Za-z0-9._-]{1,60}$/.test(req.findingId)) throw new OrbitError("BAD_INPUT", "지적 id 모양이 아니다");
  // 지적 처리는 서랍만 쓴다 — 대상 가지·base 를 몰라도 된다. 이 프로젝트의 저장소인지만 확인한다.
  const read = readContext({ repoDir: req.path, home: app.home });
  if (!read.ok) throw new OrbitError(read.code === "NOT_APPROVED" ? "FORBIDDEN" : "BAD_INPUT", read.message);
  if (!getProject(app, req.projectId).repos.some((r) => r.rootCommit === read.ctx.repo.rootCommit)) throw new OrbitError("NOT_FOUND", "이 프로젝트에 붙은 저장소가 아니다");
  const store = read.ctx.store;
  const review = loadReviews(store).reviews.find((r) => r.id === req.reviewId);
  if (review === undefined) throw new OrbitError("NOT_FOUND", "그런 AI 리뷰가 없다");
  const finding = review.findings.find((f) => f.id === req.findingId);
  if (finding === undefined) throw new OrbitError("NOT_FOUND", "그런 지적이 없다");
  if (finding.resolution !== null) throw new OrbitError("CONFLICT", "이미 처리된 지적이다");
  const ok = saveResolution(store, { schemaVersion: 0, reviewId: review.id, findingId: finding.id, resolution: { kind, reason }, by: { name: person.name, identityVerified: true }, at: app.now().toISOString() });
  if (!ok) throw new OrbitError("CONFLICT", "이미 처리된 지적이다(먼저 남긴 처리가 그대로다)");
  audit(app, `person:${person.id}`, "merge.resolve", `review:${review.id}`, { projectId: req.projectId, findingId: finding.id, kind, channel: req.via.channel });
  app.bus.emit("review", { id: review.id, projectId: req.projectId });
  return { reviewId: review.id, findingId: finding.id, kind };
}
