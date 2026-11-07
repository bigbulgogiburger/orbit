export type ReadCommand =
  | { kind: "journalctl"; service: string; since: string }
  | { kind: "docker-logs"; container: string; since: string }
  | { kind: "tail"; path: string; lines: number }
  | { kind: "systemctl-status"; service: string }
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
export type Step = { step: "cli" | "credentials" | "response" | "parse" | "errors" | "sample"; ok: true | false | "skipped"; reason: string; detail?: string };
export type TestReport = { templateId: string; hash: string; at: string; ok: boolean; steps: Step[] };
export type TemplateCheck = { ok: boolean; items: { rule: string; ok: boolean; reason: string }[] };
export type Template = { id: string; sourceId: string; version: number; spec: TemplateSpec; hash: string; status: "proposed" | "applied" | "enabled" | "retired"; approvalId: string | null; test: TestReport | null; createdBy: string; at: string; updatedAt: string };
export type Cursor = { since: string; token?: string; end?: number; seen: string[]; seenTimes?: Record<string, number> };
export type Source = {
  id: string; projectId: string; name: string; agentId: string; autoDiagnose: boolean; connection: Connection; errorPattern: string;
  cursor: Cursor; hostKey: { key: string; fingerprint: string } | null; pendingHost: { key: string; fingerprint: string } | null;
  lastReadAt: string | null; lastAttemptAt: string | null; status: "new" | "ok" | "unreadable"; problem: string | null;
};
export type Incident = { projectId: string; fingerprint: string; workItemId: string; sourceIds: string[]; firstAt: string; lastAt: string; count: number; snippet: string; routeReason: string };
export type Action = { id: string; sourceId: string; name: string; kind: "systemctl-restart" | "docker-restart"; target: string; version: number };
