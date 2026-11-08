import type { App } from "../core/app.ts";
export type ParameterRule = { kind: "fixed"; value: string } | { kind: "enum"; values: string[] } | { kind: "string"; max: number } | { kind: "integer"; min: number; max: number };
export type TargetSpec = {
  name: string; projectId: string; endpoint: string; job: string;
  transport: { kind: "https" } | { kind: "ssh-tunnel"; sourceId: string };
  parameters: Record<string, ParameterRule>; artifact: string | null;
};
export type Target = TargetSpec & { id: string; version: number; credentialRevision: number; configHash: string | null; enabled: boolean; transportIdentity?: string };
export type HttpReply = { status: number; location?: string; body: string };
export type DeploymentConnection = {
  request(method: "GET" | "POST", path: string, authorization: string, body?: string, beforeSend?: () => void): Promise<HttpReply>;
  close(): Promise<void>;
};
export type DeploymentTransport = { open(app: App, target: Target, signal?: AbortSignal): Promise<DeploymentConnection> };
export type DeployIntent = {
  deploymentId: string; targetId: string; targetHash: string; projectId: string;
  root: string; branch: string; remote: string; commit: string; tree: string;
  budgetRevision: string; parameters: Record<string, string>; reason: string; evidence: string;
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
