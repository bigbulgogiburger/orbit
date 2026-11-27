// 로컬 머지 게이트 - 병합 직전에 목표 ref·base/head/tree·정책·기록을 다시 읽고, 계약의 judgeMergeGate 로만 판정한다.
// 입력: 검사 영수증 · AI 리뷰(사람의 지적 처리를 겹친 것) · 사람 검토 기록 · **적용된** 결정(loadEffectiveDecisionEvents - 접수만 된 답은 빠진다).
// 계약 판정이 PASS 이고 게이트 밖 막힘(충돌·읽지 못한 기록·대상 없음…)이 하나도 없을 때만 PASS. 모르면 HOLD(fail-closed).
// 판정 해시(gateHash)는 사람이 본 판정의 지문이다 - 병합 요청은 이 해시를 다시 보내야 하고, 그 사이 바뀌었으면 거절한다.
import { freshnessOf, sameRepo } from "../contract/freshness.ts";
import { judgeMergeGate } from "../contract/judge.ts";
import type { Current, DecisionEvent, HoldReason, MergeGateInput } from "../contract/types.ts";
import type { App } from "../core/app.ts";
import { OrbitError } from "../core/errors.ts";
import { carried, type OrderWait, orderWaits, waitText } from "../org/order.ts";
import { getProject, repoBranch } from "../org/projects.ts";
import { loadAgents } from "../runner/agents.ts";
import { changeOf } from "../runner/change.ts";
import { type RepoContext, readContext, resolvePolicyFor } from "../runner/context.ts";
import { cardIdOf, loadCard, loadEffectiveDecisionEvents } from "../runner/decisions.ts";
import { resolveCommitAsync as resolveCommit, sha256, toplevelAsync as toplevel, tryGitAsync as tryGit, tryGit as tryGitSync } from "../runner/git.ts";
import { currentForDiff } from "../runner/review.ts";
import { policyUnchanged } from "../runner/policy.ts";
import { MAX_FINDING_TEXT } from "../runner/review-parse.ts";
import { chooseReviewProfile, otherProfileOpenFindings } from "../runner/review-profile.ts";
import { reviewStatusOf } from "../runner/review-status.ts";
import { statusOf } from "../runner/status.ts";
import { loadReceipts, loadReviews } from "../runner/store.ts";
import { loadHumanReviews, loadMergeObservations, loadResolutions, withResolutions } from "./records.ts";

/**
 * projectRepos: 이 프로젝트에 붙은 저장소의 루트 커밋 목록 - 서버가 DB 에서 읽어 넣는다(요청 본문에서 받지 않는다).
 * 주면 판정이 DB 를 읽지 않는다 - 웹이 판정을 일꾼 스레드에서 돌릴 때(src/web/offload.ts). 안 주면 여기서 읽는다.
 * orderWaits: 같은 방법으로 일꾼에 주는 저장소별 기다림 목록. 쓰기 직전에는 항상 DB 에서 새로 읽는다.
 */
export type GateRequest = { projectId: string; path: string; head?: string; base?: string; targetRef?: string; agent?: string; projectRepos?: readonly string[]; orderWaits?: Readonly<Record<string, readonly OrderWait[]>> };
type OrderDetail = { workId: string; waiting: { id: string; title: string }[] };
export type GateBlocker = { code: string; message: string; detail?: OrderDetail };

export type GateResult = {
  verdict: "PASS" | "HOLD";
  /** 계약 판정의 보류 이유. */
  reasons: HoldReason[];
  /** 계약 밖에서 막은 것(충돌·대상 없음·읽지 못한 기록 등). */
  blockers: GateBlocker[];
  /** 사람이 읽는 이유 목록(보류 이유 + 막힘). */
  /** fix: 이 줄을 푸는 길이 코드의 기본 길과 다를 때만(예: 승인 쪽 STALE 은 검사가 아니라 결정 카드 - ORB-290). 판정에는 쓰지 않는다. */
  explain: { code: string; text: string; fix?: "card" | "none"; detail?: OrderDetail }[];
  notes: string[];
  gateHash: string;
  projectId: string;
  targetRef: string;
  targetOid: string | null;
  head: string | null;
  base: string | null;
  headTree: string | null;
  /** 합친 결과 tree. 충돌·계산 실패면 null. */
  resultTree: string | null;
  changeId: string | null;
  policy: { source: string; fingerprint: string } | null;
  requiredScopes: string[];
  evidence: GateEvidence | null;
  /** 대상 가지를 체크아웃한 작업 폴더(있으면) - 병합하면 깨끗할 때만 빨리 감기로 맞춘다. */
  checkedOut: { path: string; clean: boolean } | null;
  branches: string[];
  recentMerges: { targetRef: string; oldOid: string; newOid: string; mergedTree: string; at: string }[];
};

export type GateEvidence = {
  check: { state: string; label: string; receiptId: string | null; targetMoved?: boolean };
  ai: { state: string; label: string; reviewId: string | null; reason: string | null; profile: string | null };
  openFindings: { reviewId: string; findingId: string; text: string }[];
  humanReviews: { id: string; verdict: string; reviewer: string; selfReview: boolean; identityVerified: boolean; fresh: boolean; at: string }[];
  /** answer: 이 변경 카드의 가장 늦은 **적용된** 답(오래됐을 수 있다). effective: 지금 판정에서 승인으로 쓰이는 적용된 카드 승인이 있는가.
   *  pending: 최신 카드 버전에 접수만 되고 아직 적용·만료되지 않은 답(효력 없음 - 화면이 '적용 전'이라고 말하려고, ORB-290). */
  decision: { cardId: string; answer: string | null; effective: boolean; pending: string | null };
};

