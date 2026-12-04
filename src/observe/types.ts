export type ReadCommand =
  | { kind: "journalctl"; service: string; since: string }
  | { kind: "docker-logs"; container: string; since: string }
  | { kind: "tail"; path: string; lines: number }
  | { kind: "systemctl-status"; service: string }
  | { kind: "cpu-stat" | "memory-info" | "disk-usage" }
  | { kind: "df" | "free" | "uptime" | "docker-ps" | "ps" };
export type SshAuth = { kind: "agent" } | { kind: "key-file"; path: string; passphrase: boolean } | { kind: "key-content"; passphrase: boolean } | { kind: "password" };
export type Connection =
  | { kind: "ssh"; sshPath?: string; sudo?: boolean; target: { alias: string } | { host: string; port: number; user: string; auth: SshAuth }; log: Extract<ReadCommand, { kind: "journalctl" | "docker-logs" | "tail" }> }
  | { kind: "cloudwatch"; region: string; group: string; pattern: string; auth: { kind: "default" } | { kind: "profile"; name: string } | { kind: "keys" } }
  | { kind: "cli-template"; cloud: "aws" | "azure" | "gcp" | "ncp" | "nhn"; auth: { kind: "cli-login" } | { kind: "keys" } };
export type TimeSlot = { format: "epoch-ms" | "epoch-s" | "iso" };
export type TemplateSpec = {
  cli: "aws" | "az" | "gcloud" | "ncloud" | "nhncloud";
  program: { exe: string; prefix: string[] };
  args: (string | { slot: "start" | "end" | "filter" })[];
  slots: { start?: TimeSlot; end?: TimeSlot; filter?: { max: number; fallback: string } };
  parse: { mode: "json"; items: string; time: string; timeFormat: "epoch-ms" | "epoch-s" | "iso"; message: string; id?: string; next?: string } | { mode: "lines" };
  env: { name: string; field: import("./secrets.ts").SecretField }[];
};
/** code: 실패 단계의 구조화된 CLI 문제(ORB-144) - 화면이 설치·로그인 안내를 고른다. 시험 결과 JSON 에만 있고 spec·해시와 무관하다. */
export type Step = { step: "cli" | "credentials" | "response" | "parse" | "errors" | "sample"; ok: true | false | "skipped"; reason: string; detail?: string; code?: import("./cli-guide.ts").CliProblemCode };
/** outcome = 이 시험이 드러낸 실행 결과(ORB-144) - 단계 판정과 별개로, 그 버전의 실행 파일 근거에 쓴다. 원천에도 같이 남는다. */
export type TestReport = { templateId: string; hash: string; at: string; ok: boolean; steps: Step[]; outcome?: import("./cli-guide.ts").RunOutcome | null };
export type TemplateCheck = { ok: boolean; items: { rule: string; ok: boolean; reason: string }[] };
export type Template = { id: string; sourceId: string; version: number; spec: TemplateSpec; hash: string; status: "proposed" | "applied" | "enabled" | "retired"; approvalId: string | null; test: TestReport | null; createdBy: string; at: string; updatedAt: string };
export type Cursor = { since: string; token?: string; end?: number; seen: string[]; seenTimes?: Record<string, number> };
export type SecretWriter = { pid: number; startedAt: number; connGen: number };
export type Source = {
  id: string; projectId: string; name: string; agentId: string; autoDiagnose: boolean; connection: Connection; errorPattern: string;
  /** 연결·인증·서버 키의 세대. 없으면 0. */
  connGen?: number;
  /** 금고 쓰기가 끝났다는 기록이 없으면 확인 성공을 근거로 쓰지 않는다. */
  secretWritePending?: true;
  /** 쓰기별 PID와 시작 시각. 연결 세대로 겹치는 쓰기를 구분한다. */
  secretWriters?: SecretWriter[];
  cursor: Cursor; hostKey: { key: string; fingerprint: string } | null; pendingHost: { key: string; fingerprint: string } | null;
  lastReadAt: string | null; lastAttemptAt: string | null; status: "new" | "ok" | "unreadable" | "stopped"; problem: string | null;
  catchingUp?: boolean;
  /**
   * 서비스(저장소, #476) - 이 소스가 지켜보는 서비스의 프로젝트 저장소 루트 commit. 이 소스의 새 사고 이슈에 붙고 그 저장소 담당에게 간다.
   * 정하지 않았으면 칸 자체가 없다(옛 소스 그대로). data JSON 칸이라 DB 이관은 없다.
   */
  repoRoot?: string;
  /** SSH 마법사가 첫 읽기를 끝낼 때까지 정기 읽기에서 제외해요. */
  setupPending?: true;
  /** 마지막 '연결·읽기 확인'(probe) 성공 시각(ORB-259) - 에러를 모으지 않으니 lastReadAt 과 따로 둔다. 옛 행은 없음. */
  lastProbeAt?: string | null;
  /** SSH 수치 감시. 원문 대신 백분율과 연속 초과 시작 시각만 남긴다(ORB-346). */
  metrics?: MetricConfig;
  metricState?: MetricState;
  /** 마지막 읽기 실패의 구조화된 CLI 문제(ORB-144) - 옛 행은 없음(= null). connection 밖이라 카드·틀 해시와 무관. */
  problemCode?: import("./cli-guide.ts").CliProblemCode | null;
  /** 마지막 못 읽음의 다음 길(ORB-367) - 던진 곳이 아는 사실로만 정한다. 옛 행·모르는 실패는 없음(= null). */
  problemNext?: ProblemNext | null;
  /** 마지막 읽기 실패의 원인(ORB-506·507). 옛 행은 없음. */
  problemReason?: ProblemReason | null;
  /** problemReason 을 낸 그 읽기가 쓴 키 파일 경로(ORB-507) - 키를 바꾼 뒤 옛 거절로 새 키의 권한 명령을 내지 않게. 키 파일이 아니면 없음. */
  problemKeyPath?: string | null;
  /**
   * CLI 안내의 근거(ORB-144) - CLI 가 실제로 돈 실행만 남긴다(실행 전에 멈춘 실패·원인 모를 실패는 바꾸지 않음).
   * lastAuth = 인증 결과가 드러난 마지막 실행(원천 공통 - 버전이 달라도 같은 로그인·금고 키를 쓴다).
   * programRuns = 틀 버전마다 마지막 실행(실행 파일 근거) - 버전마다 실행 파일이 다를 수 있어, 다른 버전의 실행이 덮어쓰지 않는다(Codex 델타7).
   */
  lastAuth?: import("./cli-guide.ts").CliRun | null;
  programRuns?: Record<string, import("./cli-guide.ts").CliRun>;
};
/**
 * 못 읽음의 다음 길(ORB-367). retry = 다시 하면 풀릴 수 있음(시간 상한·임시 폴더·끝을 확인 못 함) ·
 * connection = 연결 또는 인증에서 끊김 · host = 첫 서버 지문 확인 필요 · host-changed = 저장한 서버 지문 다시 확인 ·
 * secrets = 시크릿 저장소의 인증 · settings = 연결 설정(경로·sudo·서비스 이름·키 파일 권한) 고치기.
 */
