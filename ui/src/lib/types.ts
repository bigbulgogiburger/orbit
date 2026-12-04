// 서버가 돌려주는 모양(src/org·src/approvals·src/web 의 타입을 화면에 필요한 만큼만 옮겼다).
import type { OrbLook } from "../../../src/core/orb-look.ts";
import type { ProblemNext } from "./observe.ts";
export type Person = { id: string; name: string; role: "owner" | "approver" | "viewer"; createdAt: string };
export type Session = { person: Person; csrf: string; version: string; bootId: string; now: string; platform?: string };

/** SSH 연결 시험 응답의 단계 하나. */
export type SshProbeStep = {
  step: "resolve" | "tcp" | "hostkey" | "auth" | "read";
  state: "ok" | "blocked" | "skipped" | "unknown";
  ms: number;
  reason: string;
  problemNext: ProblemNext | null;
  admission?: "BUDGET_HARD" | "BUDGET_UNSET" | "BUDGET_RESERVED" | "BUDGET_UNSETTLED" | "BUDGET_UNKNOWN_USAGE" | "BUDGET_UNPRICED" | "ESTOP" | "stopped";
  hostKey?: { algorithm: "ED25519"; fingerprint: string };
};
/** 저장소 붙이기의 폴더 찾기(ORB-217) - src/web/folders.ts 의 FolderList. */
export type FolderList = {
  platform: string;
  home: string;
  path: string;
  parent: string | null;
  isRepo: boolean;
  roots: string[];
  entries: { name: string; path: string; repo: boolean }[];
  truncated: boolean;
};

/**
 * baseBranch(#470): 이 저장소의 기본 branch - null 이면 프로젝트 감시 branch 첫째를 따른다(lib/work-links.ts repoBranchOf).
 * branchMissing: 감시가 그 branch 를 찾지 못했는가. 옛 서버면 둘 다 없다(없으면 감시 branch 를 따르고, 못 찾았다고 말하지 않는다).
 */
export type Repo = { rootCommit: string; path: string; name: string; addedAt: string; baseBranch?: string | null; branchMissing?: boolean };
export type Project = {
  id: string;
  name: string;
  mode: string;
  customerId: string | null;
  watchBranches: string[];
  archived: boolean;
  allowUnattendedLocal: boolean;
  execLocation: string;
  repos: Repo[];
  createdAt: string;
  updatedAt: string;
};

export type Agent = {
  look: OrbLook | null;
  id: string;
  name: string;
  title: string;
  role: string;
  projectId: string | null;
  reportsTo: string | null;
  brain: string;
  reviewBrain: string | null;
  heartbeatSec: number;
  autoPickup: boolean;
  autoStart: boolean;
  instructions: string;
  status: "active" | "paused" | "retired";
  holds: string[];
  createdAt: string;
  updatedAt: string;
  version: number;
};
export type OrgNode = Agent & { reports: OrgNode[] };

export type Run = {
  id: string;
  agentId: string | null;
  projectId: string | null;
  workItemId: string | null;
  kind: string;
  brain: string | null;
  refs: Record<string, unknown>;
  status: "running" | "succeeded" | "failed" | "cancelled" | "held";
  outcome: string | null;
  summary: string;
  error: string | null;
  usage: { in: number; out: number; cacheRead: number; cacheWrite: number } | null;
  costUsd: number | null;
  costStatus: string;
  /** 원장 줄의 상태(ORB-539) - 서버가 원장 줄이 있을 때만 싣는다. 없으면 화면은 지금처럼 금액을 본다. */
  costLedger?: "reported" | "estimated" | "unpriced" | "subscription" | "none";
  startedAt: string;
  endedAt: string | null;
};

