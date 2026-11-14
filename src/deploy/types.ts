import type { App } from "../core/app.ts";
export type ParameterRule = { kind: "fixed"; value: string } | { kind: "enum"; values: string[] } | { kind: "string"; max: number } | { kind: "integer"; min: number; max: number };
export type TargetSpec = {
  name: string; projectId: string; endpoint: string; job: string;
  transport: { kind: "https" } | { kind: "ssh-tunnel"; sourceId: string };
  parameters: Record<string, ParameterRule>; artifact: string | null;
};
/** deleting: 완전 삭제가 시작됐지만 금고 정리가 끝나지 않은 대상(ORB-222) — 확인·카드·설정 변경·금고 넣기를 받지 않고, 다시 지우기만 된다.
 * archived: 화면에서 "끈" 대상(ORB-222) — 확인·카드 발급을 받지 않고 목록에서 접힌다. 지우지 않는다(이력 보존). 켜져 있으면 칸이 없다(옛 대상의 정체 해시가 바뀌지 않게). */
export type Target = TargetSpec & { id: string; version: number; credentialRevision: number; configHash: string | null; enabled: boolean; transportIdentity?: string; archived?: true; deleting?: true;
  /** 대상 확인 때 고정한 job 정의의 칸별 지문(ORB-232). 이전 판 대상에는 없다. */
  configParts?: Record<string, string>;
  /** config.xml 을 읽을 권한(ExtendedRead)이 없어 파라미터 이름만 확인했다(ORB-235). */
  configUnread?: boolean };
/** 대상 확인에서 본 job 조건 하나(ORB-221). 서버는 id·상태만 보내고 문장은 화면이 정한다. required 가 아닌 것은 권장 — 확인 실패로 만들지 않는다. */
export type JobCheck = { id: "param:ORBIT_DEPLOYMENT_ID" | "param:ORBIT_COMMIT" | "git:ORBIT_COMMIT" | "artifact"; status: "ok" | "missing" | "unknown" | "off"; required: boolean };
export type HttpReply = { status: number; location?: string; body: string };
export type DeploymentConnection = {
  request(method: "GET" | "POST", path: string, authorization: string, body?: string, beforeSend?: () => void): Promise<HttpReply>;
  close(): Promise<void>;
};
export type DeploymentTransport = { open(app: App, target: Target, signal?: AbortSignal): Promise<DeploymentConnection> };
export type DeployIntent = {
  deploymentId: string; targetId: string; targetHash: string; projectId: string;
  root: string; branch: string; remote: string; commit: string; tree: string;
  /** ORB-235 전 카드에만 있다 — 지금은 묶지 않는다. */
  budgetRevision?: string; parameters: Record<string, string>; reason: string; evidence: string;
  transportIdentity?: string;
};
export type Deployment = {
  id: string; approvalId: string; projectId: string; targetId: string; runId: string; bootId: string;
  actor: string; cardId: string; version: number; viewHash: string; targetHash: string; attempts: number;
  status: "reserved" | "queued" | "running" | "succeeded" | "failed" | "aborted" | "unknown" | "held";
  reason: string; queueId: number | null; buildNumber: number | null; createdAt: string; updatedAt: string;
  appVerification: string;
  jobIdentity?: string;
  transportIdentity?: string;
  lockReleased?: { by: string; at: string };
};
export const DEPLOY_GAPS = "config.xml 밖의 스크립트·의존성 내용은 확인하지 못해요. Jenkins·클라우드 과금은 Orbit 원장 밖이에요. 실제 Jenkins 측정은 실측 대기예요.";