/** 계약 보류 이유 → 쉬운 말. */
export const REASON_TEXT: Readonly<Record<HoldReason, string>> = {
  NO_EVIDENCE: "필수 검사를 통과한 검사 기록이 없어요 - 검사를 실행하세요",
  OTHER_TREE: "검사한 코드와 합친 결과의 코드가 달라요 - 대상 branch 를 먼저 이 변경에 합치고 다시 검사하세요",
  POLICY_UNPROTECTED: "검사 정책이 보호된 곳(base 커밋·내가 고정한 정책)에서 오지 않았어요",
  IDENTITY_UNVERIFIED: "신원이 확인되지 않은 기록이에요. 검사 중에 HEAD 가 바뀌었거나, 신원을 확인하지 못한 답이에요",
  NO_REPORT_OR_ZERO_RUN: "테스트 보고를 읽지 못했거나 실제로 돈 테스트가 모자라요",
  MASKED_FAILURE: "가려진 실패가 있어요. 종료 코드는 0 인데 실패한 흔적이 남았어요",
  AI_NOT_APPROVAL: "AI 리뷰의 '지적 없음'은 승인이 아니에요 - 결정 카드에 사람이 승인하고 적용해야 해요",
  DIRTY_WORKTREE: "검사 중 낯선 파일이 생겼어요",
  STALE: "이 변경에 맞는 기록이 아니에요. 새 커밋이나 정책 변경이 있었거나, 다른 변경에 준 답이에요 - 이 변경으로 검사와 리뷰, 결정을 다시 받아 주세요",
  AI_REVIEW_FAILED: "AI 리뷰가 실패·중단됐어요 - 다시 돌리거나 사람 검토 기록을 남기세요",
  REQUIRED_FINDING_OPEN: "열린 필수 지적이 있어요 - '고쳤음' 또는 '수용'으로 처리하세요",
  REJECTED: "거절된 결정이 있어요",
  RECHECK_REQUIRED: "승인은 살아 있지만 합친 결과가 달라져 다시 검사해야 해요",
  TARGET_MOVED: "대상 branch 가 이 변경의 base 에서 움직였어요 - 대상 branch 를 먼저 이 변경에 합치고 다시 검사하세요",
  NO_REVIEW: "AI 리뷰도 사람 검토 기록도 없어요",
  NO_APPROVAL: "사람의 승인이 없어요 - 결정 카드에 승인하고 적용하세요",
};

const BRANCH_REF = /^refs\/heads\/[A-Za-z0-9._/-]{1,180}$/;

/**
 * 대상 branch 를 안 줬을 때 쓸 이 저장소의 기본 브랜치(#470) - 저장소에 기본 브랜치를 정했으면 그 브랜치(repoBranch, 위임이 시작한 branch 와 같다).
 * 그 branch 가 없어도 main 으로 바꿔 대지 않는다 - 판정이 NO_TARGET(HOLD)으로 멈춘다.
 * 정하지 않았거나 이 프로젝트의 저장소가 아니면 undefined - 지금까지의 기본(main → master)을 그대로 쓴다(감시 branch 는 체크아웃한 작업 branch 일 수 있어 대상으로 삼지 않는다).
 * DB 를 읽으므로 서버 쪽(웹 길 · CLI · 카드 발급)에서 부른다 - 일꾼 스레드의 판정은 받은 targetRef 만 본다.
 */
export function repoTargetOf(app: App, projectId: string, root: string): string | undefined {
  const p = getProject(app, projectId);
  const r = p.repos.find((x) => x.rootCommit === root);
  // 저장된 이름은 늘 refs/heads/<이름> 으로 푼다 - 위임 base · 감시 · 존재 확인과 같은 규칙(이름을 다시 해석하지 않는다, #470 리뷰 2차).
  return r === undefined || r.baseBranch === null ? undefined : `refs/heads/${repoBranch(p, r)}`;
}

/** 대상 가지 이름 → `refs/heads/…`. 안 주면 main → master 순서로 있는 것. 모양이 틀리면 BAD_INPUT. */
export async function targetRefOf(top: string, v: unknown): Promise<string> {
  if (v === undefined || v === null || v === "") {
    for (const r of ["refs/heads/main", "refs/heads/master"]) if ((await resolveCommit(top, r)) !== null) return r;
    return "refs/heads/main";
  }
  if (typeof v !== "string") throw new OrbitError("BAD_INPUT", "대상 branch 이름은 글자여야 해요");
  const ref = v.startsWith("refs/heads/") ? v : `refs/heads/${v}`;
  const parts = ref.slice("refs/heads/".length).split("/");
  if (!BRANCH_REF.test(ref) || ref.includes("..") || ref.endsWith(".lock") || parts.some((p) => p === "" || p.startsWith(".") || p.startsWith("-"))) {
    throw new OrbitError("BAD_INPUT", "대상 branch 이름이 안전하지 않아요(refs/heads/ 아래 branch 만)");
  }
  if ((await tryGit(top, ["check-ref-format", ref])).status !== 0) throw new OrbitError("BAD_INPUT", "git 이 받지 않는 branch 이름이에요");
  return ref;
}

/** a 가 b 의 조상(같음 포함)인가. 모르면 null. */
export async function isAncestor(top: string, a: string, b: string): Promise<boolean | null> {
  const r = (await tryGit(top, ["merge-base", "--is-ancestor", a, b]));
  return r.status === 0 ? true : r.status === 1 ? false : null;
}