export type WorkItem = {
  id: string;
  projectId: string;
  goalId: string | null;
  title: string;
  body: string;
  kind: string;
  priority: string;
  status: string;
  assigneeAgentId: string | null;
  checkoutRunId: string | null;
  blockedBy?: { kind: "run"; runId: string } | { kind: "manual" } | null;
  source: string;
  externalRef: string | null;
  slaResolveBy: string | null;
  labels: string[];
  /** 상위 이슈(#472). 옛 응답에는 없을 수 있다. */
  parentId?: string | null;
  /** 어느 저장소의 일인지(#469, project_repos.root_commit) - 비어 있으면 옛 동작(저장소 하나인 프로젝트는 그 저장소). */
  repoRoot?: string | null;
  /** 이 이슈가 끝나면 뒤 이슈의 지시문에 넘길 약속 메모(#473, 서버가 가린 글). */
  promiseNote?: string;
  /** 먼저 끝나야 할 이슈 id(#471, 만든 순서). */
  dependsOn?: string[];
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  version: number;
};
/**
 * pickup(ORB-300): 할 일이고 아무도 안 집었을 때 - 리드가 스스로 집는지(by) 또는 왜 안 집는지(why). 옛 서버·다른 상태면 없음/null.
 * after(ORB-319): 리드가 이 일감보다 먼저 집을 할 일 - 있으면 '다음 틱'이 아니라 그 일감 다음 차례다.
 */
export type WorkPickup = { by: string | null; why: string | null; after?: { id: string; title: string; ahead?: number } };
/** 앞 이슈 중 아직 끝나지 않은 것(#471, 취소 포함 - 취소는 통과가 아니다). 제목은 서버가 가렸다. */
export type WaitingOn = { id: string; title: string; status: string };
/** waitingOn: 상세 응답에만 있다. 없는데 dependsOn 이 있으면 모름이다(통과로 보지 않는다). */
export type WorkDetail = WorkItem & { projectName: string; createdByName: string; pickup?: WorkPickup | null; waitingOn?: WaitingOn[] };

export type Goal = {
  id: string;
  title: string;
  body: string;
  parentId: string | null;
  status: "active" | "done" | "dropped";
  createdAt: string;
  updatedAt: string;
  total: number;
  done: number;
  blocked: number;
  children: Goal[];
};

export type ApprovalOption = { answer: string; label: string; effect: string };
export type Approval = {
  id: string;
  cardId: string;
  version: number;
  kind: string;
  subjectKey: string;
  projectId: string | null;
  title: string;
  body: string;
  options: ApprovalOption[];
  recommend: string | null;
  viewHash: string;
  payload?: Record<string, unknown>;
  /** 화면 표시용 값(viewHash 밖, ORB-519) - 시작 카드 제목 안 이슈 제목 구간. 옛 카드 · 옛 서버는 없음(null) = 제목 원문 */
  display?: { issue: { start: number; text: string } } | null;
  status: "open" | "answered" | "applied" | "expired" | "superseded";
  answer: string | null;
  /** 답한 사람 id - 서버가 카드를 그대로 펼쳐 싣는다. 공수 확인 창이 실제로 확정되는 수를 셀 때만 쓴다(#436) */
  answeredBy?: string | null;
  answeredByName: string | null;
  identityVerified: boolean | null;
  channel: string | null;
  answeredAt: string | null;
  appliedAt: string | null;
  applyResult: string | null;
  /** 서버가 계산한 '이 사람이 이 카드에 답할 수 있는가'. 없으면 비활성(fail-closed). */
  canAnswer?: boolean;
  canApply?: boolean;
  /** 이 사람에게 막힌 선택지 → 이유. 서버가 낸 값이고 권한은 서버가 다시 본다. */
  blockedAnswers?: Record<string, string>;
  /** 이 종류에 누가 답하나(ORB-244) - manage: 프로젝트 owner·전체 owner(프로젝트 없으면 전체 owner), approve: 결정 권한. */
  answerBy?: "approve" | "manage";
  expiresAt: string | null;
  expiredReason: string | null;
  createdBy: string;
  createdAt: string;
};

export type Notification = {
  id: string;
  projectId: string | null;
  kind: string;
  severity: "info" | "warn" | "urgent";
  title: string;
  body: string;
  ref: string | null;
  /** 같은 경보를 한 번만 남기는 열쇠(서버 notify.ts). 회수 알림은 hb:reaped:<run id> - 그 실행으로 잇는 데 쓴다(#436 가 19). 옛 서버는 없음. */
  dedupeKey?: string | null;
  at: string;
  readAt: string | null;
  /** 막힘·보류 사유 코드(ORB-291) - 본문에는 없고 작은 표지·다음 길에만 쓴다. 예전 알림·옛 서버는 없음. */
  code?: string | null;
};