export const PROBLEM_NEXT = ["retry", "connection", "host", "host-changed", "secrets", "settings"] as const;
export type ProblemNext = (typeof PROBLEM_NEXT)[number];
const PROBLEM_REASONS = ["key-missing", "key-unreadable", "key-format", "key-unverified", "key-permissions",
  "service-not-found", "container-not-found", "log-file-not-found", "log-target-unverified", "log-permission-denied", "timeout"] as const;
type ProblemReason = (typeof PROBLEM_REASONS)[number];
/** SSH 키 파일 인증의 키 경로 - 다른 인증 · 별칭 · SSH 아님은 null. */
export function connectionKeyPath(c: Source["connection"]): string | null {
  if (c.kind !== "ssh" || "alias" in c.target) return null;
  return c.target.auth.kind === "key-file" ? c.target.auth.path : null;
}
export function sourceProblemReason(value: unknown): ProblemReason | null {
  return PROBLEM_REASONS.find(reason => reason === value) ?? null;
}
/** 읽기 한 번의 결과 수(ORB-367) - 서로 다른 이슈 수. 같은 회차에 만들고 더한 이슈는 created 에만. more = 아직 남은 범위가 있음(밀린 로그·다음 쪽). */
/** lines: 끝 N줄만 읽는 방식(tail)이면 그 N - 그 앞의 로그는 읽지 않았으니 '없음'을 그 범위로만 말한다(RV1-3). */
export type ReadResult = { created: number; updated: number; more: boolean; lines?: number; issueIds: string[] };
export type MetricName = "cpu" | "memory" | "disk";
export type MetricConfig = { enabled: boolean; cpuPercent: number; memoryPercent: number; diskPercent: number; durationMinutes: number };
export type MetricSample = Record<MetricName, number>;
export type MetricState = { last: MetricSample & { at: string }; aboveSince: Partial<Record<MetricName, string>> };
export type Incident = { projectId: string; fingerprint: string; workItemId: string; sourceIds: string[]; firstAt: string; lastAt: string; count: number; snippet: string; routeReason: string; seen?: { key: string; source: string; log?: string; /** 이 원천이 이 줄을 센 횟수(없으면 1) */ n?: number }[] };
export type Action = { id: string; sourceId: string; name: string; kind: "systemctl-restart" | "docker-restart"; target: string; version: number };