/** 대상 끝(tip)에 head 를 합친 결과 tree. 대상이 head 의 조상이면 head tree 그대로(합쳐도 같다). */
async function resultTreeOf(top: string, tip: string, head: string, headTree: string): Promise<{ tree: string } | { conflict: true } | { unknown: string }> {
  const anc = await isAncestor(top, tip, head);
  if (anc === true) return { tree: headTree };
  if (anc === null) return { unknown: "대상과 head 의 관계를 읽지 못했어요" };
  const r = await tryGit(top, ["merge-tree", "--write-tree", "--no-messages", tip, head]);
  const first = r.stdout.split("\n")[0]?.trim() ?? "";
  if (r.status === 0 && /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(first)) return { tree: first };
  if (r.status === 1) return { conflict: true };
  return { unknown: `합친 결과를 미리 계산하지 못했어요(git merge-tree --write-tree 가 필요해요): ${r.stderr.trim().slice(0, 200)}` };
}

/** 이 가지를 체크아웃한 작업 폴더. 없으면 null. */
export async function checkedOutAt(top: string, ref: string): Promise<string | null> {
  const r = (await tryGit(top, ["worktree", "list", "--porcelain"]));
  return checkedOutPath(r, ref);
}

/** 병합 직전의 짧은 확인은 마지막 판정과 ref 쓰기 사이에 await 틈을 열지 않는다. */
export function checkedOutAtSync(top: string, ref: string): string | null {
  return checkedOutPath(tryGitSync(top, ["worktree", "list", "--porcelain"]), ref);
}

function checkedOutPath(r: { status: number | null; stdout: string }, ref: string): string | null {
  if (r.status !== 0) return null;
  for (const block of r.stdout.replace(/\r\n/g, "\n").split("\n\n")) {
    const lines = block.split("\n");
    const wt = lines.find((l) => l.startsWith("worktree "))?.slice("worktree ".length);
    if (wt !== undefined && lines.includes(`branch ${ref}`) && !lines.some((l) => l.startsWith("prunable"))) return wt;
  }
  return null;
}

/** 추적하는 파일에 커밋하지 않은 변경이 없는가. 못 읽으면 false(더러운 것으로 본다). */
export async function isClean(dir: string): Promise<boolean> {
  const r = (await tryGit(dir, ["status", "--porcelain", "--untracked-files=no", "--ignore-submodules=none"]));
  return r.status === 0 && r.stdout.trim() === "";
}

export function isCleanSync(dir: string): boolean {
  const r = tryGitSync(dir, ["status", "--porcelain", "--untracked-files=no", "--ignore-submodules=none"]);
  return r.status === 0 && r.stdout.trim() === "";
}

async function branchesOf(top: string): Promise<string[]> {
  const r = (await tryGit(top, ["for-each-ref", "--format=%(refname)", "--count=50", "refs/heads"]));
  return r.status === 0 ? r.stdout.split("\n").map((s) => s.trim()).filter((s) => BRANCH_REF.test(s)) : [];
}

// AI 가 쓴 글의 제어 문자가 화면·터미널을 흔들지 못하게 한 줄로.
const clean = (s: string, max = 240): string => s.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim().slice(0, max);

export type Range = { top: string; ctx: RepoContext; targetRef: string; targetTip: string };

/**
 * 판정할 범위를 다시 읽는다: 대상 가지의 지금 끝 · head · base(안 주면 대상 끝과 head 의 공통 조상) · 저장소 문맥.
 * 이 프로젝트의 저장소가 아니면 거절한다. 읽지 못한 것은 막힘으로 돌려준다.
 * readOnly(판정 읽기 길만, #433): 여기서 고정한 top · head · base OID 를 저장소 문맥 읽기에 넘겨 같은 질문을 다시 하지 않는다. 쓰기 직전 판정은 넘기지 않는다.
 */
export async function readRange(app: App, req: GateRequest, readOnly = false): Promise<{ range: Range | null; top: string | null; targetRef: string; blockers: GateBlocker[]; head: string | null; base: string | null }> {
  const roots = req.projectRepos ?? getProject(app, req.projectId).repos.map((r) => r.rootCommit);
  let top: string;
  try {
    top = (await toplevel(req.path));
  } catch {
    return { range: null, top: null, targetRef: "refs/heads/main", blockers: [{ code: "NOT_A_REPO", message: `git 저장소가 아니에요: ${req.path}` }], head: null, base: null };
  }
  const targetRef = (await targetRefOf(top, req.targetRef));
  const blockers: GateBlocker[] = [];
  const targetTip = (await resolveCommit(top, targetRef));
  if (targetTip === null) blockers.push({ code: "NO_TARGET", message: `대상 branch 를 찾지 못했어요: ${targetRef}` });
  const head = (await resolveCommit(top, req.head ?? "HEAD"));
  if (head === null) blockers.push({ code: "BAD_REV", message: `head 를 찾지 못했어요: ${req.head ?? "HEAD"}` });
  let base: string | null = null;
  if (req.base !== undefined) {
    base = (await resolveCommit(top, req.base));
    if (base === null) blockers.push({ code: "BAD_REV", message: `base 를 찾지 못했어요: ${req.base}` });
  } else if (targetTip !== null && head !== null) {
    const mb = (await tryGit(top, ["merge-base", targetTip, head]));
    base = mb.status === 0 && mb.stdout.trim() !== "" ? mb.stdout.trim() : null;
    if (base === null) blockers.push({ code: "NO_BASE", message: "대상 branch 와 head 의 공통 조상이 없어요 - base 를 알려 주세요" });
  }
  if (blockers.length > 0 || targetTip === null || head === null || base === null) return { range: null, top, targetRef, blockers, head, base };
  const read = (await readContext({ repoDir: top, home: app.home, head, base, includeDiff: true, ...(readOnly ? { fixed: { top, head, base } } : {}) }));
  if (!read.ok) return { range: null, top, targetRef, blockers: [{ code: read.code, message: read.message }], head, base };
  if (!roots.includes(read.ctx.repo.rootCommit)) throw new OrbitError("NOT_FOUND", "이 프로젝트에 붙은 저장소가 아니에요");
  return { range: { top, ctx: read.ctx, targetRef, targetTip }, top, targetRef, blockers: [], head, base };
}