export type AttentionKind = "decide" | "apply" | "gap" | "blocked" | "alert";
/** code·run: 화면이 쉬운 말로 바꿀 재료(src/web/attention.ts, ORB-255 Z-24). */
export type AttentionItem = { kind: AttentionKind; cardKind?: string; mark: string; title: string; why: string; projectId: string | null; href: string; at: string | null; /** 위임 후보의 줄 - 그 후보를 만든 에이전트(서버가 싣는다) */ agentId?: string; workOrigin?: "monitoring" | "ordinary" | "unknown"; code?: string; /** 시작 카드 제목 안 이슈 제목 구간(서버 display.issue, 제목과 같은 가림, ORB-519) - 옛 서버 · 옛 카드는 없음 */ titleIssue?: { start: number; text: string }; run?: { kind: string; status: string; outcome: string | null; summary: string; error: string | null; brain: string | null; refs: Record<string, unknown> }; by?: string; /** 알림에서 온 줄 - 알림 칸과 겹침을 id 로 가른다(ORB-324) */ notificationId?: string };
export type Attention = { items: AttentionItem[]; readOnlyDecisions?: AttentionItem[]; counts: Record<AttentionKind, number>; summary: { projects: number; running: number; agents: number; /** 지금 모두 멈춤인지(ORB-324) - 옛 서버는 보내지 않는다 */ estop?: boolean } };

export type BrainAuthMode = "cli-login" | "vault-key" | "env";
/** keyPresent: null = 금고를 읽지 못해 확인 불가(vault-key 일 때만 뜻이 있음). unsupported: 더 지원하지 않는 종류 - 표시하고 지우기만. 응답 읽기는 lib/brains.ts. */
export type Brain = { name: string; kind: string; label: string; model: string | null; permission: "read-only" | "workspace-write"; timeoutSec: number; builtin?: boolean; windowsSandbox?: "user" | "unelevated"; auth?: { mode: BrainAuthMode; env?: string }; keyPresent?: boolean | null; unsupported?: boolean; envAllow?: string[]; options?: Record<string, unknown>; baseUrlWarning?: "query" | "hidden"; /** 지금 설정에서 사람이 마지막으로 누른 연결 확인(서버 보관, ORB-272) - 설정이 바뀌었으면 null */ lastProbe?: { status: "pass" | "warn" | "fail"; at: string } | null; /** 저장된 줄의 세대 지문 - 키만 바꿔도 달라져 이 카드에서 돌린 옛 결과를 버린다(ORB-272) */ probeGen?: string };
export type BrainProbe = { status: "pass" | "warn" | "fail"; checks: { code: string; level: "info" | "warn" | "error"; message: string }[]; version: string | null; at: string; login?: { status: "logged-in" | "logged-out" | "unknown"; authMethod: "claude.ai" | "api-key" | "chatgpt" | null }; keyPresent?: boolean | null };
/** GET /api/brains/detect(ORB-196) - 만들기 전에 이 PC 에서 찾은 CLI. 찾지 못했으면 login 은 null. */
export type DetectedBrain = { kind: "claude-code" | "codex"; found: boolean; login: { status: "logged-in" | "logged-out" | "unknown"; authMethod: string | null } | null };
/** 읽기 전용 확인 시험의 마지막 결과 - current 가 false 면 그 뒤 프로필·CLI 가 바뀌어 효력이 없다. */
export type ReadOnlyStatus = { verdict: "proved" | "failed" | "unproven"; reasons: { code: string; message: string }[]; at: string; current: boolean };

export type AuditEntry = { id: number; at: string; actor: string; action: string; subject: string; detail: unknown };

