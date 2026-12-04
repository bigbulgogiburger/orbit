// 두뇌 칸 규격 - claude-code·codex·orbit(자체)·fake 가 모두 이 모양으로 꽂힌다.
// 불변식: 최종 결과 이벤트가 없거나 스트림이 잘리면 "unparseable", 완료가 아니거나 공급자가 멈췄는지 모르면 그 일은 HOLD.
// 두뇌가 낸 글은 자료일 뿐이다 - 실행하지 않고, 비용·세션은 구조 이벤트에서만 읽는다(자연어에서 긁지 않는다).
import type { CostStatus, Usage } from "../org/runs.ts";
import type { ActivityTool } from "./activity.ts";
import { authOf } from "./auth.ts";
import { type PricingAuth, pricingAuthOf } from "./pricing.ts";

export const BRAIN_KINDS = ["claude-code", "codex", "orbit", "fake"] as const;
export type BrainKind = (typeof BRAIN_KINDS)[number];
/**
 * 도구 없는 대화(관측 진단·오브 꾸미기·명령 틀 제안)에 쓸 수 있는 종류(ORB-234). 증명 대신 "바꿀 수 없게": 그 세 기능은 읽기 전용·noTools·빈 임시 폴더로
 * 돌리고 도구 흔적이 오면 결과를 버린다. codex 는 읽기 전용 샌드박스, orbit 은 noTools 면 도구를 보내지 않는다. 지원 끝난 종류는 거절.
 * 화면 ui/src/lib/brains.ts 의 CHAT_KINDS 와 같아야 한다.
 */
export const NO_TOOL_CHAT_KINDS: readonly string[] = ["claude-code", "codex", "orbit", "fake"];
export const noToolChat = (p: { kind: string; unsupported?: boolean }): boolean => p.unsupported !== true && NO_TOOL_CHAT_KINDS.includes(p.kind);
export const noToolChatRefusal = (what: string): string => `이 모델은 더 지원하지 않는 종류라 ${what}에 쓸 수 없어요 - Claude Code·Codex·API 모델을 골라 주세요`;
export type BrainAuth = { mode: "cli-login" | "vault-key" | "env"; env?: string };
export type WindowsSandbox = "user" | "unelevated";
export const CODEX_WEAK_ISOLATION = "격리 약함(관리자 설정 없는 codex Windows 샌드박스)";

export type BrainProfile = {
  name: string;
  kind: BrainKind;
  /** 표시용 한 줄. */
  label: string;
  model: string | null;
  /** codex 전용. 없거나 user 면 사용자 Codex 설정 그대로(인자 추가 없음). */
  windowsSandbox?: WindowsSandbox;
  /** 실행 파일(기본: 종류별 이름). 안전 문자만. */
  cli: string | null;
  /** 두뇌 자식 프로세스에 넘길 환경변수 이름(값은 기록하지 않는다). 기본 0개 - 기본 허용 목록(PATH 등)만 간다. */
  envAllow: string[];
  auth?: BrainAuth;
  /** 지원 종료된 옛 종류는 표시·삭제만 허락한다. */
  unsupported?: boolean;
  /** read-only: 파일을 고치지 않는 일(리뷰·요약) · workspace-write: 작업공간 안에서만 고침. */
  permission: "read-only" | "workspace-write";
  timeoutSec: number;
  /** 이 시간 동안 아무 출력이 없으면 멈춘 것으로 본다. */
  inactivitySec: number;
  /** 실행 장소 이름(기본 local). */
  location: string;
  /** 종류별 추가 설정(예: fake 의 시나리오, orbit 의 API 형식). */
  options: Record<string, unknown>;
  builtin: boolean;
};

/**
 * 실행 당시의 선택을 남긴다. 나중 프로필을 바꿔도 옛 run 의 경고는 바뀌지 않는다.
 * brainAuth 는 그때의 값 매기기용 로그인 방식 - 원장이 이것으로 구독 · 쓴 만큼을 가른다(ORB-539, 도는 사이 프로필을 바꿔도 이미 쓴 API 요금이 구독으로 바뀌지 않게).
 */
export function brainRunInfo(p: BrainProfile): { brainWindowsSandbox?: WindowsSandbox; brainIsolationWarning?: string; brainAuth?: PricingAuth } {
  const auth = pricingAuthOf(p.kind, authOf(p).mode, p.envAllow);
  const at = auth === null ? {} : { brainAuth: auth };
  if (p.kind !== "codex") return at;
  return { ...at, brainWindowsSandbox: p.windowsSandbox ?? "user", ...(p.windowsSandbox === "unelevated" ? { brainIsolationWarning: CODEX_WEAK_ISOLATION } : {}) };
}