const hashOf = (v: unknown): string => `sha256:${sha256(JSON.stringify(v))}`;

/** 이유 문구를 실제 상태에 맞게 고르는 데 쓰는 사실 - 판정에는 쓰지 않는다(문구만). 모르면 기본 문구. */
/** anyAnswer: 저장소 어디든 승인 답이 있는가 - 계약이 STALE 로 보는 "효력 잃은 승인 답" 의 전제와 같다.
 *  approvalStaleOnly: STALE 이 승인 칸에서만 나왔다(이 변경의 검사·리뷰·사람 검토는 낡지 않았다) - 다시 검사해도 안 풀린다(ORB-290).
 *  pendingAnswer: 이 변경 카드의 최신 버전에 접수만 된(적용 전) 답. */
export type ExplainFacts = { aiFindings: boolean; cardApproved: boolean; anyAnswer: boolean; approvalStaleOnly?: boolean; pendingAnswer?: string | null; ownStale?: boolean; targetMoved?: boolean };

/**
 * 대상 가지가 이 변경의 base 뒤로 움직여 합친 결과 tree 가 head tree 와 다를 때(ORB-318 S077) - head tree 를 방금 검사했어도 게이트는 합친 결과를 본다.
 * 「검사 실행」은 head tree 를 다시 검사할 뿐이라 풀리지 않으니 그 버튼을 권하지 않는다. 판정(HOLD)은 그대로다.
 */
export const TARGET_MOVED_TEXT = "대상 branch 가 이 변경 뒤로 움직여, 합친 결과가 검사·리뷰한 코드와 달라요 - 대상 branch 를 이 변경 branch 에 합쳐 새 커밋을 만든 뒤 그 변경으로 검사·리뷰해 주세요";

/** 승인 쪽 STALE 문구(ORB-290) - 검사를 다시 하라고 하지 않는다. 판정(HOLD)은 그대로다. */
export const STALE_PENDING_APPLY_TEXT = "이 변경의 결정 카드에 승인이 접수됐지만 아직 적용 전이에요 - 결정 카드에서 「적용」을 눌러야 효력이 생겨요";
export const STALE_OTHER_ANSWER_TEXT = "저장소에 있는 승인은 다른 변경에 준 답이라 이 변경엔 효력이 없어요 - 이 변경의 결정 카드에 승인하고 적용해 주세요";
/** 이 변경 카드의 승인이 그 뒤 새 카드 버전·정책 변경 등으로 효력을 잃었다 - 적용으로는 안 풀린다(Codex r1). */
export const STALE_OWN_ANSWER_TEXT = "이 변경 카드의 승인이 그 뒤 새 카드 버전이나 정책 변경으로 효력을 잃었어요 - 결정 카드에서 새 카드를 받아 다시 정해 주세요";

/**
 * 판정 이유 → 화면 문구. 같은 이유 코드라도 실제 상태에 맞지 않는 말은 하지 않는다(ORB-252):
 * AI 리뷰에 지적이 있으면 "'지적 없음'" 이라 하지 않고, 효력 있는 승인이 없으면 "승인은 살아 있지만", 답이 하나도 없으면 "다른 변경의 답" 이라 하지 않는다.
 */
export function reasonText(r: HoldReason, facts: ExplainFacts | null): string {
  if (facts !== null) {
    // 같은 원인(대상 가지가 움직여 합친 결과가 달라짐)에서 나오는 이유들 - 한 문장으로, 「검사 실행」 없이(explainOf 가 한 줄로 합친다).
    // TARGET_MOVED 자신도 같은 사실이라 따로 한 줄 더 말하지 않는다(ORB-328 5·6 - 같은 말 두 줄).
    if ((r === "STALE" || r === "NO_EVIDENCE" || r === "OTHER_TREE" || r === "RECHECK_REQUIRED" || r === "TARGET_MOVED") && facts.targetMoved === true && facts.approvalStaleOnly !== true) return TARGET_MOVED_TEXT;
    if (r === "AI_NOT_APPROVAL" && facts.aiFindings) return "AI 리뷰가 끝났어요(지적 있음) - AI 리뷰는 승인이 아니에요. 결정 카드에 사람이 승인하고 적용해야 해요";
    if (r === "RECHECK_REQUIRED" && !facts.cardApproved) return "합친 결과가 검사한 코드와 달라져서 다시 검사해야 해요";
    if (r === "STALE" && facts.approvalStaleOnly === true) return facts.pendingAnswer === "approve" ? STALE_PENDING_APPLY_TEXT : facts.ownStale === true ? STALE_OWN_ANSWER_TEXT : STALE_OTHER_ANSWER_TEXT;
    if (r === "STALE" && !facts.anyAnswer) return "이 변경에 맞는 기록이 아니에요. 새 커밋이나 정책 변경이 있었어요 - 이 변경으로 검사와 리뷰를 다시 받아 주세요";
  }
  return REASON_TEXT[r];
}

