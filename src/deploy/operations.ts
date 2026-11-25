import type { App } from "../core/app.ts";
import { all, inTx, one, run, tx } from "../core/db.ts";
import { audit } from "../core/audit.ts";
import { assertActive, shutdownSignal } from "../core/drain.ts";
import { orbitAuthMasker } from "../core/auth-secrets.ts";
import { OrbitError } from "../core/errors.ts";
import { applyApproval, getApproval } from "../approvals/approvals.ts";
import { endRun, startRun } from "../org/runs.ts";
import { approve, admission, assertExpectedCommit, cardStale, finalGit, gitSnapshot, intentOf, issueCard } from "./card.ts";
import { credentials, publicTarget, retainedRuleTokenMatcher, secretRef, serialTarget } from "./credentials.ts";
import { assertTransportIdentity, deployment, dropDefault, ensureDeploy, targetUsed, fail, getTarget, jobIdentity, owner, pinnedTransportIdentity, record, recordVerify, saveTarget, targetHash } from "./store.ts";
import { Jenkins } from "./jenkins.ts";
import { looksLikeJenkinsToken } from "./parameter-secrets.ts";
import { changedParts, legacyPinned, staleJobConfig, type JobConfig } from "./job-config.ts";
import { outputMasker, secretValues, SECRET_ASSIGNMENT_KEY } from "../runner/secrets.ts";
import type { Target, DeploymentTransport, Deployment, DeploymentConnection, JenkinsVerification, JenkinsVerifyStep } from "./types.ts";
function safeReason(e: unknown): string {
  const s = e instanceof OrbitError ? e.message.split(":")[0]! : "TRANSPORT_OUTCOME_UNKNOWN";
  return /^[A-Z_]{3,60}$/.test(s) ? s : "DEPLOYMENT_UNKNOWN"; // GUARD:deploy-secret-output
}
async function client(app: App, t: Target, transport: DeploymentTransport, expected?:string) {
  const identity=pinnedTransportIdentity(app,t,expected);
  const c = await credentials(app, t.id);
  assertTransportIdentity(app,t,identity);
  const raw = await transport.open(app, {...t,transportIdentity:identity}, shutdownSignal(app));
  try{assertTransportIdentity(app,t,identity);}catch(e){await raw.close();throw e;}
  const connection:DeploymentConnection={close:()=>raw.close(),request:(method,path,auth,body,beforeSend)=>{
    assertTransportIdentity(app,t,identity);
    return raw.request(method,path,auth,body,()=>{beforeSend?.();assertTransportIdentity(app,t,identity);}); // GUARD:deploy-r3-send-bind
  }};
  return { connection, identity, api: new Jenkins(connection, t, c.authorization), matchesToken: c.matchesToken, values: c.values };
}
/** 대상 확인 때 고정한 job 정의와 지금이 같아야 한다 - 다르면 바뀐 칸 이름과 다음 길을 담아 막는다(ORB-232). */
function sameJobConfig(t: Target, now: JobConfig): void {
  const changed = changedParts(t, now);
  if (changed.length > 0) fail(staleJobConfig(changed)); // GUARD:orb232-stale
}
/**
 * ORB-297 S11: 이전 판 지문(ORB-232 전 - 칸 정보 없음)이 지금 job 과 같으면(몸 통째 해시가 같음) 새 판 지문으로 한 번 다시 고정한다.
 * 형식만 옮긴다 - 같은지는 sameJobConfig 가 먼저 확인했다. 대상 판은 올리지 않고 감사에 남긴다.
 * 다시 고정한 대상(아직 저장 전)과 저장 함수를 돌려준다. 저장은 카드를 쓰는 트랜잭션 안에서 한다 - 발급이 거절되면(#434 COMMIT_CHANGED 등) 아무것도 남지 않게.
 */
function legacyPinMigration(app: App, t: Target, now: JobConfig): { target: Target; persist?: () => void } {
  if (!legacyPinned(t) || now.unread || now.legacy !== t.configHash) return { target: t };
  return { target: { ...t, configHash: now.hash, configParts: now.parts, configUnread: false }, persist: () => {
    const cur = getTarget(app, t.id);
    if (cur.version !== t.version || !legacyPinned(cur) || cur.configHash !== now.legacy) return; // 다른 요청이 먼저 옮겼거나 바뀜 - 대상 해시 대조가 가른다
    cur.configHash = now.hash; cur.configParts = now.parts; cur.configUnread = false; saveTarget(app, cur);
    audit(app, "system", "deploy.target.config.migrated", cur.id, { projectId: cur.projectId, reason: "지문 형식이 바뀌어 다시 확인했어요(job 그대로)" });
  } };
}
type VerifyTrace = { responseMs: number | null; configRead: boolean };

