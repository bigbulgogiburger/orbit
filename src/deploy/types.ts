import type { App } from "../core/app.ts";
export type ParameterRule = { kind: "fixed"; value: string } | { kind: "enum"; values: string[] } | { kind: "string"; max: number } | { kind: "integer"; min: number; max: number };
export type TargetSpec = {
  name: string; projectId: string; endpoint: string; job: string;
  transport: { kind: "https" } | { kind: "ssh-tunnel"; sourceId: string };
  parameters: Record<string, ParameterRule>; artifact: string | null;
  /** 이 대상이 받는 저장소(프로젝트 저장소의 루트 commit, #475). 정하지 않았으면 칸이 없다 - 옛 대상의 정체 해시가 바뀌지 않게. */
  repoRoot?: string;
  /** 먼저 배포할 대상 id(#475). 없으면 칸이 없다(위와 같은 까닭). */
  after?: string;
};
/** 먼저 배포할 대상 줄의 한 칸(#475 R19) - 맨 앞 대상부터 이 대상 바로 앞까지. 판정은 card.ts 의 한 함수가 하고 이것은 그 결과를 풀어 보인다. */
export type OrderStep = { targetId: string; name: string | null; state: "succeeded" | "none" | "missing" | "unavailable" | "unknown"; connectionUnverified?: true };
/** hold 는 막힌 코드(없으면 null), reason 은 "<코드>: <문장>", holdTargetId 는 먼저 배포해야 할 대상(줄에서 막힌 때만), holdWorkId 는 기다리는 이슈(ORDER_WAITING 때만). */
export type OrderView = { chain: OrderStep[]; hold: string | null; reason?: string; holdTargetId?: string; holdWorkId?: string };
/** deleting: 완전 삭제가 시작됐지만 금고 정리가 끝나지 않은 대상(ORB-222) - 확인·카드·설정 변경·금고 넣기를 받지 않고, 다시 지우기만 된다.
 * archived: 화면에서 "끈" 대상(ORB-222) - 확인·카드 발급을 받지 않고 목록에서 접힌다. 지우지 않는다(이력 보존). 켜져 있으면 칸이 없다(옛 대상의 정체 해시가 바뀌지 않게). */
export type Target = TargetSpec & { id: string; version: number; credentialRevision: number; configHash: string | null; enabled: boolean; transportIdentity?: string; archived?: true; deleting?: true;
  /** Server-only positions of known old credentials still in legacy rules. */
  retiredTokenSlots?: { name: string; index: number }[];
  /** 대상 확인 때 고정한 job 정의의 칸별 지문(ORB-232). 이전 판 대상에는 없다. */
  configParts?: Record<string, string>;
  /** config.xml 을 읽을 권한(ExtendedRead)이 없어 파라미터 이름만 확인했다(ORB-235). */
  configUnread?: boolean };
/** 대상 확인에서 본 job 조건 하나(ORB-221). 서버는 id·상태만 보내고 문장은 화면이 정한다. required 가 아닌 것은 권장 - 확인 실패로 만들지 않는다. */
export type JobCheck = { id: "param:ORBIT_DEPLOYMENT_ID" | "param:ORBIT_COMMIT" | "git:ORBIT_COMMIT" | "artifact" | "repository-access"; status: "ok" | "missing" | "unknown" | "off"; required: boolean };
export type JobParameter = { name: string; type: ParameterRule["kind"]; choices?: string[]; default?: string; defaultHidden?: true } | { name: string; type: "secret" };
export type JenkinsVerifyStep = {
  step: "reach" | "auth" | "job" | "parameters";
  state: "ok" | "blocked" | "skipped" | "unknown";
  ms: number | null;
  reason: "ok" | "unreachable" | "credentials-missing" | "auth-rejected" | "job-not-found" | "required-parameters-missing" | "unverified" | "previous-blocked";
};
export type JenkinsVerification = Target & { checks: JobCheck[]; verification: { steps: JenkinsVerifyStep[]; parameters: JobParameter[]; configHash?: string } };
export type HttpReply = { status: number; location?: string; body: string };
export type DeploymentConnection = {
  request(method: "GET" | "POST", path: string, authorization: string, body?: string, beforeSend?: () => void): Promise<HttpReply>;
  close(): Promise<void>;
};
export type DeploymentTransport = { open(app: App, target: Target, signal?: AbortSignal): Promise<DeploymentConnection> };
export type DeployIntent = {
  deploymentId: string; targetId: string; targetHash: string; projectId: string;
  root: string; branch: string; remote: string; commit: string; tree: string;
  /** ORB-235 전 카드에만 있다 - 지금은 묶지 않는다. */
  budgetRevision?: string; parameters: Record<string, string>; reason: string; evidence: string;
  transportIdentity?: string;
  repositoryKeysUrl?: string;
};
export type HeadView = { commit: string; tree: string; order?: OrderView };
export type Deployment = {
  id: string; approvalId: string; projectId: string; targetId: string; runId: string; bootId: string;
  actor: string; cardId: string; version: number; viewHash: string; targetHash: string; attempts: number;
  status: "reserved" | "queued" | "running" | "succeeded" | "failed" | "aborted" | "unknown" | "held";
  reason: string; queueId: number | null; buildNumber: number | null; createdAt: string; updatedAt: string;
  appVerification: string;
  jenkinsBuildUrl?: string;
  repositoryKeysUrl?: string;
  failure?: { kind: import("./failure.ts").FailureKind };
  jobIdentity?: string;
  transportIdentity?: string;
  lockReleased?: { by: string; at: string };
};
export const DEPLOY_GAPS = "config.xml 밖의 스크립트·의존성 내용은 확인하지 못해요. Jenkins·클라우드 과금은 Orbit 원장 밖이에요."; // ORB-296 S13: 내부 개발 문구(측정 대기 표시)는 사용자에게 내보내지 않는다
/** 운반 종류의 화면 이름(ORB-296 S12·G-31) - 새 배포 카드 본문에 원값 'ssh-tunnel' 대신. 고르는 칸(ui deploy.tsx)과 같은 말. */
export const TRANSPORT_LABEL: Readonly<Record<string, string>> = { https: "HTTPS", "ssh-tunnel": "SSH 터널(등록 SSH 소스)" };