/** 최신 검사가 실패했을 때 NO_EVIDENCE 의 문구(ORB-253) - "검사를 실행하세요" 가 아니라 고친 뒤 다시. 판정에는 쓰지 않는다. */
export const CHECK_FAILED_TEXT = "검사가 실패했어요 - 실패한 테스트를 고친 뒤 다시 검사해 주세요";

function explainOf(reasons: readonly HoldReason[], blockers: readonly GateBlocker[], facts: ExplainFacts | null = null, checkFailed = false): GateResult["explain"] {
  const rows: GateResult["explain"] = [
    ...blockers.map((b) => ({ code: b.code, text: b.message, ...(b.detail === undefined ? {} : { detail: b.detail }) })),
    ...reasons.map((r) => {
      const text = r === "NO_EVIDENCE" && checkFailed ? CHECK_FAILED_TEXT : reasonText(r, facts);
      return { code: r, text, ...(r === "STALE" && facts?.approvalStaleOnly === true ? { fix: "card" as const } : text === TARGET_MOVED_TEXT ? { fix: "none" as const } : {}) };
    }),
  ];
  // 같은 원인(대상 가지가 움직임)을 두 줄로 되풀이하지 않는다 - 이유 코드는 판정 reasons 에 그대로 있다.
  return rows.filter((x, i) => x.text !== TARGET_MOVED_TEXT || rows.findIndex((y) => y.text === TARGET_MOVED_TEXT) === i);
}

/** 판정 하나(보여 주기만 하는 읽기 길 - 화면 GET · `orbit merge gate`). 어떤 경우에도 던지지 않고(입력 모양·권한 오류 제외) HOLD 와 이유로 돌려준다. */
export async function mergeGate(app: App, req: GateRequest): Promise<GateResult> {
  return (await judgeGate(app, req, true)).gate;
}

function readOrderWaits(app: App, projectId: string, root: string, snapshot: GateRequest["orderWaits"]): readonly OrderWait[] | null {
  try {
    if (snapshot === undefined) return orderWaits(app, projectId, root);
    return Object.hasOwn(snapshot, root) ? snapshot[root] ?? null : null;
  } catch {
    return null;
  }
}

/**
 * 판정과, 그 판정에 쓴 범위(저장소 문맥)를 함께 돌려준다. 병합·사람 검토 기록은 이 범위를 그대로 써야 한다 -
 * 판정 뒤 저장소를 다시 읽으면(예: head 를 "HEAD" 로 줬는데 그 사이 커밋이 옴) 사람이 보지 않은 커밋에 기록이 붙을 수 있다.
 * readOnly 는 읽기 길(mergeGate)만 켠다(#433): 이미 고정한 top · OID 를 다시 묻지 않고, 화면용 Git(판정 값에 안 들어감)을 함께 띄운다.
 * 쓰기 직전 판정(merge.ts)은 끄고 부른다 - 질문 · 순서가 그대로다. 값과 판정 해시는 둘이 같다.
 */