function verifySteps(trace: VerifyTrace, reason?: string, parametersKnown = false): JenkinsVerifyStep[] {
  const steps = (["reach", "auth", "job", "parameters"] as const).map((step): JenkinsVerifyStep => ({ step, state: "unknown", ms: null, reason: "unverified" }));
  const [reach, auth, job, parameters] = steps as [JenkinsVerifyStep, JenkinsVerifyStep, JenkinsVerifyStep, JenkinsVerifyStep];
  const ok = (row: JenkinsVerifyStep) => { row.state = "ok"; row.reason = "ok"; };
  const stop = (at: number, reason: JenkinsVerifyStep["reason"]) => {
    Object.assign(steps[at]!, { state: "blocked", reason });
    for (const row of steps.slice(at + 1)) Object.assign(row, { state: "skipped", reason: "previous-blocked" });
  };
  if (trace.responseMs !== null) { ok(reach); reach.ms = trace.responseMs; }
  if (trace.configRead || reason === "RESERVED_PARAMETER_UNDECLARED") { ok(auth); ok(job); }
  switch (reason) {
    case "JENKINS_UNREACHABLE": if (trace.responseMs === null) stop(0, "unreachable"); break;
    case "CREDENTIALS_MISSING": case "CREDENTIALS_UNAVAILABLE": stop(1, "credentials-missing"); break;
    case "AUTH_REJECTED": case "PERMISSION_DENIED_OR_TOKEN_REVOKED": stop(1, "auth-rejected"); break;
    case "JOB_NOT_FOUND": stop(2, "job-not-found"); break;
    case "RESERVED_PARAMETER_UNDECLARED": stop(3, "required-parameters-missing"); break;
    case undefined: if (parametersKnown) ok(parameters); break;
  }
  return steps;
}

type VerifyOptions = { preview?: true; expectedConfigHash?: string };

