// Orbit 계약 v0 - git 객체(commit·tree) 로 주소를 잡는 기록 양식.
// 호스트 이름은 이 파일에 쓰지 않는다. 호스트 칸은 adapter.ts 의 타입을 `adapter` 에만 담는다.
// 타입은 별칭·리터럴 유니온·평범한 객체만 쓴다(나중 JSON Schema 로 옮기기 위해).
import type { HostAnswerRef, HostChangeRef, HostEvidenceRef } from "./adapter.ts";

/** 40자(SHA-1) 또는 64자(SHA-256) 소문자 hex. */
export type Oid = string;
/** 호스트·도구가 알려 주지 않은 값. `null` 은 "그 칸이 해당 없음" 이라 다르다. */
export type Unknown = "unknown";
export type OrUnknown<T> = T | Unknown;

export type Provenance = "self-reported" | "host-reported" | "ai-suggested" | "human-decision" | "unverified";

export const PROVENANCE_LABEL: Readonly<Record<Provenance, string>> = {
  "self-reported": "직접 실행·자기 신고",
  "host-reported": "호스트 보고",
  "ai-suggested": "AI 제안·확인 필요",
  "human-decision": "사람 결정",
  unverified: "미확인",
};

/** 등록 때 잡은 루트 커밋 OID 1개 + 로컬 이름. 호스트 주소는 선택 참고값. */
export type RepoIdentity = { rootCommit: Oid; localName: string; hostUrl: string | null };

export type Change = {
  schemaVersion: 0;
  id: string;
  repo: RepoIdentity;
  kind: "local-review-request" | "host-change";
  base: { commit: Oid; tree: Oid };
  /** 같은 tree 로 관측한 커밋들, 마지막이 최신. */
  head: { tree: Oid; commits: Oid[] };
  /** base..head diff 의 patch-id. 공백 차이를 지우지 않는 `git patch-id --verbatim` 으로 구한다(들여쓰기가 뜻인 언어가 있다). */
  patchId: OrUnknown<string>;
  adapter: HostChangeRef | null;
};

/** 실제로 검사한 것. */
export type Subject = { repo: RepoIdentity; commit: Oid; tree: OrUnknown<Oid> };

export type Policy = {
  fingerprint: OrUnknown<string>;
  source: "protected-base" | "user-pinned" | "head" | Unknown;
  /** 보호 단계(표시용). */
  protection: "host-enforced" | "server-hook" | "tool-path" | "none" | Unknown;
  minRun: number;
  maxSkipped: number;
};

export type ReportCounts = { run: number; passed: number; failed: number; skipped: number };

export type CheckReceipt = {
  schemaVersion: 0;
  id: string;
  changeId: string;
  provenance: "self-reported" | "host-reported";
  subject: Subject;
  policy: Policy;
  /** 실행 범위(검사 이름·경로). */
  scope: string[];
  commands: { cmd: string; toolVersion: OrUnknown<string>; exitCode: OrUnknown<number> }[];
  report: {
    format: "tap" | "junit" | "none" | Unknown;
    parsed: OrUnknown<boolean>;
    sha256: string | null;
    counts: OrUnknown<ReportCounts>;
  };
  /** continue-on-error 등으로 가려진 실패 수. */
  maskedFailures: OrUnknown<number>;
  /** 미커밋·미추적 파일 혼입. */
  worktree: { clean: OrUnknown<boolean>; strayPaths: string[] };
  runner: { identityVerified: OrUnknown<boolean> };
  result: "passed" | "failed" | "not-run" | Unknown;
  at: string;
  adapter: HostEvidenceRef | null;
};

export type Resolution = { kind: "fixed" | "accepted"; reason: string };

export type AiReview = {
  schemaVersion: 0;
  id: string;
  changeId: string;
  provenance: "ai-suggested";
  subject: {
    repo: RepoIdentity;
    baseCommit: Oid;
    headCommit: Oid;
    tree: Oid;
    diffFingerprint: string;
    instructionsFingerprint: string;
  };
  agent: { cli: string; model: OrUnknown<string> } | null;
  status: "succeeded" | "failed" | "aborted" | "not-run";
  notRunReason: string | null;
  findings: { id: string; required: boolean; text: string; resolution: Resolution | null }[];
  at: string;
};