export async function judgeGate(app: App, req: GateRequest, readOnly = false): Promise<{ gate: GateResult; range: Range | null }> {
  const rr = (await readRange(app, req, readOnly));
  const empty = async (blockers: GateBlocker[]): Promise<GateResult> => {
    const key = { projectId: req.projectId, targetRef: rr.targetRef, head: rr.head, base: rr.base, blockers: blockers.map((b) => b.code) };
    return {
      verdict: "HOLD",
      reasons: [],
      blockers,
      explain: explainOf([], blockers),
      notes: [],
      gateHash: hashOf({ v: 0, ...key }),
      projectId: req.projectId,
      targetRef: rr.targetRef,
      targetOid: null,
      head: rr.head,
      base: rr.base,
      headTree: null,
      resultTree: null,
      changeId: null,
      policy: null,
      requiredScopes: [],
      evidence: null,
      checkedOut: null,
      branches: rr.top === null ? [] : (await branchesOf(rr.top)),
      recentMerges: [],
    };
  };
  if (rr.range === null) return { gate: (await empty(rr.blockers)), range: null };
  const { ctx, targetRef, targetTip } = rr.range;
  const blockers: GateBlocker[] = [];
  const notes: string[] = [];

  // 합칠 것이 있는가 · 합친 결과 tree
  if ((await isAncestor(ctx.top, ctx.headCommit, targetTip)) === true) blockers.push({ code: "ALREADY_MERGED", message: "head 가 이미 대상 branch 에 들어 있어요 - 합칠 것이 없어요" });
  const rt = await resultTreeOf(ctx.top, targetTip, ctx.headCommit, ctx.headTree);
  if ("conflict" in rt) blockers.push({ code: "CONFLICT", message: "합치면 충돌이 나요 - 대상 branch 를 먼저 이 변경에 합쳐 충돌을 풀고 다시 검사하세요" });
  if ("unknown" in rt) blockers.push({ code: "RESULT_UNKNOWN", message: rt.unknown });
  const resultTree = "tree" in rt ? rt.tree : null;

  // 정책(고정본 > base) - 필수 검사 이름은 정책의 명령 이름
  const pol = (await resolvePolicyFor(ctx, app.home));
  if (!pol.ok) blockers.push({ code: pol.code, message: pol.message });
  const policyFp = pol.ok ? pol.value.contract.fingerprint : "unknown";
  const requiredScopes = pol.ok ? pol.value.file.commands.map((c) => c.name) : [];

  const change = (await changeOf(ctx));
  const reviews = loadReviews(ctx.store);
  const changeReviews = reviews.reviews.filter((r) => r.changeId === change.id && sameRepo(r.subject.repo, ctx.repo)); // GUARD:orb149-gate-change
  const resolutions = loadResolutions(ctx.store);
  const aiReviews = withResolutions(reviews.reviews, resolutions.items);
  const mine = <T extends { changeId: string }>(xs: readonly T[]): T[] => xs.filter((x) => x.changeId === change.id);

  // AI 리뷰 지문(diff·지침) - 에이전트 설정을 못 읽으면 "unknown"(AI 리뷰는 최신이라 말할 수 없다, 사람 검토 기록으로는 갈 수 있다)
  let diffFingerprint = "unknown";
  let instructionsFingerprint = "unknown";
  let profileName: string | null = null;
  let otherOpen: ReturnType<typeof otherProfileOpenFindings> = [];
  try {
    const agents = loadAgents(app.home);
    const choice = chooseReviewProfile(agents, req.agent, changeReviews);
    const profile = choice.profile;
    if (profile === undefined) {
      if (req.agent !== undefined) throw new OrbitError("BAD_INPUT", `모르는 에이전트: ${req.agent}`);
      notes.push("기본 리뷰 에이전트를 찾지 못해 AI 리뷰를 최신이라 볼 수 없어요");
    } else {
      const rc = currentForDiff(ctx, profile, ctx.diff ?? null); // GUARD:orb149-gate-cur
      otherOpen = otherProfileOpenFindings(agents, choice.name, mine(aiReviews), rc);
      diffFingerprint = rc.diffFingerprint;
      instructionsFingerprint = rc.instructionsFingerprint;
      profileName = choice.name;
    }
  } catch (e) {
    if (e instanceof OrbitError) throw e;
    notes.push(`에이전트 설정을 읽지 못해 AI 리뷰를 최신이라 볼 수 없어요: ${(e as Error).message}`);
  }

  const current: Current = {
    repo: ctx.repo,
    baseCommit: targetTip,
    headTree: ctx.headTree,
    headCommits: [ctx.headCommit],
    // 계산하지 못했으면 "unknown" - 계약은 이것을 늘 걸린 것으로 친다(검사 tree 와 같을 수 없다).
    resultTree: resultTree ?? "unknown",
    patchId: ctx.patchId,
    policyFingerprint: policyFp,
    diffFingerprint,
    instructionsFingerprint,
  };

  // 기록 다시 읽기 - 읽지 못한 기록이 하나라도 있으면 보류(그 안에 실패·거절·필수 지적이 있을 수 있다)
  const receipts = loadReceipts(ctx.store);
  const humans = loadHumanReviews(ctx.store);
  const decisions = loadEffectiveDecisionEvents(ctx.store);
  const recordsStamp = (r = receipts, a = reviews, f = resolutions, h = humans, d = decisions): string => hashOf({ r, a, f, h, d });
  const beforeRecords = recordsStamp();
  const agentsStamp = (): string => {
    try {
      const agents = loadAgents(app.home);
      return hashOf({ defaultName: agents.defaultName, profiles: [...agents.byName] });
    } catch { return "invalid"; }
  };
  const beforeAgents = agentsStamp();
  const invalid = [
    ...receipts.invalid.map((n) => `receipts/${n}`),
    ...reviews.invalid.map((n) => `reviews/${n}`),
    ...resolutions.invalid.map((n) => `resolutions/${n}`),
    ...humans.invalid.map((n) => `human-reviews/${n}`),
    ...decisions.invalid.map((n) => `decisions/${n}`),
  ];
  if (invalid.length > 0) blockers.push({ code: "CORRUPT", message: `읽지 못한 기록 ${invalid.length}건이 있어 판정을 믿을 수 없어요: ${invalid.slice(0, 5).join(", ")}` });

  const input: MergeGateInput = {
    schemaVersion: 0,
    change,
    current,
    targetRef,
    expectedTargetOid: ctx.baseCommit,
    requiredScopes,
    checks: receipts.receipts,
    aiReviews,
    humanReviews: humans.reviews,
    decisions: decisions.events,
  };
  const judged = judgeMergeGate(input);

  // 승인은 **적용된 결정 카드 답**만 센다(명세 §5.10 · v0.5 §4 ④). 사람 검토 기록은 AI 리뷰를 대신할 뿐(②) 승인이 아니다 -
  // 계약은 사람 검토 승인도 승인으로 읽으므로, 계약에 카드 답만 넣어 승인 칸만 한 번 더 판정한다.
  // 리뷰·검사·대상 칸은 일부러 비웠으니(늘 NO_REVIEW·NO_EVIDENCE) 그 둘을 빼고 남은 이유가 곧 "카드 승인으로는 안 되는" 이유다.
  const cardOnly = judgeMergeGate({ ...input, expectedTargetOid: current.baseCommit, requiredScopes: [], checks: [], aiReviews: [], humanReviews: [] });
  const cardGap = cardOnly.reasons.filter((r) => r !== "NO_REVIEW" && r !== "NO_EVIDENCE");
  const cardApproved = cardGap.length === 0;
  // 같은 뜻의 이유를 계약이 이미 보였으면 겹쳐 적지 않는다(판정은 어차피 보류다).
  const covered = (r: HoldReason) => judged.reasons.includes(r) || (r === "NO_APPROVAL" && judged.reasons.includes("AI_NOT_APPROVAL"));
  if (!cardApproved && !cardGap.every(covered)) {
    blockers.push({
      code: "NO_APPLIED_APPROVAL",
      // 이유 코드(cardGap)는 판정 reasons 에 있다 - 문장 속에 영어 코드를 넣지 않는다(ORB-290 S33).
      message: cardGap.includes("REJECTED")
        ? "결정 카드 거절이 적용돼 있어요 - 사람 검토 기록은 리뷰를 대신할 뿐 승인이 아니라 거절을 뒤집지 못해요. 결정 카드에서 다시 정해 주세요"
        : "효력 있는 결정 카드 승인이 없어요 - 사람 검토 기록은 리뷰를 대신할 뿐 승인이 아니에요. 결정 카드에 승인하고 적용해 주세요",
    });
  }
  if (otherOpen.length > 0) blockers.push({ code: "OTHER_PROFILE_FINDING_OPEN", message: `다른 리뷰 프로필(${[...new Set(otherOpen.map((f) => f.profile))].join(", ")})의 최신 리뷰에 열린 필수 지적이 ${otherOpen.length}건 있어요 - '고쳤음' 또는 '수용'으로 처리하세요` }); // GUARD:orb149-other

  // 화면용 요약(판정에는 쓰지 않는다)
  const chk = statusOf(mine(receipts.receipts), current);
  const ai = reviewStatusOf(mine(aiReviews), current);
  const liveAi = mine(aiReviews).filter((r) => sameRepo(r.subject.repo, ctx.repo) && freshnessOf(r, current).fresh);
  const seenFindings = new Set<string>();
  const openFindings = [
    ...liveAi.flatMap((r) => r.findings.filter((f) => f.required && f.resolution === null).map((f) => ({ reviewId: r.id, findingId: f.id, text: clean(f.text, MAX_FINDING_TEXT) }))),
    ...otherOpen.map((f) => ({ reviewId: f.reviewId, findingId: f.findingId, text: clean(f.text, MAX_FINDING_TEXT) })),
  ].filter((f) => {
    const key = `${f.reviewId}\u0000${f.findingId}`;
    if (seenFindings.has(key)) return false;
    seenFindings.add(key);
    return true;
  }).slice(0, 20);
  const humanList = mine(humans.reviews)
    .sort((a, b) => (a.at < b.at ? 1 : -1))
    .slice(0, 10)
    .map((h) => ({ id: h.id, verdict: h.verdict, reviewer: h.reviewer.name, selfReview: h.reviewer.selfReview === true, identityVerified: h.reviewer.identityVerified === true, fresh: freshnessOf(h, current).fresh, at: h.at }));
  const cardId = cardIdOf(change.id);
  // 이 변경 카드의 최신 버전에 접수만 된 답(적용·만료 전) - 화면 문구만(판정은 적용된 답만 본다).
  const rec = loadCard(ctx.store, cardId);
  const top = rec === null || rec.invalid.length > 0 ? undefined : rec.versions.find((x) => x.version === rec.latest);
  // 접수만 된 답이라도 그 사이 근거(정책·카드 버전·tree)가 바뀌었으면 적용해도 안 된다 - 그때는 '적용 전'이라 하지 않는다(Codex r1).
  const topAnswer = top !== undefined && top.answer !== null && top.applied === null && top.expired === null ? top.answer : null;
  const topFresh = topAnswer !== null && freshnessOf(topAnswer, current, { latestCardVersion: rec?.latest }).fresh;
  const pending = topAnswer !== null && topFresh ? topAnswer.answer : null;
  const anyAnswer = decisions.events.some((e) => e.type === "answer-received" && e.answer === "approve");
  // STALE 이 승인 칸(효력 잃은 승인 답)에서만 왔는가 - 이 변경의 검사·AI 리뷰·사람 검토가 낡지 않았고 변경 자체도 맞다.
  const approvalStaleOnly =
    judged.reasons.includes("STALE") && cardOnly.reasons.includes("STALE") && anyAnswer && change.patchId !== "unknown" &&
    chk.state !== "STALE" && ai.state !== "STALE" && humanList.every((h) => h.fresh);
  // 효력 잃은 승인이 이 변경 카드의 것인가(새 버전·정책 변경) - 그러면 '다른 변경의 답'이 아니다(Codex r1).
  const ownStale = decisions.events.some((e) => e.type === "answer-received" && e.answer === "approve" && e.cardId === cardId) || (topAnswer !== null && !topFresh && topAnswer.answer === "approve");
  // 방금 head tree 를 검사했는데 합친 결과 tree 가 달라 낡은 것인가(대상 가지가 움직였다) - 문구·버튼만 고른다(ORB-318 S077).
  const targetMoved = chk.state === "STALE" && resultTree !== null && resultTree !== ctx.headTree && mine(receipts.receipts).some((r) => r.subject.tree === ctx.headTree);
  const facts: ExplainFacts = { aiFindings: ai.state === "FINDINGS", cardApproved, anyAnswer, approvalStaleOnly, pendingAnswer: pending, ownStale, targetMoved };
  const lastApplied = decisions.events.filter((e): e is Extract<DecisionEvent, { type: "answer-received" }> => e.type === "answer-received" && e.cardId === cardId).sort((a, b) => (a.at < b.at ? 1 : -1))[0];
  const evidence: GateEvidence = {
    check: { state: chk.state, label: chk.label, receiptId: chk.receiptId, ...(targetMoved ? { targetMoved: true } : {}) },
    ai: { state: ai.state, label: ai.label, reviewId: ai.reviewId, reason: ai.reason === null ? null : clean(ai.reason), profile: profileName },
    openFindings,
    humanReviews: humanList,
    decision: { cardId, answer: lastApplied?.answer ?? null, effective: cardApproved, pending },
  };

  // 화면용 Git - 읽기 길은 셋(worktree list → status · for-each-ref)을 함께 띄워 여기서 함께 기다린다. 쓰기 길은 지금처럼 차례로.
  const shown = readOnly
    ? (await Promise.all([checkedOutAt(ctx.top, targetRef).then(async (p) => (p === null ? null : { path: p, clean: (await isClean(p)) })), branchesOf(ctx.top)]))
    : null;
  const wt = shown === null ? (await checkedOutAt(ctx.top, targetRef)) : null;
  const recentMerges = loadMergeObservations(ctx.store)
    .items.filter((m) => sameRepo(m.repo, ctx.repo))
    .sort((a, b) => (a.at < b.at ? 1 : -1))
    .slice(0, 5)
    .map((m) => ({ targetRef: m.targetRef, oldOid: m.oldOid, newOid: m.newOid, mergedTree: m.mergedTree, at: m.at }));
  const checkedOut = shown !== null ? shown[0] : wt === null ? null : { path: wt, clean: (await isClean(wt)) };
  const branches = shown !== null ? shown[1] : (await branchesOf(ctx.top));

  const snapshot = readOnly ? req.orderWaits : undefined;
  const readWaits = () => readOrderWaits(app, req.projectId, ctx.repo.rootCommit, snapshot);
  const waits = readWaits();
  let onHead = waits === null ? null : waits.length === 0 ? [] : await carried(ctx.top, waits, ctx.headCommit, targetTip);
  // Git을 기다린 사이 이슈나 위임 기록이 바뀌면 옛 판정을 쓰지 않는다. 일꾼에는 DB가 없다.
  if (snapshot === undefined && waits !== null && waits.length > 0 && onHead !== null && JSON.stringify(waits) !== JSON.stringify(readWaits())) onHead = null;
  const firstWait = onHead?.[0];
  if (onHead === null) blockers.push({ code: "ORDER_UNKNOWN", message: "먼저 끝나야 할 이슈가 있는지 확인하지 못했어요 - 다시 판정해 주세요" }); // GUARD:orb474-order
  if (firstWait !== undefined) blockers.push({ code: "ORDER_WAITING", message: waitText(firstWait.waiting), detail: { workId: firstWait.workId, waiting: firstWait.waiting.map(({ id, title }) => ({ id, title })) } }); // GUARD:orb474-order
  const verdict: GateResult["verdict"] = judged.verdict === "PASS" && cardApproved && blockers.length === 0 ? "PASS" : "HOLD";

  // 판정 해시 - 이 변경에 걸린 것만 담는다(다른 가지의 기록이 늘어도 바뀌지 않게). 결정은 patch-id 로 이어지는 것까지.
  const relevantCards = new Set(
    decisions.events.filter((e) => e.type !== "expired" && (e.target.patchId === ctx.patchId || e.target.tree === ctx.headTree)).map((e) => e.cardId),
  );
  const gateHash = hashOf({
    v: 0,
    projectId: req.projectId,
    targetRef,
    targetOid: targetTip,
    head: ctx.headCommit,
    base: ctx.baseCommit,
    headTree: ctx.headTree,
    resultTree: current.resultTree,
    patchId: ctx.patchId,
    policy: policyFp,
    requiredScopes,
    ai: [diffFingerprint, instructionsFingerprint],
    verdict,
    reasons: judged.reasons,
    blockers: blockers.map((b) => b.code),
    checks: mine(receipts.receipts).map((r) => r.id).sort(),
    reviews: mine(aiReviews).map((r) => [r.id, r.findings.map((f) => [f.id, f.resolution?.kind ?? null])]),
    humans: mine(humans.reviews).map((h) => h.id).sort(),
    decisions: decisions.events.filter((e) => relevantCards.has(e.cardId)).map((e) => `${e.type}:${e.cardId}:${e.cardVersion}`).sort(),
  });

  const gate: GateResult = {
    verdict,
    reasons: judged.reasons,
    blockers,
    explain: explainOf(judged.reasons, blockers, facts, chk.state === "FAILED"),
    notes,
    gateHash,
    projectId: req.projectId,
    targetRef,
    targetOid: targetTip,
    head: ctx.headCommit,
    base: ctx.baseCommit,
    headTree: ctx.headTree,
    resultTree,
    changeId: change.id,
    policy: pol.ok ? { source: pol.value.contract.source, fingerprint: policyFp } : null,
    requiredScopes,
    evidence,
    checkedOut,
    branches,
    recentMerges,
  };
  // 화면용 Git을 기다리는 사이의 변경도 옛 PASS로 내보내지 않는다. 요청 사이에는 기억하지 않는다.
  const afterRecords = recordsStamp(loadReceipts(ctx.store), loadReviews(ctx.store), loadResolutions(ctx.store), loadHumanReviews(ctx.store), loadEffectiveDecisionEvents(ctx.store));
  const policySame = !pol.ok || policyUnchanged(app.home, ctx.repo.rootCommit, pol.value.contract);
  if (afterRecords !== beforeRecords || agentsStamp() !== beforeAgents || !policySame) {
    gate.verdict = "HOLD";
    gate.blockers.push({ code: "EVIDENCE_CHANGED", message: "판정 준비 중 정책·리뷰·결정 근거가 바뀌었어요 - 다시 판정하세요" });
    gate.explain = explainOf(gate.reasons, gate.blockers, facts, chk.state === "FAILED");
    gate.gateHash = hashOf({ previous: gate.gateHash, changed: true });
  }
  return { gate, range: rr.range };
}
