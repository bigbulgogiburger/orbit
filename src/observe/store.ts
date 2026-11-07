import { type App, newId } from "../core/app.ts";
import { audit } from "../core/audit.ts";
import { all, migrate, one, run, tx } from "../core/db.ts";
import { OrbitError, text } from "../core/errors.ts";
import { getAgent } from "../org/agents.ts";
import { getPerson, getProject } from "../org/projects.ts";
import { notify } from "../notify/notify.ts";
import { outputMasker } from "../runner/secrets.ts";
import { actionWords, bad, only, parseConnection, word } from "./commands.ts";
import { fieldsFor, SECRET_FIELDS, secretRef, validateSecret, vaultReady,
  withSourceSecrets, type SecretField } from "./secrets.ts";
import type { Action, Incident, Source, Template } from "./types.ts";
export function ensureObserve(app: App): void {
  migrate(app.db, "observe", [
    `CREATE TABLE observe_sources (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, data TEXT NOT NULL, busy_run TEXT);
     CREATE TABLE observe_incidents (project_id TEXT NOT NULL, fingerprint TEXT NOT NULL, work_item_id TEXT NOT NULL UNIQUE, data TEXT NOT NULL, PRIMARY KEY(project_id, fingerprint));
     CREATE TABLE observe_actions (id TEXT PRIMARY KEY, source_id TEXT NOT NULL, data TEXT NOT NULL, UNIQUE(source_id, id));
     CREATE TABLE observe_executions (approval_id TEXT PRIMARY KEY, run_id TEXT NOT NULL, status TEXT NOT NULL, result TEXT);
     CREATE TABLE observe_diagnostics (id TEXT PRIMARY KEY, work_item_id TEXT NOT NULL, source_id TEXT NOT NULL, run_id TEXT, status TEXT NOT NULL, data TEXT NOT NULL);
     CREATE UNIQUE INDEX observe_one_diagnosis ON observe_diagnostics(work_item_id) WHERE status = 'running';`,
  ]);
  migrate(app.db, "observe-templates", [
    `CREATE TABLE observe_templates (id TEXT PRIMARY KEY, source_id TEXT NOT NULL, version INTEGER NOT NULL, spec TEXT NOT NULL, hash TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('proposed','applied','enabled','retired')), approval_id TEXT, test TEXT, created_by TEXT NOT NULL, at TEXT NOT NULL, updated_at TEXT NOT NULL,
      UNIQUE(source_id, version));
     CREATE UNIQUE INDEX observe_one_enabled_template ON observe_templates(source_id) WHERE status = 'enabled';`,
  ]);
}
export function getTemplate(app: App, id: string): Template {
  ensureObserve(app);
  const r = one<Record<string, unknown>>(app.db, "SELECT * FROM observe_templates WHERE id = ?", id);
  if (!r) throw new OrbitError("NOT_FOUND", "명령 틀이 없다");
  return { id: String(r.id), sourceId: String(r.source_id), version: Number(r.version), spec: JSON.parse(String(r.spec)), hash: String(r.hash), status: r.status as Template["status"], approvalId: r.approval_id as string | null, test: r.test === null ? null : JSON.parse(String(r.test)), createdBy: String(r.created_by), at: String(r.at), updatedAt: String(r.updated_at) };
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
  only(input, ["projectId", "name", "agentId", "autoDiagnose", "connection", "errorPattern"]);
  const projectId = getProject(app, word(input.projectId)).id;
  const agent = getAgent(app, word(input.agentId));
  if (agent.projectId !== projectId || agent.status !== "active") return bad();
  const connection = parseConnection(input.connection);
  const errorPattern = input.errorPattern ?? "";
  if (typeof errorPattern !== "string" || errorPattern.length > 256) return bad();
  try { new RegExp(errorPattern); } catch { return bad(); }
  if (input.autoDiagnose !== undefined && typeof input.autoDiagnose !== "boolean") return bad();
  if (fieldsFor(connection).length) await vaultReady(app);
  const id = newId("obs", app.now());
  const s: Source = { id, projectId, name: text(input.name, "원천 이름", { max: 80 }), agentId: agent.id, autoDiagnose: input.autoDiagnose === true, connection, errorPattern, cursor: { since: new Date(app.now().getTime() - 300_000).toISOString(), seen: [] }, hostKey: null, pendingHost: null, lastReadAt: null, lastAttemptAt: null, status: "new", problem: null };
  tx(app.db, () => {
    run(app.db, "INSERT INTO observe_sources (id, project_id, data) VALUES (?, ?, ?)", id, projectId, JSON.stringify(s));
    audit(app, `person:${personId}`, "observe.add", id, { projectId });
    app.bus.emit("observe", { id, projectId });
  });
  return s;
}
export async function sourcePresence(app: App, s: Source): Promise<Source & {
  secretPresent: Partial<Record<SecretField, boolean | null>>;
  secretProblems: Partial<Record<SecretField, "vault_read_failed">>;
}> {
  return withSourceSecrets(app, s.id, async () => {
    const secretPresent: Partial<Record<SecretField, boolean | null>> = {};
    const secretProblems: Partial<Record<SecretField, "vault_read_failed">> = {};
    for (const field of sourceFields(app, s)) {
      try { secretPresent[field] = await app.vault.get(secretRef(s.id, field)) !== null; }
      catch { secretPresent[field] = null; secretProblems[field] = "vault_read_failed"; }
    }
    return { ...s, secretPresent, secretProblems };
  });
}
function sourceFields(app: App, s: Source): SecretField[] {
  if (s.connection.kind !== "cli-template" || s.connection.auth.kind !== "keys") return fieldsFor(s.connection);
  const fields = all<{ spec: string }>(app.db, "SELECT spec FROM observe_templates WHERE source_id = ? AND status != 'retired'", s.id)
    .flatMap(r => (JSON.parse(r.spec) as Template["spec"]).env.map(e => e.field));
  return [...new Set([...fieldsFor(s.connection), ...fields.filter(f => SECRET_FIELDS.includes(f))])];
}
function fieldOf(app: App, s: Source, field: unknown): SecretField {
  if (!sourceFields(app, s).includes(field as SecretField)) return bad();
  return field as SecretField;
}
export async function setSourceSecret(app: App, id: string, field: unknown, value: unknown, personId: string): Promise<{ field: SecretField; present: true }> {
  owner(app, personId);
  return withSourceSecrets(app, id, async () => {
    const s = getSource(app, id); const f = fieldOf(app, s, field);
    validateSecret(f, value);
    const publicConfig = JSON.stringify([s, ...all(app.db, "SELECT spec FROM observe_templates WHERE source_id = ?", id)]);
    if (outputMasker([value])(publicConfig) !== publicConfig) return bad();
    await vaultReady(app);
    try { await app.vault.set(secretRef(id, f), value); }
    catch { throw new OrbitError("HOLD", "금고에 인증을 저장하지 못했어요"); }
    audit(app, `person:${personId}`, "observe.secret.set", id, { field: f });
    app.bus.emit("observe", { id, projectId: s.projectId });
    return { field: f, present: true };
  });
}
export async function clearSourceSecret(app: App, id: string, field: unknown, personId: string): Promise<{ field: SecretField; present: false }> {
  owner(app, personId);
  return withSourceSecrets(app, id, async () => {
    const s = getSource(app, id); const f = fieldOf(app, s, field);
    try { await app.vault.delete(secretRef(id, f)); }
    catch { throw new OrbitError("HOLD", "금고에서 인증을 지우지 못했어요"); }
    audit(app, `person:${personId}`, "observe.secret.clear", id, { field: f });
    app.bus.emit("observe", { id, projectId: s.projectId });
    return { field: f, present: false };
  });
}
export async function removeSource(app: App, id: string, personId: string): Promise<void> {
  owner(app, personId);
  await withSourceSecrets(app, id, async () => {
    const s = getSource(app, id);
    if (one<{ busy_run: string | null }>(app.db, "SELECT busy_run FROM observe_sources WHERE id = ?", id)?.busy_run) {
      throw new OrbitError("CONFLICT", "읽는 중인 원천은 지울 수 없어요");
    }
    if (fieldsFor(s.connection).length) for (const field of SECRET_FIELDS) {
      try { await app.vault.delete(secretRef(id, field)); }
      catch {
        audit(app, `person:${personId}`, "observe.secret.remaining", id, { field });
        notify(app, { projectId: s.projectId, kind: "observe.secret.remaining", severity: "warn",
          title: "금고 정리 미완료", body: "관측 인증이 OS 금고에 남아 있을 수 있어요.", dedupeKey: `observe-secret:${id}` });
      }
    }
    run(app.db, "DELETE FROM observe_sources WHERE id = ?", id);
    run(app.db, "DELETE FROM observe_actions WHERE source_id = ?", id);
    audit(app, `person:${personId}`, "observe.remove", id, {});
    app.bus.emit("observe", { id, projectId: s.projectId });
  });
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