export type HumanReview = {
  schemaVersion: 0;
  id: string;
  changeId: string;
  provenance: "human-decision";
  reviewer: { name: string; selfReview: boolean; identityVerified: OrUnknown<boolean> };
  subject: {
    repo: RepoIdentity;
    baseCommit: Oid;
    headCommit: Oid;
    tree: Oid;
    patchId: string;
    policyFingerprint: string;
  };
  checkedScope: string;
  checkReceiptIds: string[];
  findings: { text: string; resolution: Resolution }[];
  verdict: "approve" | "reject";
  at: string;
};

export type StaleReason =
  | "STALE_TREE"
  | "STALE_POLICY"
  | "STALE_DIFF"
  | "STALE_INSTRUCTIONS"
  | "STALE_PATCH"
  | "STALE_CARD"
  /** 비교할 값 중 하나가 "unknown" 이라 유효하다고 말할 수 없음. */
  | "STALE_UNKNOWN";

export type DecisionTarget = {
  repo: RepoIdentity;
  baseCommit: Oid;
  headCommit: Oid;
  tree: Oid;
  patchId: string;
  policyFingerprint: string;
};

export type DecisionEvent =
  | {
      schemaVersion: 0;
      type: "card-issued";
      cardId: string;
      cardVersion: number;
      target: DecisionTarget;
      question: string;
      options: string[];
      at: string;
    }
  | {
      schemaVersion: 0;
      type: "answer-received";
      cardId: string;
      cardVersion: number;
      target: DecisionTarget;
      answer: string;
      by: { name: string; identityVerified: OrUnknown<boolean> };
      channel: "web" | "cli" | "host";
      at: string;
      adapter: HostAnswerRef | null;
    }
  | { schemaVersion: 0; type: "answer-applied"; cardId: string; cardVersion: number; target: DecisionTarget; at: string }
  | { schemaVersion: 0; type: "expired"; cardId: string; cardVersion: number; reason: StaleReason; at: string };

/**
 * 판정 시점에 git 에서 다시 읽은 값. `baseCommit` 은 목표 ref 의 지금 끝이다 -
 * `MergeGateInput.expectedTargetOid` 와 다르면 목표가 움직인 것이다.
 */
export type Current = {
  repo: RepoIdentity;
  baseCommit: Oid;
  headTree: Oid;
  headCommits: Oid[];
  /** 합친 결과의 tree(fast-forward 면 headTree 와 같다). */
  resultTree: Oid;
  patchId: string;
  policyFingerprint: string;
  diffFingerprint: string;
  instructionsFingerprint: string;
};

export type MergeGateInput = {
  schemaVersion: 0;
  change: Change;
  current: Current;
  targetRef: string;
  expectedTargetOid: Oid;
  requiredScopes: string[];
  checks: CheckReceipt[];
  aiReviews: AiReview[];
  humanReviews: HumanReview[];
  decisions: DecisionEvent[];
};

export type MergeObservation = {
  schemaVersion: 0;
  changeId: string;
  repo: RepoIdentity;
  targetRef: string;
  oldOid: Oid;
  newOid: Oid;
  mergedTree: OrUnknown<Oid>;
  via: "orbit-merge" | "direct-git" | "host" | Unknown;
  provenance: Provenance;
  at: string;
  adapter: HostChangeRef | null;
};

export type HoldReason =
  // 초록 승격 금지 9종
  | "NO_EVIDENCE"
  | "OTHER_TREE"
  | "POLICY_UNPROTECTED"
  | "IDENTITY_UNVERIFIED"
  | "NO_REPORT_OR_ZERO_RUN"
  | "MASKED_FAILURE"
  | "AI_NOT_APPROVAL"
  | "DIRTY_WORKTREE"
  | "STALE"
  // 그 밖의 게이트 이유
  | "AI_REVIEW_FAILED"
  | "REQUIRED_FINDING_OPEN"
  | "REJECTED"
  | "RECHECK_REQUIRED"
  | "TARGET_MOVED"
  | "NO_REVIEW"
  | "NO_APPROVAL";

export type Verdict = { verdict: "PASS" | "HOLD"; reasons: HoldReason[] };

export type Freshness = { fresh: true } | { fresh: false; reason: StaleReason };
