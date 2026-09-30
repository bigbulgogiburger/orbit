// 테스트용 기준 입력. 모든 조건이 PASS 인 게이트 입력을 매번 새 객체로 만든다.
import type {
  AiReview,
  Change,
  CheckReceipt,
  Current,
  DecisionEvent,
  DecisionTarget,
  HumanReview,
  MergeGateInput,
  MergeObservation,
  RepoIdentity,
} from "../../src/contract/types.ts";

const oid = (c: string) => c.repeat(40);

export const OID = {
  root: oid("a"),
  base: oid("b"),
  baseTree: oid("c"),
  head: oid("d"),
  headTree: oid("e"),
  other: oid("f"),
  other2: oid("9"),
} as const;

export const AT = "2026-09-30T11:00:00Z";
export const PATCH = "5d6c7916636892f56156cf8f40fa67e5cc44e45b";
export const POLICY = "policy-1";
export const DIFF = "diff-1";
export const INSTR = "instr-1";
export const CHANGE_ID = "chg-1";

export const repo = (): RepoIdentity => ({ rootCommit: OID.root, localName: "orbit", hostUrl: null });

export const current = (): Current => ({
  repo: repo(),
  baseCommit: OID.base,
  headTree: OID.headTree,
  headCommits: [OID.head],
  resultTree: OID.headTree, // fast-forward
  patchId: PATCH,
  policyFingerprint: POLICY,
  diffFingerprint: DIFF,
  instructionsFingerprint: INSTR,
});

export const change = (): Change => ({
  schemaVersion: 0,
  id: CHANGE_ID,
  repo: repo(),
  kind: "local-review-request",
  base: { commit: OID.base, tree: OID.baseTree },
  head: { tree: OID.headTree, commits: [OID.head] },
  patchId: PATCH,
  adapter: null,
});

export const checkReceipt = (): CheckReceipt => ({
  schemaVersion: 0,
  id: "chk-1",
  changeId: CHANGE_ID,
  provenance: "self-reported",
  subject: { repo: repo(), commit: OID.head, tree: OID.headTree },
  policy: { fingerprint: POLICY, source: "protected-base", protection: "tool-path", minRun: 1, maxSkipped: 0 },
  scope: ["test"],
  commands: [{ cmd: "npm test", toolVersion: "node 22.0.0", exitCode: 0 }],
  report: { format: "tap", parsed: true, sha256: null, counts: { run: 5, passed: 5, failed: 0, skipped: 0 } },
  maskedFailures: 0,
  worktree: { clean: true, strayPaths: [] },
  runner: { identityVerified: true },
  result: "passed",
  at: AT,
  adapter: null,
});

export const aiReview = (): AiReview => ({
  schemaVersion: 0,
  id: "ai-1",
  changeId: CHANGE_ID,
  provenance: "ai-suggested",
  subject: {
    repo: repo(),
    baseCommit: OID.base,
    headCommit: OID.head,
    tree: OID.headTree,
    diffFingerprint: DIFF,
    instructionsFingerprint: INSTR,
  },
  agent: { cli: "codex", model: "unknown" },
  status: "succeeded",
  notRunReason: null,
  findings: [],
  at: AT,
});

const reviewSubject = (): DecisionTarget => ({
  repo: repo(),
  baseCommit: OID.base,
  headCommit: OID.head,
  tree: OID.headTree,
  patchId: PATCH,
  policyFingerprint: POLICY,
});

export const humanReview = (): HumanReview => ({
  schemaVersion: 0,
  id: "hr-1",
  changeId: CHANGE_ID,
  provenance: "human-decision",
  reviewer: { name: "reviewer", selfReview: false, identityVerified: true },
  subject: reviewSubject(),
  checkedScope: "전체 diff",
  checkReceiptIds: ["chk-1"],
  findings: [],
  verdict: "approve",
  at: AT,
});

export const cardIssued = (): DecisionEvent => ({
  schemaVersion: 0,
  type: "card-issued",
  cardId: "card-1",
  cardVersion: 1,
  target: reviewSubject(),
  question: "머지해도 될까요?",
  options: ["approve", "reject"],
  at: AT,
});

export const answerReceived = (): Extract<DecisionEvent, { type: "answer-received" }> => ({
  schemaVersion: 0,
  type: "answer-received",
  cardId: "card-1",
  cardVersion: 1,
  target: reviewSubject(),
  answer: "approve",
  by: { name: "owner", identityVerified: true },
  channel: "web",
  at: AT,
  adapter: null,
});

export const gateInput = (): MergeGateInput => ({
  schemaVersion: 0,
  change: change(),
  current: current(),
  targetRef: "refs/heads/main",
  expectedTargetOid: OID.base,
  requiredScopes: ["test"],
  checks: [checkReceipt()],
  aiReviews: [aiReview()],
  humanReviews: [humanReview()],
  decisions: [cardIssued(), answerReceived()],
});

export const mergeObservation = (): MergeObservation => ({
  schemaVersion: 0,
  changeId: CHANGE_ID,
  repo: repo(),
  targetRef: "refs/heads/main",
  oldOid: OID.base,
  newOid: OID.head,
  mergedTree: OID.headTree,
  via: "orbit-merge",
  provenance: "self-reported",
  at: AT,
  adapter: null,
});