export type BrainTask = {
  /** 이 호출을 감싼 실행 기록(설정 변경 관측 알림을 묶을 때). */
  runId?: string;
  /** 두뇌에게 줄 지시 전체(일감·기억·스킬·인계 문서가 합쳐진 것). */
  prompt: string;
  /** 작업공간(위임이면 후보 worktree). */
  cwd: string;
  /** 이어 갈 세션(같은 두뇌·같은 지문일 때만). */
  resumeSession?: string | null;
  /** 중단 신호. */
  signal?: AbortSignal;
  /** 진행 이벤트(화면·임대 연장용). 내용은 자료일 뿐이다. */
  onEvent?: (e: BrainEvent) => void;
  /** 판정 전용 원문. 저장·표시하지 않고 판정 뒤 버린다. 표시 이벤트는 증거로 쓰지 않는다. */
  onEvidence?: (e: BrainEvidence) => void;
  /** 도구 호출의 구조 원문(이름 + 자르지 않은 입력, ORB-198 R1). 판정 전용 - 저장·표시·감사하지 않고 판정 뒤 버린다. 지금은 claude 만 낸다. */
  onToolUse?: (t: { name: string; input: unknown }) => void;
  /** 최종 답의 판정 전용 원문. 저장·표시하지 않고 형식·비밀 검증 뒤 버린다. */
  onFinalText?: (rawText: string) => void;
  /** 자식 pid 를 알게 되면 부른다. */
  onSpawn?: (pid: number) => void;
};

export type BrainEvent = { kind: "init" | "text" | "tool" | "usage" | "error" | "other"; text: string; at: string; activityTool?: ActivityTool };
/** rawText 는 가리지 않은 기존 판정 범위이고, 범위를 넘은 원문은 truncated 로 표시한다. */
export type BrainEvidence = { kind: BrainEvent["kind"]; rawText: string; truncated: boolean };

export type BrainOutcome = "completed" | "failed" | "timeout" | "inactivity" | "cancelled" | "crash" | "unparseable" | "unavailable";

export type BrainRun = {
  outcome: BrainOutcome;
  exitCode: number | null;
  signal: string | null;
  finalText: string;
  events: number;
  usage: Usage | null;
  usageComplete: boolean;
  cost: { usd: number | null; status: CostStatus };
  /** 자식 프로세스가 끝났다는 증거가 있으면 true, 모르면 "unknown"(→ HOLD). */
  providerStopped: true | "unknown";
  sessionKey: string | null;
  model: string | null;
  error: string | null;
  /** 실패의 갈래(있을 때만) - auth(키·권한) · bad_request(요청이 틀림) · transient(일시 오류 - 다시 해 볼 만함). 재시도 판단용. */
  errorFamily?: "auth" | "bad_request" | "transient" | null;
  /** 가린(비밀 제거) 원문 로그 - 영수증 옆에 남긴다. */
  log: string;
  /**
   * 권한 거부(ORB-200) - 읽기 전용 프로필 실행에서 어댑터가 구조 거부 경로로만 센 도구별 횟수(denials.ts). 모델 글은 세지 않는다.
   * 없거나 빈 목록이면 거부 근거 없음. 쓰기 권한 실행의 거부는 싣지 않는다.
   */
  denials?: BrainDenial[];
};
export type BrainDenial = { tool: string; count: number };

export type BrainProbe = { status: "pass" | "warn" | "fail"; checks: { code: string; level: "info" | "warn" | "error"; message: string }[]; version: string | null; at: string; login?: { status: "logged-in" | "logged-out" | "unknown"; authMethod: string | null }; keyPresent?: boolean | null };

/** 그 일의 판정이 HOLD 여야 하는가(규격 불변식 1). */
export const mustHold = (r: BrainRun): boolean => r.outcome !== "completed" || r.providerStopped === "unknown";

export const emptyRun = (outcome: BrainOutcome, error: string, log = ""): BrainRun => ({
  outcome,
  exitCode: null,
  signal: null,
  finalText: "",
  events: 0,
  usage: null,
  usageComplete: false,
  cost: { usd: null, status: "unpriced" },
  providerStopped: outcome === "unavailable" ? true : "unknown",
  sessionKey: null,
  model: null,
  error,
  log,
});