export async function verifyTarget(app: App, id: string, version: number, personId: string, transport: DeploymentTransport, options: VerifyOptions = {}): Promise<JenkinsVerification> {
  owner(app, personId); const t = getTarget(app, id); if (t.version !== version) fail("SETTINGS_CHANGED");
  if (t.archived) fail("TARGET_ARCHIVED");
  if (t.deleting) fail("TARGET_DELETING");
  // 연결·인증·job 확인의 성패를 대상 칸에 남긴다(ORB-273 - 4초 알림만으로 사라지지 않게). 위의 버전·꺼짐 거절은 확인이 아니라 남기지 않는다.
  const trace: VerifyTrace = { responseMs: null, configRead: false };
  try {
    const r = await verifyOnce(app, id, t, personId, transport, trace, options);
    if (options.preview) return r;
    recordVerify(app, id, true);
    app.bus.emit("deploy", { id, projectId: t.projectId }); // 앞의 저장 알림보다 늦게 남은 성공 기록도 다시 읽게(Codex r2)
    return r;
  } catch (e) {
    if (!options.preview) {
      try { recordVerify(app, id, false, e); app.bus.emit("deploy", { id, projectId: t.projectId }); } catch { /* 기록 실패가 원래 오류를 가리지 않게 */ }
    }
    if (e instanceof OrbitError && e.code === "HOLD") throw new OrbitError(e.code, e.message, { ...e.detail, steps: verifySteps(trace, safeReason(e)) });
    throw e;
  }
}
const secretAssignment = new RegExp(`${SECRET_ASSIGNMENT_KEY}["']?\\s*(?:[=:]|=>)`, "i");
async function verifyOnce(app: App, id: string, t: Target, personId: string, transport: DeploymentTransport, trace: VerifyTrace, options: VerifyOptions): Promise<JenkinsVerification> {
  const { connection, api, identity, matchesToken, values } = await client(app, t, transport);
  try {
    if (options.preview || options.expectedConfigHash !== undefined) {
      owner(app, personId);
      if (getTarget(app, id).version !== t.version) fail("SETTINGS_CHANGED");
    }
    const started = performance.now();
    const maskAuth = orbitAuthMasker(app);
    const mask = outputMasker([...values, ...secretValues(app.env)]);
    const matchesRetired = retainedRuleTokenMatcher(t);
    const { config, checks, parameters } = await api.inspect({
      onResponse: () => { trace.responseMs = Math.round(performance.now() - started); },
      visible: value => !matchesToken(value) && !matchesRetired(value) && !looksLikeJenkinsToken(value) && !secretAssignment.test(value) &&
        !/-----BEGIN [A-Z ]*PRIVATE KEY-----|https?:\/\/[^/\s]*@/i.test(value) && mask(maskAuth(value)) === value,
    });
    trace.configRead = true; // A successful ORB-235 fallback proves job access, while the definitions remain unknown.
    if (options.expectedConfigHash !== undefined && options.expectedConfigHash !== config.hash) fail("STALE_JOB_CONFIG");
    const saved = tx(app.db, () => {
      owner(app, personId); const cur = getTarget(app, id);
      if (cur.version !== t.version) fail("SETTINGS_CHANGED");
      if (cur.archived) fail("TARGET_ARCHIVED");
      if (cur.deleting) fail("TARGET_DELETING");
      assertTransportIdentity(app,cur,identity);
      if (options.preview) return cur;
      cur.transportIdentity=identity;cur.configHash = config.hash; cur.configParts = config.parts; cur.configUnread = config.unread; cur.enabled = true; cur.version++; saveTarget(app, cur); return cur;
    });
    return { ...publicTarget(saved, matchesToken), checks, verification: { steps: verifySteps(trace, undefined, parameters != null), parameters: parameters ?? [], ...(options.preview ? { configHash: config.hash } : {}) } };
  } finally { await connection.close(); }
}
export async function requestCard(app: App, id: string, input: Record<string, unknown>, personId: string, transport: DeploymentTransport) {
  const t = getTarget(app, id); approve(app, personId, t.projectId);
  admission(app, t.projectId);
  if(!t.transportIdentity)fail("JOB_CONFIG_UNVERIFIED: 대상의 연결 방식 정체를 먼저 확인해 주세요");
  // #434: 사람이 보던 commit 이 아니면 Jenkins 에 묻기 전에 멈춘다(쓰기 0건). 발급 안에서 한 번 더, 쓰기 직전에 또 한 번 본다.
  await assertExpectedCommit(app, t.projectId, input);
  const { connection, api } = await client(app, t, transport);
  try { const now = await api.config(); sameJobConfig(t, now); const pin = legacyPinMigration(app, t, now); return await issueCard(app, pin.target, input, personId, pin.persist); }
  finally { await connection.close(); }
}
export async function execute(app: App, approvalId: string, personId: string, seen: { version: number; seenViewHash: string }, sessionLive: () => void, transport: DeploymentTransport, onStarted?: (d: Deployment) => void): Promise<Deployment> {
  ensureDeploy(app); assertActive(app); const a = getApproval(app, approvalId);
  if (!a.projectId) fail("PROJECT_REQUIRED"); approve(app, personId, a.projectId); sessionLive();
  const had = one<{ id: string }>(app.db, "SELECT id FROM deployments WHERE approval_id=?", a.id);
  if (had) return deployment(app, had.id);
  const i = intentOf(app, a), t = getTarget(app, i.targetId);
  const transportPin=pinnedTransportIdentity(app,t,i.transportIdentity);
  const validate = (runId?: string): void => {
    assertActive(app); sessionLive(); approve(app, personId, t.projectId);
    assertTransportIdentity(app,t,transportPin);
    const current = getApproval(app, a.id);
    if (current.kind !== "deploy" || current.identityVerified !== true || current.channel !== "web" || current.answer !== "approve" || !current.answeredBy || !["answered", "applied"].includes(current.status)) fail("APPLIED_WEB_CARD_REQUIRED");
    approve(app, current.answeredBy, t.projectId);
    if (current.version !== seen.version || current.viewHash !== seen.seenViewHash) fail("VIEW_CHANGED");
    const stale = cardStale(app, current); if (stale) fail(stale);
    admission(app, t.projectId, runId);
  };
  validate();
  const { connection, api, identity } = await client(app, t, transport,i.transportIdentity);
  let d: Deployment | undefined;
  let owned = false;
  try {
    sameJobConfig(t, await api.config());
    const git = await gitSnapshot(app, i); if (git.commit !== i.commit || git.tree !== i.tree) fail("STALE_COMMIT");
    if (inTx(app.db)) fail("DURABLE_TRANSACTION_REQUIRED");
    app.db.exec("PRAGMA synchronous=FULL");
    const durable = one<{ synchronous: number }>(app.db, "PRAGMA synchronous");
    if (durable?.synchronous !== 2) fail("DURABLE_TRANSACTION_REQUIRED");
    d = tx(app.db, () => { // GUARD:deploy-before-io
      const existing = one<{ id: string }>(app.db, "SELECT id FROM deployments WHERE approval_id=?", a.id);
      if (existing) return deployment(app, existing.id);
      validate();
      if (one(app.db, "SELECT 1 FROM deployments WHERE target_id=? AND unresolved=1", t.id)) fail("TARGET_UNRESOLVED");
      applyApproval(app, a.id, "person:" + personId);
      const r = startRun(app, { kind: "manual", projectId: t.projectId, refs: { deploy: true, approvalId, deploymentId: i.deploymentId, commit: i.commit, tree: i.tree }, leaseSec: 900 });
      const row: Deployment = { id: i.deploymentId, approvalId, projectId: t.projectId, targetId: t.id, runId: r.id, bootId: app.bootId, actor: "person:" + personId, cardId: a.cardId, version: a.version, viewHash: a.viewHash, targetHash: i.targetHash, jobIdentity: jobIdentity(t), transportIdentity:identity, attempts: 1, status: "reserved", reason: "ATTEMPT_RESERVED", queueId: null, buildNumber: null, createdAt: app.now().toISOString(), updatedAt: app.now().toISOString(), appVerification: "앱 검증 대기" };
      if (i.repositoryKeysUrl) row.repositoryKeysUrl = i.repositoryKeysUrl;
      run(app.db, "INSERT INTO deployments VALUES (?,?,?,?,?,1,?)", row.id, a.id, a.cardId, a.version, t.id, JSON.stringify(row));
      owned = true;
      audit(app, row.actor, "deploy.consume", row.id, { approvalId, cardId: a.cardId, version: a.version, viewHash: a.viewHash, targetHash: i.targetHash, attempts: 1 });
      return row;
    });
    // Only this invocation's newly claimed run may dispatch. A concurrent loser returns the existing row.
    if (!owned) return d; // GUARD:deploy-consume
    let sending = false, accepted = false;
    try {
      d.queueId = await api.post(i.parameters, () => { validate(d!.runId); finalGit(app, i); sending = true; }); // GUARD:deploy-send-admit
      accepted = true;
      d.status = "queued"; d.reason = "QUEUED"; record(app, d);
      onStarted?.(d);
      await api.poll(d, i.commit, shutdownSignal(app), () => record(app, d!), i.parameters);
    } catch (e) {
      d.reason = safeReason(e);
      d.status = !accepted && ["AUTH_REJECTED", "PERMISSION_DENIED_OR_TOKEN_REVOKED"].includes(d.reason) ? "failed" : sending ? "unknown" : "held"; // GUARD:deploy-r1-post-phase
    }
    return d;
  } finally {
    let cleanupFailed = false;
    try { await connection.close(); } catch { cleanupFailed = true; }
    if (owned && d) {
      if (cleanupFailed) { d.status = "unknown"; d.reason = "CLEANUP_UNCONFIRMED"; }
      record(app, d);
      const status = (d as Deployment).status;
      endRun(app, d.runId, { status: status === "succeeded" ? "succeeded" : status === "failed" || status === "aborted" ? "failed" : "held", outcome: "deploy-" + status, summary: d.reason, usage: { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 }, costUsd: 0, costStatus: "reported" });
    } else if (cleanupFailed) fail("CLEANUP_UNCONFIRMED");
  }
}
export function recoverDeployments(app: App): number {
  ensureDeploy(app); let n = 0;
  for (const r of all<{ data: string }>(app.db, "SELECT data FROM deployments WHERE unresolved!=0")) {
    const d = JSON.parse(r.data) as Deployment;
    if (d.bootId === app.bootId) continue;
    d.status = "unknown"; d.reason = "DAEMON_RESTARTED_NO_REPOST"; record(app, d); n++;
    endRun(app, d.runId, { status: "held", outcome: "deploy-unknown", summary: d.reason, usage: { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 }, costUsd: 0, costStatus: "reported" });
  } return n;
}
export async function reconcile(app: App, id: string, personId: string, transport: DeploymentTransport): Promise<Deployment> {
  const d = deployment(app, id); approve(app, personId, d.projectId);
  if(d.lockReleased)return d;
  if (d.status !== "unknown" && d.status !== "queued" && d.status !== "running") return d;
  const i = intentOf(app, getApproval(app, d.approvalId)), t = getTarget(app, d.targetId);
  try{pinnedTransportIdentity(app,t,d.transportIdentity);}catch(e){d.status="unknown";d.reason="TRANSPORT_IDENTITY_CHANGED";record(app,d);throw e;}
  if (d.jobIdentity ? jobIdentity(t) !== d.jobIdentity : targetHash(app,t) !== i.targetHash) fail("JOB_IDENTITY_CHANGED"); // GUARD:deploy-r2-job-identity
  let connection:DeploymentConnection|undefined;
  let transportError:unknown;
  try {
    const opened=await client(app,t,transport,d.transportIdentity);connection=opened.connection;const api=opened.api;
    if (d.queueId === null) await api.discover(d, i.commit);
    await api.poll(d, i.commit, shutdownSignal(app), () => record(app, d), i.parameters);
  }
  catch (e) { d.status = "unknown"; d.reason = safeReason(e);if(d.reason==="TRANSPORT_IDENTITY_CHANGED")transportError=e; }
  finally { await connection?.close(); }
  record(app, d);if(transportError)throw transportError;return d;
}
export function releaseUnknown(app:App,id:string,personId:string,seenUpdatedAt:string,sessionLive:()=>void):Deployment {
  assertActive(app);sessionLive();
  return tx(app.db,()=>{
    owner(app,personId);sessionLive(); // GUARD:deploy-r2-release-owner
    const d=deployment(app,id);
    if(d.lockReleased)return d;
    if(d.status!=="unknown")fail("UNKNOWN_RESULT_REQUIRED: 결과를 모르는 배포만 확인하고 잠금을 풀 수 있어요.");
    if(d.updatedAt!==seenUpdatedAt)fail("DEPLOYMENT_CHANGED: 배포 상태가 바뀌었어요. 다시 확인해 주세요.");
    d.lockReleased={by:personId,at:app.now().toISOString()};record(app,d);
    audit(app,"person:"+personId,"deploy.lock.release",d.id,{targetId:d.targetId,approvalId:d.approvalId,status:"unknown",at:d.lockReleased.at});
    return d;
  });
}
/** 한 번도 쓰이지 않은 대상(카드·배포 기록 0)만 완전히 지운다(ORB-222 덧붙임). 쓰인 대상은 이력 보존을 위해 끄기만.
 * ① 트랜잭션 안에서 판·쓰임을 확인하고 "지우는 중"으로 표시(판 올림·사용 끔) - 이때부터 진행 중이던 카드 발급(대상 해시가 바뀜)·확인·설정 변경이 막힌다.
 * ② 금고의 사용자 이름·토큰을 지운다(같은 대상의 금고 쓰기와 한 줄). 실패하면 "지우는 중"으로 남고 다시 지우기로 이어 간다.
 * ③ 줄을 지운다. 감사에는 id·이름·프로젝트만. */
