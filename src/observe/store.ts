import { type App, newId } from "../core/app.ts";
import { audit } from "../core/audit.ts";
import { all, migrate, one, run, tx } from "../core/db.ts";
import { OrbitError, text } from "../core/errors.ts";
import { getAgent } from "../org/agents.ts";
import { getPerson, getProject } from "../org/projects.ts";
import { actionWords, bad, obj, only, parseConnection, word } from "./commands.ts";
import type { Action, Incident, Source, VaultLike } from "./types.ts";

// #109 owns the vault. This module has no fallback secret store, including on disk.
const vaults = new WeakMap<App, VaultLike>();
export const injectVault = (app: App, vault: VaultLike): void => { vaults.set(app, vault); };
export async function vaultFor(app: App): Promise<VaultLike> {
  const v = vaults.get(app) ?? (app as App & { vault?: VaultLike }).vault;
  if (v === undefined || !(await v.status()).ok) throw new OrbitError("HOLD", "금고 준비 안 됨 → 막힘");
  return v;
}
export function ensureObserve(app: App): void {
  migrate(app.db, "observe", [
    `CREATE TABLE observe_sources (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, data TEXT NOT NULL, busy_run TEXT);
     CREATE TABLE observe_incidents (project_id TEXT NOT NULL, fingerprint TEXT NOT NULL, work_item_id TEXT NOT NULL UNIQUE, data TEXT NOT NULL, PRIMARY KEY(project_id, fingerprint));
     CREATE TABLE observe_actions (id TEXT PRIMARY KEY, source_id TEXT NOT NULL, data TEXT NOT NULL, UNIQUE(source_id, id));
     CREATE TABLE observe_executions (approval_id TEXT PRIMARY KEY, run_id TEXT NOT NULL, status TEXT NOT NULL, result TEXT);
     CREATE TABLE observe_diagnostics (id TEXT PRIMARY KEY, work_item_id TEXT NOT NULL, source_id TEXT NOT NULL, run_id TEXT, status TEXT NOT NULL, data TEXT NOT NULL);
     CREATE UNIQUE INDEX observe_one_diagnosis ON observe_diagnostics(work_item_id) WHERE status = 'running';`,
  ]);
}
export const owner = (app: App, personId: string): void => {
  if (getPerson(app, personId).role !== "owner") throw new OrbitError("FORBIDDEN", "전체 owner 만 정할 수 있다");
};
export function getSource(app: App, id: string): Source {
  ensureObserve(app);
  const r = one<{ data: string }>(app.db, "SELECT data FROM observe_sources WHERE id = ?", id);
  if (!r) throw new OrbitError("NOT_FOUND", "관측 원천이 없다");
  const s = JSON.parse(r.data) as Source;
  s.connection = parseConnection(s.connection); // persisted commands are revalidated at every boundary
  return s;
}
export function saveSource(app: App, s: Source): void {
  run(app.db, "UPDATE observe_sources SET data = ? WHERE id = ?", JSON.stringify(s), s.id);
  app.bus.emit("observe", { id: s.id, projectId: s.projectId });
}
export function listSources(app: App, projectId?: string): Source[] {
  ensureObserve(app);
  return all<{ id: string }>(app.db, `SELECT id FROM observe_sources ${projectId ? "WHERE project_id = ?" : ""} ORDER BY id LIMIT 500`, ...(projectId ? [projectId] : [])).map((r) => getSource(app, r.id));
}
export async function addSource(app: App, input: Record<string, unknown>, personId: string): Promise<Source> {
  owner(app, personId); // credentials and arbitrary egress are host-wide configuration
  ensureObserve(app);
  only(input, ["projectId", "name", "agentId", "autoDiagnose", "connection", "errorPattern", "secrets"]);
  const projectId = getProject(app, word(input.projectId)).id;
  const agent = getAgent(app, word(input.agentId));
  if (agent.projectId !== projectId || agent.status !== "active") return bad();
  const connection = parseConnection(input.connection);
  const errorPattern = input.errorPattern ?? "";
  if (typeof errorPattern !== "string" || errorPattern.length > 256) return bad();
  try { new RegExp(errorPattern); } catch { return bad(); }
  if (input.autoDiagnose !== undefined && typeof input.autoDiagnose !== "boolean") return bad();
  const secrets = obj(input.secrets ?? {});
  const expected: string[] = [];
  if (connection.kind === "ssh" && "auth" in connection.target) {
    const a = connection.target.auth;
    if (a.kind === "password") expected.push("password");
    if (a.kind === "key-content") expected.push("key");
    if ((a.kind === "key-file" || a.kind === "key-content") && a.passphrase) expected.push("passphrase");
  }
  if (connection.kind === "cloudwatch" && connection.auth.kind === "keys") expected.push("access-id", "secret-key");
  only(secrets, expected);
  for (const k of expected) {
    const v = secrets[k];
    if (typeof v !== "string" || v.length < 4 || v.length > (k === "key" ? 64_000 : 1023) || (k !== "key" && /[\r\n\0]/.test(v))) return bad();
    if (k === "key" && !/^-----BEGIN (?:OPENSSH |RSA |EC |ENCRYPTED )?PRIVATE KEY-----\r?\n/.test(v)) return bad();
  }
  const id = newId("obs", app.now());
  const s: Source = { id, projectId, name: text(input.name, "원천 이름", { max: 80 }), agentId: agent.id, autoDiagnose: input.autoDiagnose === true, connection, errorPattern, cursor: { since: new Date(app.now().getTime() - 300_000).toISOString(), seen: [] }, hostKey: null, pendingHost: null, lastReadAt: null, lastAttemptAt: null, status: "new", problem: null };
  if (expected.some((key) => JSON.stringify(s).includes(String(secrets[key])))) throw new OrbitError("BAD_INPUT", "비밀 값을 공개 설정 칸에 넣을 수 없다");
  const saved: string[] = [];
  try {
    if (expected.length) {
      const vault = await vaultFor(app);
      for (const k of expected) { const ref = `observe/${id}/${k}`; await vault.set(ref, secrets[k] as string); saved.push(ref); }
    }
    tx(app.db, () => {
      run(app.db, "INSERT INTO observe_sources (id, project_id, data) VALUES (?, ?, ?)", id, projectId, JSON.stringify(s));
      audit(app, `person:${personId}`, "observe.add", id, { projectId });
      app.bus.emit("observe", { id, projectId });
    });
    return s;
  } catch {
    for (const ref of saved) { try { await (await vaultFor(app)).delete(ref); } catch { /* never expose a vault error */ } }
    throw new OrbitError("HOLD", "금고 또는 원천 저장 실패 → 막힘");
  }
}
export async function removeSource(app: App, id: string, personId: string): Promise<void> {
  owner(app, personId);
  const s = getSource(app, id);
  if (one<{ busy_run: string | null }>(app.db, "SELECT busy_run FROM observe_sources WHERE id = ?", id)?.busy_run) throw new OrbitError("CONFLICT", "원천을 읽는 중이다");
  // Non-secret modes do not require an unavailable vault to be removed.
  const c = s.connection;
  if ((c.kind === "cloudwatch" && c.auth.kind === "keys") || (c.kind === "ssh" && "auth" in c.target && c.target.auth.kind !== "agent" && (c.target.auth.kind !== "key-file" || c.target.auth.passphrase))) {
    const v = await vaultFor(app);
    for (const k of ["password", "key", "passphrase", "access-id", "secret-key"]) await v.delete(`observe/${id}/${k}`);
  }
  run(app.db, "DELETE FROM observe_sources WHERE id = ?", id);
  run(app.db, "DELETE FROM observe_actions WHERE source_id = ?", id);
  audit(app, `person:${personId}`, "observe.remove", id, {});
}
export function configureSsh(app: App, id: string, patch: Record<string, unknown>, personId: string): Source {
  owner(app, personId);
  only(patch, ["sshPath", "sudo"]);
  const s = getSource(app, id);
  if (s.connection.kind !== "ssh") return bad();
  s.connection = parseConnection({ ...s.connection, ...patch });
  saveSource(app, s);
  audit(app, `person:${personId}`, "observe.ssh-config", id, { fields: Object.keys(patch) });
  return s;
}
export function setAction(app: App, sourceId: string, input: Record<string, unknown>, personId: string): Action {
  owner(app, personId);
  const s = getSource(app, sourceId);
  if (s.connection.kind !== "ssh") throw new OrbitError("FORBIDDEN", "AWS 는 읽기만 한다 — 바꾸기·배포 권한 없음");
  only(input, ["name", "kind", "target"]);
  actionWords(input.kind, input.target);
  const name = word(input.name);
  const id = `${sourceId}:${name}`;
  return tx(app.db, () => {
    const previous = one<{ data: string }>(app.db, "SELECT data FROM observe_actions WHERE id = ?", id);
    const a: Action = { id, sourceId, name, kind: input.kind as Action["kind"], target: input.target as string, version: previous ? (JSON.parse(previous.data) as Action).version + 1 : 1 };
    run(app.db, "INSERT INTO observe_actions (id, source_id, data) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data", id, sourceId, JSON.stringify(a));
    audit(app, `person:${personId}`, "observe.action-template", id, { version: a.version });
    return a;
  });
}
export function actionsFor(app: App, sourceId: string): Action[] {
  ensureObserve(app);
  return all<{ data: string }>(app.db, "SELECT data FROM observe_actions WHERE source_id = ? ORDER BY id LIMIT 100", sourceId).map((r) => JSON.parse(r.data) as Action);
}
export function incidentFor(app: App, workId: string): Incident | null {
  ensureObserve(app);
  const r = one<{ data: string }>(app.db, "SELECT data FROM observe_incidents WHERE work_item_id = ?", workId);
  return r ? JSON.parse(r.data) as Incident : null;
}
