import { isDeepStrictEqual } from "node:util";
import { type App, newId } from "../core/app.ts";
import { audit } from "../core/audit.ts";
import { maskOrbitAuth } from "../core/auth-secrets.ts";
import { all, migrate, one, run, tx } from "../core/db.ts";
import { OrbitError, text } from "../core/errors.ts";
import { getAgent } from "../org/agents.ts";
import { getPerson, getProject } from "../org/projects.ts";
import { pidAlive } from "../org/runs.ts";
import { notify } from "../notify/notify.ts";
import { childEnv, outputMasker } from "../runner/secrets.ts";
import { resolveExecutable } from "../runner/proc.ts";
import { authOutcome, AWS_PROFILE_MISSING, canSaveAwsProfile, CLI_TEXT, type CliProblemCode, type CliRun, type CliStatus, cliStatus, publicAwsProfile } from "./cli-guide.ts";
import { CLOUD_CLI } from "./template.ts";
import { actionWords, bad, obj, only, parseConnection, word } from "./commands.ts";
import { fieldsFor, SECRET_FIELDS, secretRef, validateSecret, VAULT_TOOL_MISSING_TEXT, vaultReady,
  withSourceSecrets, type SecretField } from "./secrets.ts";
import type { Action, Incident, SecretWriter, Source, Template } from "./types.ts";
import { metricConfig } from "./metrics.ts";
import { checkKeyFile } from "./key-file.ts";
export function ensureObserve(app: App): void {
  migrate(app.db, "observe", [
    `CREATE TABLE observe_sources (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, data TEXT NOT NULL, busy_run TEXT);
     CREATE TABLE observe_incidents (project_id TEXT NOT NULL, fingerprint TEXT NOT NULL, work_item_id TEXT NOT NULL UNIQUE, data TEXT NOT NULL, PRIMARY KEY(project_id, fingerprint));
     CREATE TABLE observe_actions (id TEXT PRIMARY KEY, source_id TEXT NOT NULL, data TEXT NOT NULL, UNIQUE(source_id, id));
     CREATE TABLE observe_executions (approval_id TEXT PRIMARY KEY, run_id TEXT NOT NULL, status TEXT NOT NULL, result TEXT);
     CREATE TABLE observe_diagnostics (id TEXT PRIMARY KEY, work_item_id TEXT NOT NULL, source_id TEXT NOT NULL, run_id TEXT, status TEXT NOT NULL, data TEXT NOT NULL);
     CREATE UNIQUE INDEX observe_one_diagnosis ON observe_diagnostics(work_item_id) WHERE status = 'running';`,
    "ALTER TABLE observe_sources ADD COLUMN tick_error TEXT",
    "ALTER TABLE observe_sources ADD COLUMN password_ref INTEGER",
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
  if (!r) throw new OrbitError("NOT_FOUND", "명령 템플릿이 없어요");
  return { id: String(r.id), sourceId: String(r.source_id), version: Number(r.version), spec: JSON.parse(String(r.spec)), hash: String(r.hash), status: r.status as Template["status"], approvalId: r.approval_id as string | null, test: r.test === null ? null : JSON.parse(String(r.test)), createdBy: String(r.created_by), at: String(r.at), updatedAt: String(r.updated_at) };
}
export const owner = (app: App, personId: string): void => {
  if (getPerson(app, personId).role !== "owner") throw new OrbitError("FORBIDDEN", "전체 owner 만 정할 수 있어요");
};
export function getSource(app: App, id: string): Source {
  ensureObserve(app);
  const r = one<{ data: string }>(app.db, "SELECT data FROM observe_sources WHERE id = ?", id);
  if (!r) throw new OrbitError("NOT_FOUND", "모니터링 소스가 없어요");
  const s = JSON.parse(r.data) as Source;
  s.connection = parseConnection(s.connection); // persisted commands are revalidated at every boundary
  if (s.connection.kind === "ssh") s.metrics = metricConfig(s.metrics);
  return s;
}
const SECRET_WRITE_TIMEOUT_MS = 5 * 60_000;
function activeSecretWriters(s: Source, now: number): SecretWriter[] {
  return (s.secretWriters ?? []).filter(w => now - w.startedAt <= SECRET_WRITE_TIMEOUT_MS && pidAlive(w.pid));
}
function setSecretWriters(s: Source, writers: SecretWriter[]): void {
  if (writers.length > 0) {
    s.secretWritePending = true;
    s.secretWriters = writers;
  } else {
    delete s.secretWritePending;
    delete s.secretWriters;
  }
}

/** 중단된 금고 쓰기 표지를 지운 뒤의 세대로 연결 확인을 시작한다. */
export function sourceForProbe(app: App, id: string): Source {
  const source = getSource(app, id);
  if (source.connection.kind !== "ssh" || !source.secretWritePending) return source;
  return tx(app.db, () => {
    const current = getSource(app, id);
    if (current.secretWritePending && activeSecretWriters(current, app.now().getTime()).length === 0) {
      setSecretWriters(current, []);
      current.connGen = (current.connGen ?? 0) + 1;
      saveSource(app, current, "secret-write");
    }
    return current;
  });
}
/** 두 연결 설정이 같은 뜻인지(키 순서 · 생략된 기본값 무시). 어느 쪽이든 읽을 수 없으면 바뀐 것으로 본다(세대를 올려 옛 근거를 무효로). */
function sameConnection(a: unknown, b: unknown): boolean {
  try { return isDeepStrictEqual(parseConnection(a as Source["connection"]), parseConnection(b as Source["connection"])); } catch { return false; }
}

export function saveSource(app: App, s: Source, mode?: "secret-write" | "ssh-config"): void {
  tx(app.db, () => {
    const row = one<{ data: string }>(app.db, "SELECT data FROM observe_sources WHERE id = ?", s.id);
    const previous = row ? JSON.parse(row.data) as Source : undefined;
    const savedGen = previous?.connGen ?? 0;
    const incomingGen = s.connGen ?? 0;
    const hostChanged = previous?.hostKey?.key !== s.hostKey?.key;
    if (previous && (hostChanged || !sameConnection(previous.connection, s.connection))) {
      s.connGen = Math.max(incomingGen, savedGen) + 1;
    } else if (incomingGen < savedGen) {
      s.connGen = savedGen + 1;
    }
    if (mode !== "secret-write") {
      if (previous?.secretWritePending && mode !== "ssh-config") {
        s.secretWritePending = true;
        s.secretWriters = previous.secretWriters;
      } else {
        setSecretWriters(s, previous?.secretWritePending ? activeSecretWriters(previous, app.now().getTime()) : []);
        if (previous?.secretWritePending && !s.secretWritePending) s.connGen = Math.max(s.connGen ?? 0, savedGen + 1);
      }
    }
    run(app.db, "UPDATE observe_sources SET data = ? WHERE id = ?", JSON.stringify(s), s.id);
    app.bus.emit("observe", { id: s.id, projectId: s.projectId });
    if (previous && ((s.connGen ?? 0) !== savedGen || hostChanged || previous.pendingHost?.fingerprint !== s.pendingHost?.fingerprint)) {
      app.bus.emit("observe.connection", { id: s.id, projectId: s.projectId });
    }
  });
}
export function listSources(app: App, projectId?: string): Source[] {
  return listSourceIds(app, projectId).map(id => getSource(app, id));
}
export function listSourceIds(app: App, projectId?: string): string[] {
  ensureObserve(app);
  return all<{ id: string }>(app.db, `SELECT id FROM observe_sources ${projectId !== undefined ? "WHERE project_id = ?" : ""} ORDER BY id LIMIT 500`, ...(projectId !== undefined ? [projectId] : [])).map(r => r.id);
}

const sshUser = (c: Source["connection"]): string | undefined => c.kind === "ssh" && "user" in c.target ? c.target.user : undefined;
const sshAuth = (c: Source["connection"]): string | undefined => c.kind === "ssh" && "auth" in c.target ? c.target.auth.kind : undefined;

const vaultToolMissing = Symbol("vault_tool_missing");
type SshPassword = string | null | undefined | typeof vaultToolMissing;
async function readSshPassword(app: App, id: string): Promise<SshPassword> {
  try { return await app.vault.get(secretRef(id, "password")); }
  catch (error) {
    return error instanceof OrbitError && error.detail.reason === "vault_tool_missing" ? vaultToolMissing : undefined;
  }
}
/** A lookup is a snapshot. Restoring the vault after the DB can bring a password back. */
async function sshPassword(app: App, id: string, options: { visibleUser?: string; needsPassword?: boolean } = {}): Promise<SshPassword> {
  const row = one<{ password_ref: number | null; user: string | null; auth: string | null }>(app.db,
    `SELECT password_ref, json_extract(data, '$.connection.target.user') AS user,
      json_extract(data, '$.connection.target.auth.kind') AS auth FROM observe_sources WHERE id = ?`, id);
  // An earlier response may have captured the old user before it was corrected and its password rotated.
  if (!row || (options.visibleUser !== undefined && row.user !== options.visibleUser)) return undefined;
  const needsPassword = row.auth === "password" || options.needsPassword === true;
  if (row.password_ref === 0 && !needsPassword) return null;
  const password = await readSshPassword(app, id);
  if (password === vaultToolMissing && row.password_ref === null && !needsPassword &&
      (row.auth === "agent" || row.auth === "key-file")) return null;
  return password;
}
function assertSshPasswordReadable(password: SshPassword): asserts password is string | null {
  if (password === undefined || password === vaultToolMissing) {
    const message = password === vaultToolMissing ? VAULT_TOOL_MISSING_TEXT
      : "OS 자격 증명 저장소를 읽지 못해 확인할 수 없어요 - 잠시 뒤 다시 저장해 주세요";
    throw new OrbitError("HOLD", message, { next: "secrets" });
  }
}
function assertSshUser(user: string | undefined, password: string | null): void {
  if (user !== undefined && user === password) {
    throw new OrbitError("BAD_INPUT", "사용자 이름에는 SSH 비밀번호를 넣을 수 없어요 - 비밀번호는 시크릿 저장소에 넣어 주세요");
  }
}
async function assertSshPasswordCanChange(app: App, s: Source): Promise<void> {
  const password = await sshPassword(app, s.id);
  assertSshPasswordReadable(password);
  if (password !== null && sshUser(s.connection) === password) {
    throw new OrbitError("CONFLICT", "사용자 칸에 비밀번호가 들어 있어요. 먼저 사용자 이름을 고쳐 주세요", { field: "user" });
  }
}
function maskSshUser<T extends Source>(s: T, password: SshPassword): T {
  const c = s.connection;
  if (c.kind !== "ssh" || !("user" in c.target)) return s;
  if (password === null || typeof password === "string" && c.target.user !== password) return s;
  return { ...s, connection: { ...c, target: { ...c.target, user: "" } } };
}
function missingCloudProfile(c: Source["connection"], problem: string | null): boolean {
  return c.kind === "cloudwatch" && c.auth.kind === "profile" && problem?.startsWith(AWS_PROFILE_MISSING) === true;
}
function publicCloudProfile<T extends Source>(s: T, profile: string | null): T {
  const c = s.connection;
  if (c.kind !== "cloudwatch" || c.auth.kind !== "profile") return s;
  if (profile !== null) return missingCloudProfile(c, s.problem)
    ? { ...s, problem: `${AWS_PROFILE_MISSING}. 이 PC의 AWS 설정에서 ${profile} 프로필을 확인해 주세요` } : s;
  const problem = missingCloudProfile(c, s.problem) ? `${AWS_PROFILE_MISSING}. ${CLI_TEXT.profileHidden}`
    : s.problem && !s.problem.includes(c.auth.name) ? `${s.problem} ${CLI_TEXT.profileHidden}` : CLI_TEXT.profileHidden;
  return { ...s, problem, connection: { ...c, auth: { kind: "profile", name: "" } } };
}
const profileOf = (app: App, c: Source["connection"]): string | null =>
  c.kind === "cloudwatch" && c.auth.kind === "profile" ? publicAwsProfile(app, c.auth.name) : null;

export async function publicSource<T extends Source>(app: App, s: T): Promise<T> {
  // 원인 대조에 쓰는 키 경로와 금고 쓰기 표지는 서버 안에서만 쓴다.
  if (s.problemKeyPath !== undefined || s.secretWritePending !== undefined || s.secretWriters !== undefined) {
    s = { ...s };
    delete s.problemKeyPath;
    delete s.secretWritePending;
    delete s.secretWriters;
  }
  const user = sshUser(s.connection);
  if (user === undefined) return publicCloudProfile(s, profileOf(app, s.connection));
  return withSourceSecrets(app, s.id, async () => maskSshUser(s, await sshPassword(app, s.id, { visibleUser: user })));
}

export async function addSource(app: App, input: Record<string, unknown>, personId: string): Promise<Source> {
  owner(app, personId); // credentials and arbitrary egress are host-wide configuration
  ensureObserve(app);
  only(input, ["projectId", "name", "agentId", "autoDiagnose", "connection", "errorPattern", "metrics", "setupPending", "repoRoot"]);
  const projectId = getProject(app, word(input.projectId)).id;
  const repoRoot = serviceRootOf(app, projectId, input.repoRoot);
  const agent = getAgent(app, word(input.agentId));
  if (agent.projectId !== projectId || agent.status !== "active") return bad();
  const connection = parseConnection(input.connection);
  if (input.setupPending !== undefined && (input.setupPending !== true || connection.kind !== "ssh")) return bad();
  if (connection.kind === "cloudwatch" && connection.auth.kind === "profile" && !canSaveAwsProfile(app, connection.auth.name)) {
    throw new OrbitError("BAD_INPUT", "프로필 이름이 비밀처럼 보여요. AWS 설정에 있는 프로필 이름을 넣어 주세요");
  }
  validateSshProgram(app, connection);
  if (input.metrics !== undefined && connection.kind !== "ssh") return bad("수치 감시 - SSH 소스만 지원");
  const metrics = connection.kind === "ssh" ? metricConfig(input.metrics) : undefined;
  const errorPattern = input.errorPattern ?? "";
  if (typeof errorPattern !== "string" || errorPattern.length > 256) return bad("에러 정규식");
  try { new RegExp(errorPattern); } catch { return bad("에러 정규식"); }
  if (input.autoDiagnose !== undefined && typeof input.autoDiagnose !== "boolean") return bad();
  await checkKeyFile(connection);
  if (fieldsFor(connection).length) await vaultReady(app);
  const id = newId("obs", app.now());
  const password = sshAuth(connection) === "password" ? await readSshPassword(app, id) : null;
  assertSshPasswordReadable(password);
  assertSshUser(sshUser(connection), password);
  const s: Source = { id, projectId, name: text(input.name, "소스 이름", { max: 80 }), agentId: agent.id, autoDiagnose: input.autoDiagnose === true, connection, connGen: 0, ...(metrics ? { metrics } : {}), errorPattern, cursor: { since: new Date(app.now().getTime() - 300_000).toISOString(), seen: [] }, hostKey: null, pendingHost: null, lastReadAt: null, lastAttemptAt: null, status: "new", problem: null };
  if (input.setupPending === true) s.setupPending = true;
  if (repoRoot !== null) s.repoRoot = repoRoot;
  owner(app, personId);
  tx(app.db, () => {
    run(app.db, "INSERT INTO observe_sources (id, project_id, data, password_ref) VALUES (?, ?, ?, ?)", id, projectId, JSON.stringify(s), password === null ? 0 : null);
    audit(app, `person:${personId}`, "observe.add", id, { projectId });
    app.bus.emit("observe", { id, projectId });
    app.bus.emit("observe.connection", { id, projectId });
  });
  return publicCloudProfile(s, profileOf(app, connection));
}
/**
 * 실행 한 건을 원천에 남긴다(ORB-144) - 인증 결과가 드러난 실행은 lastAuth, 틀 버전을 돌린 실행은 그 버전의 programRuns.
 * 읽기와 시험 읽기가 같이 쓴다. programRuns 는 최근 10개 버전만 둔다(기록은 근거이지 역사가 아니다).
 */
export function recordRun(s: Source, run: CliRun): void {
  if (authOutcome(run.outcome)) s.lastAuth = run;
  if (run.templateId === null) return;
  const runs = Object.entries({ ...(s.programRuns ?? {}), [run.templateId]: run });
  s.programRuns = Object.fromEntries(runs.sort((a, b) => Date.parse(b[1].at) - Date.parse(a[1].at)).slice(0, 10));
}
/**
 * CLI 안내의 근거 고르기(순수 함수, ORB-144) - 실행 결과(RunOutcome)만 본다. 읽기와 시험 읽기가 모두 원천에 남긴다(recordRun).
 * 자격 근거 = 원천의 lastAuth(인증 결과가 드러난 마지막 실행) - 응답 받음·권한 부족 = 통과, 로그인·키 거절 = 문제.
 * 실행 파일 근거 = 보이는 버전의 programRuns 만 - 못 찾음이면 없음, 그 밖은 돌았음. 다른 버전의 실행은 보지 않는다.
 */
export function cliEvidence(s: Pick<Source, "lastAuth" | "programRuns">, tpl: Pick<Template, "id"> | null): { lastProblem: CliProblemCode | null; programMissing: boolean; programRan: boolean } {
  const auth = s.lastAuth?.outcome;
  const lastProblem = auth === "login" || auth === "sso" || auth === "keys" ? auth : null;
  const prog = tpl ? s.programRuns?.[tpl.id]?.outcome : undefined;
  return { lastProblem, programMissing: prog === "missing", programRan: prog !== undefined && prog !== "missing" };
}
/**
 * 원천의 CLI 안내(ORB-144) - DB 읽기와 fs 찾기만(자식·네트워크 없음). cli-template 은 켜진 틀, 없으면 가장 최근 적용된 틀의
 * 실행 파일로 찾고(승인 전 틀의 경로는 건드리지 않는다 - 그때는 CLI 이름으로만), 근거는 cliEvidence 가 고른다(자격 = 인증까지 간 실행, 실행 파일 = 같은 버전의 실행).
 */
export function cliStatusOf(app: App, s: Source, env: Record<string, string>, profile = profileOf(app, s.connection)): CliStatus | null {
  const c = s.connection;
  if (c.kind === "cloudwatch") {
    const missing = missingCloudProfile(c, s.problem);
    const status = cliStatus({ cli: "aws", program: null, profile, auth: c.auth.kind, lastProblem: missing ? null : cliEvidence(s, null).lastProblem }, env);
    if (!status || c.auth.kind !== "profile") return status;
    if (profile === null) return { ...status, loginCommand: null };
    return missing ? { ...status, profileMissing: true } : status;
  }
  if (c.kind !== "cli-template") return null;
  const cli = CLOUD_CLI[c.cloud];
  // The program comes from the enabled version (else the newest applied one). A proposed template's path is model-written and
  // not yet seen by a person, so it is never stat-ed (Codex delta9) - without an applied template only the bare CLI name is looked up.
  const row = one<{ id: string }>(app.db, "SELECT id FROM observe_templates WHERE source_id = ? AND status IN ('applied', 'enabled') ORDER BY status = 'enabled' DESC, version DESC LIMIT 1", s.id);
  const tpl = row ? getTemplate(app, row.id) : null;
  const { lastProblem, programMissing, programRan } = cliEvidence(s, tpl);
  return cliStatus({ cli, program: tpl ? tpl.spec.program : null, profile: null, auth: c.auth.kind === "keys" ? "keys" : "default", lastProblem, programMissing, programRan }, env);
}
export async function sourcePresence(app: App, s: Source): Promise<Source & {
  secretPresent: Partial<Record<SecretField, boolean | null>>;
  secretProblems: Partial<Record<SecretField, "vault_read_failed">>;
  cli: CliStatus | null;
}> {
  return withSourceSecrets(app, s.id, async () => {
    const secretPresent: Partial<Record<SecretField, boolean | null>> = {};
    const secretProblems: Partial<Record<SecretField, "vault_read_failed">> = {};
    const user = sshUser(s.connection);
    const password = user === undefined ? null : await sshPassword(app, s.id, { visibleUser: user });
    for (const field of sourceFields(app, s)) {
      try {
        if (field === "password") {
          secretPresent[field] = password === null ? false : typeof password === "string" ? true : null;
          if (secretPresent[field] === null) secretProblems[field] = "vault_read_failed";
        } else secretPresent[field] = await app.vault.get(secretRef(s.id, field)) !== null;
      }
      catch { secretPresent[field] = null; secretProblems[field] = "vault_read_failed"; }
    }
    const profile = profileOf(app, s.connection);
    return { ...publicCloudProfile(maskSshUser(s, password), profile), secretPresent, secretProblems, cli: cliStatusOf(app, s, childEnv(app.env), profile) };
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
function advanceSecretGeneration(app: App, id: string, finishedGen?: number): number {
  return tx(app.db, () => {
    const current = getSource(app, id);
    const connGen = (current.connGen ?? 0) + 1;
    const now = app.now().getTime();
    const writers = finishedGen === undefined
      ? [...activeSecretWriters(current, now), { pid: process.pid, startedAt: now, connGen }]
      : (current.secretWriters ?? []).filter(w => w.connGen !== finishedGen);
    setSecretWriters(current, writers);
    current.connGen = connGen;
    saveSource(app, current, "secret-write");
    return connGen;
  });
}
export async function setSourceSecret(app: App, id: string, field: unknown, value: unknown, personId: string): Promise<{ field: SecretField; present: true }> {
  owner(app, personId);
  return withSourceSecrets(app, id, async () => {
    const s = getSource(app, id); const f = fieldOf(app, s, field);
    validateSecret(f, value);
    if (f === "password") await assertSshPasswordCanChange(app, s);
    if (f === "password" && value === sshUser(s.connection)) {
      throw new OrbitError("BAD_INPUT", "사용자 이름과 SSH 비밀번호가 같아요 - 연결 설정에 사용자 이름을 먼저 고쳐 쓰고, 비밀번호는 시크릿 저장소에 넣어 주세요");
    }
    const { connGen: _generation, secretWritePending: _pending, secretWriters: _writers, ...config } = s;
    const publicConfig = JSON.stringify([config, ...all(app.db, "SELECT spec FROM observe_templates WHERE source_id = ?", id)]);
    if (outputMasker([value])(publicConfig) !== publicConfig) return bad();
    await vaultReady(app);
    owner(app, personId);
    const writeGen = advanceSecretGeneration(app, id);
    try { await app.vault.set(secretRef(id, f), value); }
    catch { throw new OrbitError("HOLD", "시크릿 저장소에 인증을 저장하지 못했어요"); }
    finally { advanceSecretGeneration(app, id, writeGen); }
    if (f === "password") run(app.db, "UPDATE observe_sources SET password_ref = 1 WHERE id = ?", id);
    audit(app, `person:${personId}`, "observe.secret.set", id, { field: f });
    app.bus.emit("observe", { id, projectId: s.projectId });
    return { field: f, present: true };
  });
}
export async function clearSourceSecret(app: App, id: string, field: unknown, personId: string): Promise<{ field: SecretField; present: false }> {
  owner(app, personId);
  return withSourceSecrets(app, id, async () => {
    const s = getSource(app, id); const f = fieldOf(app, s, field);
    if (f === "password") await assertSshPasswordCanChange(app, s);
    owner(app, personId);
    const writeGen = advanceSecretGeneration(app, id);
    try { await app.vault.delete(secretRef(id, f)); }
    catch { throw new OrbitError("HOLD", "시크릿 저장소에서 인증을 지우지 못했어요"); }
    finally { advanceSecretGeneration(app, id, writeGen); }
    if (f === "password") run(app.db, "UPDATE observe_sources SET password_ref = 0 WHERE id = ?", id);
    audit(app, `person:${personId}`, "observe.secret.clear", id, { field: f });
    app.bus.emit("observe", { id, projectId: s.projectId });
    return { field: f, present: false };
  });
}
export async function removeSource(app: App, id: string, personId: string): Promise<void> {
  owner(app, personId);
  ensureObserve(app);
  await withSourceSecrets(app, id, async () => {
    const row = one<{ project_id: string }>(app.db, "SELECT project_id FROM observe_sources WHERE id = ?", id);
    if (!row) throw new OrbitError("NOT_FOUND", "모니터링 소스가 없어요");
    if (one<{ busy_run: string | null }>(app.db, "SELECT busy_run FROM observe_sources WHERE id = ?", id)?.busy_run) {
      throw new OrbitError("CONFLICT", "읽는 중인 소스는 지울 수 없어요");
    }
    let hasSecrets = true; // Unreadable settings still require cleanup of every known secret ref.
    try { hasSecrets = fieldsFor(getSource(app, id).connection).length > 0; } catch { /* no raw settings/error retained */ }
    if (hasSecrets) for (const field of SECRET_FIELDS) {
      try { await app.vault.delete(secretRef(id, field)); }
      catch {
        audit(app, `person:${personId}`, "observe.secret.remaining", id, { field });
        notify(app, { projectId: row.project_id, kind: "observe.secret.remaining", severity: "warn",
          title: "시크릿 저장소 정리 미완료", body: "모니터링 인증이 OS 자격 증명 저장소에 남아 있을 수 있어요.", dedupeKey: `observe-secret:${id}` });
      }
    }
    run(app.db, "DELETE FROM observe_sources WHERE id = ?", id);
    run(app.db, "DELETE FROM observe_actions WHERE source_id = ?", id);
    audit(app, `person:${personId}`, "observe.remove", id, {});
    app.bus.emit("observe", { id, projectId: row.project_id });
    app.bus.emit("observe.connection", { id, projectId: row.project_id });
  });
}

/**
 * 서비스(저장소) 칸(#476) - 비우기(없음 · null · 빈 글)는 null, 그 밖은 그 프로젝트에 붙은 저장소 루트 commit 만.
 * 거절 글에는 넣은 값을 싣지 않는다(칸 이름만).
 */
function serviceRootOf(app: App, projectId: string, v: unknown): string | null {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "string" || one(app.db, "SELECT 1 FROM project_repos WHERE project_id = ? AND root_commit = ?", projectId, v) === undefined) {
    throw new OrbitError("BAD_INPUT", "서비스(저장소): 이 프로젝트에 붙은 저장소가 아니에요. 목록에서 골라 주세요");
  }
  return v;
}
/**
 * 이미 있는 소스의 서비스(저장소)를 바꾸거나 비운다(#476 R21). 소스 종류와 설정 상태(setupPending 포함)에 상관없이 받는다.
 * 읽는 중에는 거절한다 - 읽기 길이 앞서 잡은 소스 사본을 저장하면 바꾼 값이 조용히 되돌아가기 때문이다(연결 설정 바꾸기와 같은 규칙).
 */
export function setSourceService(app: App, id: string, input: Record<string, unknown>, personId: string): Source {
  owner(app, personId);
  only(input, ["repoRoot"]);
  if (!Object.hasOwn(input, "repoRoot")) throw new OrbitError("BAD_INPUT", "서비스(저장소)를 고르거나 비워 주세요");
  return tx(app.db, () => {
    const s = getSource(app, id);
    const repoRoot = serviceRootOf(app, s.projectId, input.repoRoot);
    if (sourceReading(app, id)) throw new OrbitError("CONFLICT", "읽는 중에는 서비스를 바꿀 수 없어요. 읽기가 끝난 뒤 다시 저장해 주세요");
    if (repoRoot === null) delete s.repoRoot;
    else s.repoRoot = repoRoot;
    saveSource(app, s);
    audit(app, `person:${personId}`, "observe.service", id, { fields: ["repoRoot"] });
    return s;
  });
}

function validateSshProgram(app: App, c: Source["connection"]): void {
  if (c.kind !== "ssh" || !c.sshPath) return;
  if (!/(?:^|[\\/])ssh(?:\.exe)?$/i.test(c.sshPath)) {
    throw new OrbitError("BAD_INPUT", "「SSH 실행 파일」 칸에는 ssh 또는 ssh.exe를 넣으세요. 개인 키 경로는 「키 파일 절대 경로」 칸에 넣으세요");
  }
  if (!resolveExecutable(c.sshPath, childEnv(app.env))) {
    throw new OrbitError("BAD_INPUT", "「SSH 실행 파일」 칸의 파일을 찾지 못했거나 실행할 수 없어요. 설치된 ssh 실행 파일을 고르세요");
  }
}
/** 서버의 호스트 키는 주소·포트(또는 SSH 별칭)에 묶는다. 인증·로그만 바꾸면 신뢰는 유지한다. */
export function sshHostIdentity(c: Source["connection"]): string | null {
  if (c.kind !== "ssh") return null;
  return "alias" in c.target ? `alias:${c.target.alias}` : `${c.target.host.toLowerCase()}:${c.target.port}`;
}
export function sourceReading(app: App, id: string): boolean {
  const row = one<{ busy_run: string | null }>(app.db, "SELECT busy_run FROM observe_sources WHERE id = ?", id);
  return !!row?.busy_run && !!one(app.db, "SELECT 1 FROM runs WHERE id = ? AND status = 'running'", row.busy_run);
}
export function checkSetupName(app: App, source: Pick<Source, "id" | "projectId" | "name">): void {
  const taken = one(app.db, `SELECT 1 FROM observe_sources WHERE project_id = ? AND id != ? AND
    CASE WHEN json_valid(data) THEN json_extract(data, '$.name') = ? AND json_extract(data, '$.setupPending') IS NOT TRUE ELSE 0 END LIMIT 1`,
    source.projectId, source.id, source.name);
  if (taken) throw new OrbitError("CONFLICT", "같은 이름의 서버가 있어요. 다른 이름을 써 주세요.", { field: "name" });
}
export async function configureSsh(app: App, id: string, patch: Record<string, unknown>, personId: string): Promise<Source> {
  owner(app, personId);
  only(patch, ["sshPath", "sudo", "target", "log", "metrics", "setup"]);
  return withSourceSecrets(app, id, async () => {
    const current = editableSshSource(app, id);
    const { metrics, setup, ...connectionPatch } = patch;
    const target = current.connection.target;
    if ("user" in target && connectionPatch.target !== undefined) {
      const next = obj(connectionPatch.target);
      // The settings form omits a hidden user while editing other fields for the same host.
      if (!Object.hasOwn(next, "user") && next.host === target.host && next.port === target.port) {
        connectionPatch.target = { ...next, user: target.user };
      }
    }
    const connection = parseConnection({ ...current.connection, ...connectionPatch });
    validateSshProgram(app, connection);
    await checkKeyFile(connection);
    if (current.setupPending) {
      const proposed = JSON.stringify({ connection, setup });
      for (const field of fieldsFor(current.connection)) {
        let value: string | null;
        try { value = await app.vault.get(secretRef(id, field)); }
        catch { throw new OrbitError("HOLD", "시크릿 저장소를 읽지 못했어요. 잠시 뒤 다시 시도해 주세요"); }
        if (value && outputMasker([value])(proposed) !== proposed) return bad();
      }
    }
    const user = sshUser(connection);
    const userChanged = user !== sshUser(current.connection);
    if (userChanged || sshAuth(connection) !== sshAuth(current.connection)) {
      const password = await sshPassword(app, id, { needsPassword: sshAuth(connection) === "password" });
      assertSshPasswordReadable(password);
      if (userChanged) assertSshUser(user, password);
    }
    // 금고를 기다리는 동안 읽기가 끝나거나 시작할 수 있다. 최신 소스만 고친다.
    owner(app, personId);
    const s = editableSshSource(app, id);
    if (!isDeepStrictEqual(s.connection, current.connection)) {
      throw new OrbitError("CONFLICT", "다른 곳에서 연결 설정을 먼저 고쳤어요 - 다시 읽고 저장해 주세요");
    }
    const changedHost = sshHostIdentity(s.connection) !== sshHostIdentity(connection);
    const changedTarget = !isDeepStrictEqual(s.connection.target, connection.kind === "ssh" ? connection.target : null);
    const changedLog = !isDeepStrictEqual(s.connection.log, connection.kind === "ssh" ? connection.log : null);
    if (changedHost) { s.hostKey = null; s.pendingHost = null; }
    if (changedTarget || changedLog) s.cursor = { since: new Date(app.now().getTime() - 300_000).toISOString(), seen: [] };
    const updated: Source = { ...s, connection };
    if (!isDeepStrictEqual(s.connection, connection)) { updated.problemReason = null; updated.problemKeyPath = null; delete updated.lastProbeAt; } // 다른 연결의 확인 시각은 지금 연결의 근거가 아니다(ORB-509 리뷰)
    if (setup !== undefined) {
      if (!s.setupPending) return bad();
      const options = obj(setup);
      only(options, ["name", "agentId", "autoDiagnose", "errorPattern"]);
      const name = text(options.name, "소스 이름", { max: 80 });
      const agent = getAgent(app, word(options.agentId));
      if (agent.projectId !== s.projectId || agent.status !== "active" || typeof options.autoDiagnose !== "boolean") return bad();
      const errorPattern = options.errorPattern ?? s.errorPattern;
      if (typeof errorPattern !== "string" || errorPattern.length > 256) return bad("에러 정규식");
      try { new RegExp(errorPattern); } catch { return bad("에러 정규식"); }
      checkSetupName(app, { id, projectId: s.projectId, name });
      Object.assign(updated, { name, agentId: agent.id, errorPattern, autoDiagnose: options.autoDiagnose });
    }
    if (s.setupPending) delete updated.lastProbeAt;
    if (metrics !== undefined) updated.metrics = metricConfig(metrics);
    delete updated.metricState; // a new threshold/connection starts a new observation window
    saveSource(app, updated, "ssh-config");
    audit(app, `person:${personId}`, "observe.ssh-config", id, { fields: Object.keys(patch) });
    return updated;
  });
}

function editableSshSource(app: App, id: string): Source & { connection: Extract<Source["connection"], { kind: "ssh" }> } {
  const s = getSource(app, id);
  if (s.connection.kind !== "ssh") return bad();
  if (sourceReading(app, id)) throw new OrbitError("CONFLICT", "읽는 중에는 연결 설정을 바꿀 수 없어요. 끝난 뒤 다시 저장하세요");
  return { ...s, connection: s.connection };
}
export function setAction(app: App, sourceId: string, input: Record<string, unknown>, personId: string): Action {
  owner(app, personId);
  const s = getSource(app, sourceId);
  if (s.connection.kind !== "ssh") throw new OrbitError("FORBIDDEN", "AWS 는 읽기만 해요 - 바꾸기·배포 권한 없음");
  only(input, ["name", "kind", "target"]);
  const name = word(input.name, undefined, "액션 템플릿 이름");
  actionWords(input.kind, input.target);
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
/** 소스가 만든 열린 이슈(ORB-367) - 열린 수와 가장 최근(마지막 발생) 한 건. */
export type SourceIssues = { open: number; latest: { id: string; title: string } | null };
type SourceIssueScope = SourceIssues & { ids: string[] };
/**
 * 프로젝트 하나의 열린 모니터링 이슈를 한 번 훑어 소스별로 센다(읽기 전용). 이슈도 같은 프로젝트여야 센다 - 다른 프로젝트 것은 세지 않는다.
 * 손상 행(읽지 못한 자료·제목)이 하나라도 있으면 그 프로젝트의 수는 모름(null) - 빠진 행을 0 으로 말하지 않는다. 목록 자체는 막지 않는다(#352 와 같은 방식).
 */
export function openIssuesBySource(app: App, projectId: string): Map<string, SourceIssueScope> | null {
  ensureObserve(app);
  try {
    const rows = all<{ work_item_id: string; data: string; title: string }>(app.db,
      "SELECT i.work_item_id, i.data, w.title FROM observe_incidents i JOIN work_items w ON w.id = i.work_item_id WHERE i.project_id = ? AND w.project_id = ? AND w.status NOT IN ('done', 'cancelled')", projectId, projectId);
    const out = new Map<string, SourceIssueScope & { lastAt: string }>();
    for (const r of rows) {
      const inc = JSON.parse(r.data) as Partial<Incident>;
      if (!Array.isArray(inc.sourceIds) || typeof inc.lastAt !== "string" || inc.workItemId !== r.work_item_id) return null;
      // 소스 목록은 100개에서 잘린다(group.ts) - 닿은 이슈가 있으면 어느 소스가 빠졌는지 모르니 이 프로젝트의 수는 모름(RV1-4)
      if (inc.sourceIds.length >= 100) return null;
      const title = text(r.title, "이슈 제목", { max: 500 });
      for (const sourceId of new Set(inc.sourceIds)) {
        if (typeof sourceId !== "string") return null;
        const cur = out.get(sourceId) ?? { open: 0, latest: null, lastAt: "", ids: [] };
        cur.open++;
        cur.ids.push(r.work_item_id);
        if (inc.lastAt > cur.lastAt || (inc.lastAt === cur.lastAt && r.work_item_id > (cur.latest?.id ?? ""))) { cur.latest = { id: r.work_item_id, title }; cur.lastAt = inc.lastAt; }
        out.set(sourceId, cur);
      }
    }
    return new Map([...out].map(([id, v]) => [id, {
      open: v.open,
      latest: v.latest && { id: v.latest.id, title: maskOrbitAuth(app, v.latest.title) },
      ids: v.ids,
    }]));
  } catch { return null; } // No damaged row or raw exception text crosses the list boundary.
}
export function incidentFor(app: App, workId: string): Incident | null {
  ensureObserve(app);
  const r = one<{ data: string }>(app.db, "SELECT data FROM observe_incidents WHERE work_item_id = ?", workId);
  return r ? JSON.parse(r.data) as Incident : null;
}
