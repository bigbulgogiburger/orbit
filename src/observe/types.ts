export type VaultLike = {
  status(): Promise<{ ok: true; backend: string } | { ok: false; reason: string }>;
  set(ref: string, value: string): Promise<void>;
  get(ref: string): Promise<string | null>;
  delete(ref: string): Promise<void>;
};
export type ReadCommand =
  | { kind: "journalctl"; service: string; since: string }
  | { kind: "docker-logs"; container: string; since: string }
  | { kind: "tail"; path: string; lines: number }
  | { kind: "systemctl-status"; service: string }
  | { kind: "df" | "free" | "uptime" | "docker-ps" | "ps" };
export type SshAuth = { kind: "agent" } | { kind: "key-file"; path: string; passphrase: boolean } | { kind: "key-content"; passphrase: boolean } | { kind: "password" };
export type Connection =
  | { kind: "ssh"; sshPath?: string; sudo?: boolean; target: { alias: string } | { host: string; port: number; user: string; auth: SshAuth }; log: Extract<ReadCommand, { kind: "journalctl" | "docker-logs" | "tail" }> }
  | { kind: "cloudwatch"; region: string; group: string; pattern: string; auth: { kind: "default" } | { kind: "profile"; name: string } | { kind: "keys" } };
export type Cursor = { since: string; token?: string; end?: number; seen: string[]; seenTimes?: Record<string, number> };
export type Source = {
  id: string; projectId: string; name: string; agentId: string; autoDiagnose: boolean; connection: Connection; errorPattern: string;
  cursor: Cursor; hostKey: { key: string; fingerprint: string } | null; pendingHost: { key: string; fingerprint: string } | null;
  lastReadAt: string | null; lastAttemptAt: string | null; status: "new" | "ok" | "unreadable"; problem: string | null;
};
export type Incident = { projectId: string; fingerprint: string; workItemId: string; sourceIds: string[]; firstAt: string; lastAt: string; count: number; snippet: string; routeReason: string };
export type Action = { id: string; sourceId: string; name: string; kind: "systemctl-restart" | "docker-restart"; target: string; version: number };