export type CardOption = { answer: string; label: string; effect: string };
export type CardView = {
  question: string;
  base: string;
  head: string;
  tree: string;
  policy: { source: string; fingerprint: string };
  checks: { state: string; label: string; receiptId: string | null; reasons: string[]; counts: string | null };
  ai: { state: string; label: string; total: number; requiredOpen: number; reason: string | null; /** 옛 빌드가 저장한 카드에는 없다 */ staleReason?: string | null; findings: { id: string; required: boolean; text: string }[] };
  /** 이 변경의 지금 값과 맞는 사람 검토 기록(ORB-252) - 없으면 칸이 없다. */
  humans?: { verdict: "approve" | "reject"; reviewer: string; checkedScope: string; identityVerified: boolean; at: string }[];
  checkedScope: string[];
  gaps: string[];
  options: CardOption[];
  recommend: { answer: string; reason: string };
};
export type CardVersion = {
  version: number;
  state: string;
  answer: string | null;
  answeredBy: string | null;
  identityVerified: boolean | null;
  applied: boolean;
  expiredReason: string | null;
  fresh: boolean;
  staleReason: string | null;
  issuedViewHash: string | null;
  answeredAt?: string;
};
export type CardState = {
  available: boolean;
  reason?: string;
  code?: string;
  cardId?: string;
  view?: CardView;
  viewHash?: string;
  head?: string;
  base?: string;
  versions?: CardVersion[];
  latest?: number;
  invalid?: string[];
  others?: { cardId: string; version: number; state: string; answer: string | null; tree: string; head: string; base: string; at: string }[];
  /** 이 범위가 위임 후보면 그 이슈(서버가 위임 실행에서 찾는다) - 변경 화면 머리의 이름. 아니거나 못 찾으면 null. */
  work?: { id: string; title: string } | null;
};

export type ProjectMember = { personId: string; name: string; role: "owner" | "approver" | "viewer" };
/** 무인 실행 안내(ORB-300) - 서버 입장 규칙 그대로. 없으면(옛 서버) 화면은 예전 한 줄로. */
export type UnattendedView = { isolated: boolean; allowLocal: boolean; checks: { ok: boolean; reason: string }; delegate: { ok: boolean; reason: string } };
export type ProjectDetail = { project: Project; agents: Agent[]; runs: Run[]; work: WorkItem[]; approvals: Approval[]; members: ProjectMember[]; canManageMembers: boolean; unattended?: UnattendedView;
  /** runs 에서 성공한 모니터링 정기 읽기를 하나라도 뺐는가 - 화면이 뺐다고 말할지 정한다. 옛 서버면 없음. */
  runsHidObserveReads?: boolean };
/** GET /api/brains - reviewProfiles 는 AI 리뷰 프로필 이름만(argv·env 없음), 못 읽으면 [] + reviewProfilesError. */
export type BrainList = { brains: Brain[]; reviewProfiles?: string[]; reviewProfilesError?: boolean };
export type DeployTarget = import("../../../src/deploy/types.ts").Target & {settingsLocked:boolean;used:boolean;
  /** 이 대상으로 받아 둔 열린·접수된 배포 카드 수(ORB-318) - 끄면 만료된다. 옛 서버면 없음. */
  openCards?:number;transportIdentityChanged:boolean;secrets:{token:boolean|null;username:boolean|null};
  /** 마지막 대상 확인(ORB-273) - 실패 이유 코드는 다음 확인 전까지 남는다. 옛 서버면 없음. */
  lastVerify?:import("../../../src/deploy/store.ts").LastVerify|null;
  /** 토큰을 금고에서 읽지 못해 고정값 · 선택값을 모두 가렸다(API-NOTES 6절, 레인 A). 토큰을 읽었거나 옛 서버면 없음. */
  parametersHidden?:"token-unverified"};
export type Deployment = import("../../../src/deploy/types.ts").Deployment;
export type JobCheck = import("../../../src/deploy/types.ts").JobCheck;

/** 서버 행동 카드의 실행 기록(GET /api/observe/actions/:id/execution, src/observe/operations.ts `ExecutionView`). */
export type ObserveExecution = { approvalId: string; runId: string | null; status: string; result: string | null };