export function deleteTarget(app: App, id: string, version: number, personId: string): Promise<{ ok: true }> {
  return serialTarget(id, async () => {
    const marked = tx(app.db, () => {
      owner(app, personId); const t = getTarget(app, id);
      if (t.version !== version) fail("SETTINGS_CHANGED");
      if (targetUsed(app, id)) fail(TARGET_USED); // GUARD:deploy-delete-unused
      if (!t.deleting) {
        t.deleting = true; t.enabled = false; t.version++; saveTarget(app, t);
        audit(app, "person:" + personId, "deploy.target.deleting", id, { projectId: t.projectId });
      }
      return t;
    });
    try { for (const f of ["username", "token"] as const) await app.vault.delete(secretRef(id, f)); } catch { fail("VAULT_UNAVAILABLE: 시크릿 저장소를 쓸 수 없어 대상을 '지우는 중'으로 두었어요. 시크릿 저장소 상태를 확인한 뒤 다시 지워 주세요."); }
    tx(app.db, () => {
      const cur = getTarget(app, id);
      if (!cur.deleting || cur.version !== marked.version || targetUsed(app, id)) fail("SETTINGS_CHANGED");
      dropDefault(app, cur, "person:" + personId, "deleted");
      run(app.db, "DELETE FROM deploy_targets WHERE id=?", id);
      run(app.db, "DELETE FROM deploy_verifications WHERE target_id=?", id);
      audit(app, "person:" + personId, "deploy.target.delete", id, { projectId: cur.projectId });
      app.bus.emit("deploy", { id, projectId: cur.projectId });
    });
    return { ok: true as const };
  });
}
const TARGET_USED = "TARGET_USED: 배포 카드나 배포 기록이 있는 대상은 지울 수 없어요 - 이력을 남기려고 끄기만 할 수 있어요.";
