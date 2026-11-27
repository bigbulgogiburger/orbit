import { createHash } from "node:crypto";
import type { App } from "../core/app.ts";
import { all, migrate, one, run, tx } from "../core/db.ts";
import { audit } from "../core/audit.ts";
import { OrbitError, text } from "../core/errors.ts";
import { getPerson, getProject } from "../org/projects.ts";
import { ensureApprovals } from "../approvals/approvals.ts";
import { deployTunnelProvider } from "../core/hooks.ts";
import type { Target, TargetSpec, Deployment, ParameterRule } from "./types.ts";
export const hash = (v: unknown): string => "sha256:" + createHash("sha256").update(typeof v === "string" ? v : JSON.stringify(v)).digest("hex");
export function fail(reason: string): never { throw new OrbitError("HOLD", reason); }
export function only(v: Record<string, unknown>, keys: string[]): void {
  if (Object.keys(v).some(k => !keys.includes(k))) throw new OrbitError("BAD_INPUT", "알 수 없는 배포 입력 칸");
}
export function owner(app: App, personId: string): void {
  if (getPerson(app, personId).role !== "owner") throw new OrbitError("FORBIDDEN", "전체 owner만 배포 대상·시크릿 저장소를 설정해요"); // GUARD:deploy-owner
}
export function ensureDeploy(app: App): void {
  migrate(app.db, "deploy", [
    "CREATE TABLE deploy_targets (id TEXT PRIMARY KEY, data TEXT NOT NULL);" +
    "CREATE TABLE deploy_intents (id TEXT PRIMARY KEY, data TEXT NOT NULL);" +
    "CREATE TABLE deployments (id TEXT PRIMARY KEY, approval_id TEXT NOT NULL UNIQUE, card_id TEXT NOT NULL, version INTEGER NOT NULL, target_id TEXT NOT NULL, unresolved INTEGER NOT NULL, data TEXT NOT NULL, UNIQUE(card_id,version));" +
    "CREATE UNIQUE INDEX deploy_one_target ON deployments(target_id) WHERE unresolved=1;",
    // ORB-233 프로젝트마다 기본 배포 대상 하나 - 대상 칸에 두지 않는다(대상 해시가 바뀌어 낸 카드가 낡지 않게).
    "CREATE TABLE deploy_defaults (project_id TEXT PRIMARY KEY, target_id TEXT NOT NULL);",
    // ORB-273 마지막 대상 확인 결과 - 대상 칸(JSON)에 두지 않는다(대상 해시·설정 잠금과 무관하게). 이유는 코드만(비밀·원문 없음).
    "CREATE TABLE deploy_verifications (target_id TEXT PRIMARY KEY, at TEXT NOT NULL, ok INTEGER NOT NULL, reason TEXT NOT NULL);"
  ]);
}
/** 마지막 대상 확인(ORB-273) - 실패 이유는 다음 확인 전까지 대상 칸에 남는다. reason 은 오류 코드(대문자 낱말)만. */
export type LastVerify = { at: string; ok: boolean; reason: string };
export function recordVerify(app: App, targetId: string, ok: boolean, error?: unknown): void {
  const m = error instanceof Error ? /^([A-Z][A-Z0-9_]{2,59})\b/.exec(error.message) : null;
  const reason = ok ? "" : (m?.[1] ?? "VERIFY_FAILED");
  run(app.db, "INSERT INTO deploy_verifications VALUES (?,?,?,?) ON CONFLICT(target_id) DO UPDATE SET at=excluded.at, ok=excluded.ok, reason=excluded.reason", targetId, app.now().toISOString(), ok ? 1 : 0, reason);
}
export function lastVerify(app: App, targetId: string): LastVerify | null {
  const r = one<{ at: string; ok: number; reason: string }>(app.db, "SELECT at, ok, reason FROM deploy_verifications WHERE target_id=?", targetId);
  return r ? { at: r.at, ok: r.ok === 1, reason: r.reason } : null;
}
export function parseSpec(input: Record<string, unknown>): TargetSpec {
  only(input, ["name", "projectId", "endpoint", "job", "transport", "parameters", "artifact", "repoRoot", "after"]);
  const order = orderFields(input);
  const endpoint = text(input.endpoint, "Jenkins 주소", { max: 1500 });
  let u: URL; try { u = new URL(endpoint); } catch { throw new OrbitError("BAD_INPUT", "Jenkins 주소 형식 오류"); }
  const t = input.transport as Record<string, unknown>;
  if (!t || Array.isArray(t) || !["https", "ssh-tunnel"].includes(String(t.kind))) throw new OrbitError("BAD_INPUT", "https 또는 ssh-tunnel만 지원해요");
  only(t, t.kind === "https" ? ["kind"] : ["kind", "sourceId"]);
  if (u.username || u.password || u.search || u.hash || /%(?:2f|5c|2e)/i.test(u.pathname)) throw new OrbitError("BAD_INPUT", "URL 자격·쿼리·우회 경로 금지");
  if (t.kind === "https" ? u.protocol !== "https:" : u.protocol !== "http:" || u.hostname !== "127.0.0.1" || !u.port) throw new OrbitError("BAD_INPUT", "HTTPS 또는 소유한 loopback SSH 터널만 지원해요");
  const job = text(input.job, "job", { max: 200 });
  if (job.split("/").some(p => !/^[A-Za-z0-9_ .-]+$/.test(p) || p === "." || p === "..")) throw new OrbitError("BAD_INPUT", "job 경로는 '/' 로 나눈 이름(영문·숫자·_ . - 와 띄어쓰기)만 쓸 수 있고 '.'·'..'·빈 조각은 안 돼요 - 예: folder/job");
  const rules = input.parameters ?? {};
  if (typeof rules !== "object" || !rules || Array.isArray(rules) || Object.keys(rules).length > 20) throw new OrbitError("BAD_INPUT", "파라미터 규칙 오류");
  for (const [k, v] of Object.entries(rules)) {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(k) || k.startsWith("ORBIT_")) throw new OrbitError("BAD_INPUT", "예약/파라미터 이름 오류");
    const r = v as ParameterRule;
    if (!r || typeof r !== "object") throw new OrbitError("BAD_INPUT", "파라미터 규칙 오류");
    only(r as unknown as Record<string, unknown>, r.kind === "fixed" ? ["kind", "value"] : r.kind === "enum" ? ["kind", "values"] : r.kind === "integer" ? ["kind", "min", "max"] : ["kind", "max"]);
    if (!(r.kind === "fixed" && typeof r.value === "string" && r.value.length <= 200 ||
      r.kind === "enum" && Array.isArray(r.values) && r.values.length > 0 && r.values.length <= 30 && r.values.every(v => typeof v === "string" && v.length <= 200) ||
      r.kind === "string" && Number.isSafeInteger(r.max) && r.max > 0 && r.max <= 500 ||
      r.kind === "integer" && Number.isSafeInteger(r.min) && Number.isSafeInteger(r.max) && r.min <= r.max)) throw new OrbitError("BAD_INPUT", "파라미터 규칙 오류");
  }
  const artifact = input.artifact == null || input.artifact === "" ? null : text(input.artifact, "artifact", { max: 200 });
  if (artifact && artifact.split("/").some(p => !/^[A-Za-z0-9_.-]+$/.test(p) || p === ".." || p === ".")) throw new OrbitError("BAD_INPUT", "artifact 경로 오류");
  return { name: text(input.name, "대상 이름", { max: 80 }), projectId: text(input.projectId, "프로젝트"), endpoint: u.href.replace(/\/$/, ""), job,
    transport: t.kind === "https" ? { kind: "https" } : { kind: "ssh-tunnel", sourceId: text(t.sourceId, "SSH 소스") },
    parameters: JSON.parse(JSON.stringify(rules)) as TargetSpec["parameters"], artifact, ...order };
}
/** 순서 칸(#475) - null · "" 은 칸 없음(비우기). 값이 있을 때만 칸을 둔다(옛 대상의 정체 해시가 그대로이게). */
export function orderFields(input: Record<string, unknown>): Pick<TargetSpec, "repoRoot" | "after"> {
  const out: Pick<TargetSpec, "repoRoot" | "after"> = {};
  if (input.repoRoot != null && input.repoRoot !== "") {
    if (typeof input.repoRoot !== "string" || !/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(input.repoRoot)) throw new OrbitError("BAD_INPUT", "저장소를 목록에서 골라 주세요", { field: "repoRoot" });
    out.repoRoot = input.repoRoot;
  }
  if (input.after != null && input.after !== "") out.after = text(input.after, "먼저 배포할 대상", { max: 100 });
  return out;
}
/** 먼저 배포할 대상 줄의 최대 길이(#475 R17) - 넘거나 고리면 저장을 거절하고, 카드에서는 HOLD 다. */
export const ORDER_CHAIN_MAX = 20;
/**
 * 순서 칸 검사(#475) - 만들기 · 고치기에서 같은 검사. current 는 고치는 대상(바뀌지 않은 칸은 다시 막지 않는다 - 앞 대상이 그 사이 꺼져도 다른 칸을 고칠 수 있게).
 * 저장소는 그 프로젝트 저장소만, 먼저 배포할 대상은 같은 프로젝트의 켜진 다른 대상만, 줄이 고리거나 너무 길면 거절.
 */
export function assertOrder(app: App, spec: TargetSpec, current?: Target): void {
  const bad = (message: string, field: "repoRoot" | "after") => new OrbitError("BAD_INPUT", message, { field });
  if (spec.repoRoot !== undefined && spec.repoRoot !== current?.repoRoot && !getProject(app, spec.projectId).repos.some(r => r.rootCommit === spec.repoRoot)) throw bad("이 프로젝트에 붙은 저장소가 아니에요", "repoRoot");
  if (spec.after === undefined) return;
  const read = (id: string): Target | undefined => { const r = one<{ data: string }>(app.db, "SELECT data FROM deploy_targets WHERE id=?", id); return r ? JSON.parse(r.data) as Target : undefined; };
  if (spec.after !== current?.after) {
    if (spec.after === current?.id) throw bad("자기 자신은 먼저 배포할 대상이 될 수 없어요", "after");
    const a = read(spec.after);
    if (!a || a.projectId !== spec.projectId) throw bad("같은 프로젝트의 배포 대상만 먼저 배포할 대상으로 고를 수 있어요", "after");
    if (a.deleting) throw bad("지우는 중인 대상은 먼저 배포할 대상으로 고를 수 없어요", "after");
    if (a.archived) throw bad("꺼진 대상은 먼저 배포할 대상으로 고를 수 없어요. 다시 켠 뒤 골라 주세요", "after");
  }
  const seen = new Set(current ? [current.id] : []);
  const tooLong = () => bad(`먼저 배포할 대상 줄은 ${ORDER_CHAIN_MAX}단계까지만 둘 수 있어요`, "after");
  let next: string | undefined = spec.after;
  for (let n = 1; next !== undefined; n++) {
    if (seen.has(next)) throw bad("먼저 배포할 대상이 서로 기다려요. 줄이 고리가 되지 않게 골라 주세요", "after");
    if (n > ORDER_CHAIN_MAX) throw tooLong();
    seen.add(next);
    next = read(next)?.after;
  }
  if (current && spec.after !== current.after) {
    // 이 대상 앞에 단계를 더하면 뒤에 매달린 대상들의 줄도 길어진다.
    const projectTargets = targets(app, spec.projectId);
    let level = new Set([current.id]);
    for (let depth = seen.size - 1; level.size > 0; depth++) {
      if (depth > ORDER_CHAIN_MAX) throw tooLong();
      level = new Set(projectTargets.filter(t => t.after !== undefined && level.has(t.after)).map(t => t.id));
    }
  }
}
export function getTarget(app: App, id: string): Target {
  ensureDeploy(app); const r = one<{ data: string }>(app.db, "SELECT data FROM deploy_targets WHERE id=?", id);
  if (!r) throw new OrbitError("NOT_FOUND", "배포 대상 없음");
  return JSON.parse(r.data) as Target;
}
export function targets(app: App, projectId?: string): Target[] {
  ensureDeploy(app); return all<{ data: string }>(app.db, "SELECT data FROM deploy_targets").map(r => JSON.parse(r.data) as Target).filter(t => !projectId || t.projectId === projectId);
}
export function saveTarget(app: App, target: Target): void {
  tx(app.db,()=>{
    const old = one<{data:string}>(app.db,"SELECT data FROM deploy_targets WHERE id=?",target.id);
    if(old && settingsLocked(app,target.id)) {
      const previous=JSON.parse(old.data) as Target;
      const spec = ({id:_id,version:_v,credentialRevision:_c,configHash:_h,configParts:_cp,configUnread:_cu,enabled:_e,transportIdentity:_p,retiredTokenSlots:_slots,...value}:Target) => value;
      if(hash(spec(previous))!==hash(spec(target))) fail("TARGET_SETTINGS_LOCKED: 진행 중이거나 결과를 모르는 배포가 있어요. 사용자 이름·토큰만 바꿀 수 있어요."); // GUARD:deploy-r2-settings-lock
      // 이전 원장도 아직 승인 당시 설정과 같다면, 자격 판을 바꾸기 전에 job 정체를 고정한다.
      for(const row of all<{data:string}>(app.db,"SELECT data FROM deployments WHERE target_id=? AND unresolved=1",target.id)){
        const d=JSON.parse(row.data) as Deployment;
        if(!d.jobIdentity||!d.transportIdentity){
          let same=false;try{same=targetHash(app,previous)===d.targetHash;}catch{/* 확인되지 않은 과거 job으로 GET하지 않는다. */}
          if(same){d.jobIdentity??=jobIdentity(previous);d.transportIdentity??=transportIdentity(app,previous);record(app,d);}
        }
      }
    }
    run(app.db, "INSERT INTO deploy_targets VALUES (?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data", target.id, JSON.stringify(target));
    app.bus.emit("deploy", { id: target.id, projectId: target.projectId });
  });
}
/** 저장하기 전에 SSH 원천을 확인한다 - 없거나 호스트 키를 확인하지 않은 원천, 제공자가 없는 경우 모두 거절(fail-closed). */
export function assertTunnelSource(app: App, spec: TargetSpec): void {
  if (spec.transport.kind !== "ssh-tunnel") return;
  let snap: string | undefined;
  try { snap = deployTunnelProvider()?.snapshot(app, spec.transport.sourceId, spec.projectId); }
  catch (e) { if (!(e instanceof OrbitError)) throw e; }
  if (!snap) throw new OrbitError("BAD_INPUT", "SSH 소스를 찾지 못했거나 아직 호스트 키를 확인하지 않았어요 - 서버 모니터링에서 소스를 먼저 확인해 주세요");
}
const nameKey = (name: string): string => name.trim().normalize("NFC").toLowerCase();
/** 같은 프로젝트 안 같은 이름(앞뒤 공백·대소문자 무시, 꺼진 대상 포함)이 있으면 거절한다(ORB-222). exceptId 는 이름을 바꾸는 대상 자신. */
export function assertNameFree(app: App, projectId: string, name: string, exceptId?: string): void {
  const taken = targets(app, projectId).find(t => t.id !== exceptId && nameKey(t.name) === nameKey(name));
  if (taken) throw new OrbitError("CONFLICT", `이 프로젝트에 같은 이름의 배포 대상이 이미 있어요${taken.archived ? "(꺼진 대상)" : ""} - 그 대상을 쓰거나 다른 이름을 정해 주세요`);
}
export function targetHash(app: App, t: Target): string {
  const tunnel = t.transport.kind === "ssh-tunnel" ? deployTunnelProvider()?.snapshot(app, t.transport.sourceId, t.projectId) : null;
  if (t.transport.kind === "ssh-tunnel" && !tunnel) fail("SSH_SOURCE_UNVERIFIED");
  return hash({ ...t, tunnel });
}
export const jobPath = (t: Target): string => new URL(t.endpoint).pathname.replace(/\/$/, "") + "/job/" + t.job.split("/").map(encodeURIComponent).join("/job/");
export const jobIdentity = (t:Target):string => hash([t.id,t.projectId,new URL(t.endpoint).origin,jobPath(t),t.transport.kind,t.transport.kind==="ssh-tunnel"?t.transport.sourceId:null]);
const TRANSPORT_CHANGED="TRANSPORT_IDENTITY_CHANGED: 연결 방식 정체가 바뀌었거나 확인되지 않아 조정할 수 없어요. 전체 owner가 결과 모름을 확인하고 잠금을 풀어 주세요.";
export function transportIdentity(app:App,t:Target):string {
  const u=new URL(t.endpoint);
  if(t.transport.kind==="https")return hash(["https",u.origin]);
  const provider=deployTunnelProvider();if(!provider)fail(TRANSPORT_CHANGED);
  return hash(["ssh-tunnel",t.transport.sourceId,provider.identity(app,t.transport.sourceId,t.projectId),Number(u.port)]);
}
export function assertTransportIdentity(app:App,t:Target,expected:string):void {
  let actual:string;try{actual=transportIdentity(app,getTarget(app,t.id));}catch{return fail(TRANSPORT_CHANGED);}
  if(actual!==expected)fail(TRANSPORT_CHANGED); // GUARD:deploy-r3-transport-bind
}
export function pinnedTransportIdentity(app:App,t:Target,expected?:string):string {
  try{
    const row=one<{data:string}>(app.db,"SELECT data FROM deployments WHERE target_id=? AND unresolved=1",t.id);
    if(row){
      const d=JSON.parse(row.data) as Deployment;
      const pin=d.transportIdentity??(targetHash(app,t)===d.targetHash?transportIdentity(app,t):fail(TRANSPORT_CHANGED));
      if(expected&&expected!==pin)fail(TRANSPORT_CHANGED);
      expected??=pin;
    }
    if(expected&&t.transportIdentity&&expected!==t.transportIdentity)fail(TRANSPORT_CHANGED);
    expected??=t.transportIdentity??transportIdentity(app,t);
    assertTransportIdentity(app,t,expected);return expected;
  }catch{return fail(TRANSPORT_CHANGED);}
}
export function transportIdentityChanged(app:App,t:Target):boolean {
  try{pinnedTransportIdentity(app,t);return false;}catch{return true;}
}
/** 기본 대상으로 쓸 수 있는가 - 켜지고 확인됐고 끄거나 지우는 중이 아님(ORB-233). */
export const defaultable = (t: Target): boolean => t.enabled && !!t.configHash && !t.archived && !t.deleting;
/** 프로젝트의 기본 대상 id - 저장돼 있어도 지금 쓸 수 없으면(확인 필요 등) null. 다시 확인하면 돌아온다. */
export function defaultTarget(app: App, projectId: string): string | null {
  ensureDeploy(app);
  const r = one<{ target_id: string }>(app.db, "SELECT target_id FROM deploy_defaults WHERE project_id=?", projectId);
  if (!r) return null;
  const t = one<{ data: string }>(app.db, "SELECT data FROM deploy_targets WHERE id=?", r.target_id);
  return t && defaultable(JSON.parse(t.data) as Target) ? r.target_id : null;
}
/** 기본 대상 정하기·풀기(전체 owner). 같은 프로젝트의 쓸 수 있는 대상만. 감사에 이전 값과 함께. */
export function setDefaultTarget(app: App, projectId: string, targetId: string | null, personId: string): { projectId: string; defaultTargetId: string | null } {
  owner(app, personId); getProject(app, projectId); ensureDeploy(app);
  return tx(app.db, () => {
    owner(app, personId);
    if (targetId !== null) {
      const t = getTarget(app, targetId);
      if (t.projectId !== projectId) throw new OrbitError("BAD_INPUT", "다른 프로젝트의 배포 대상이에요");
      if (!defaultable(t)) fail("TARGET_NOT_READY: 켜져 있고 대상 확인을 마친 대상만 기본으로 정할 수 있어요.");
    }
    const previous = one<{ target_id: string }>(app.db, "SELECT target_id FROM deploy_defaults WHERE project_id=?", projectId)?.target_id ?? null;
    if (targetId === null) run(app.db, "DELETE FROM deploy_defaults WHERE project_id=?", projectId);
    else run(app.db, "INSERT INTO deploy_defaults VALUES (?,?) ON CONFLICT(project_id) DO UPDATE SET target_id=excluded.target_id", projectId, targetId);
    if (previous !== targetId) audit(app, "person:" + personId, "deploy.target.default", projectId, { targetId, previous });
    app.bus.emit("deploy", { id: targetId ?? previous ?? projectId, projectId });
    return { projectId, defaultTargetId: targetId };
  });
}
/** 대상을 끄거나 지울 때 그 대상이 기본이면 기본에서 뺀다(감사에 이유). 트랜잭션 안에서 부른다. */
export function dropDefault(app: App, t: Target, actor: string, reason: "archived" | "deleted"): void {
  ensureDeploy(app);
  if (!one(app.db, "SELECT 1 FROM deploy_defaults WHERE project_id=? AND target_id=?", t.projectId, t.id)) return;
  run(app.db, "DELETE FROM deploy_defaults WHERE project_id=? AND target_id=?", t.projectId, t.id);
  audit(app, actor, "deploy.target.default", t.projectId, { targetId: null, previous: t.id, reason });
}
/** 이 대상으로 배포 카드를 발급했거나(deploy_intents) 배포 기록이 있으면 쓰인 대상이다(ORB-222 - 지우지 않고 끄기만). */
export function targetUsed(app: App, id: string): boolean {
  ensureDeploy(app);
  return !!one(app.db, "SELECT 1 FROM deployments WHERE target_id=?", id) || !!one(app.db, "SELECT 1 FROM deploy_intents WHERE json_extract(data,'$.targetId')=?", id);
}
/** 이 대상으로 받아 둔 열린·접수된 배포 카드 수 - 끄면 이 카드들이 만료된다는 것을 끄기 확인창이 미리 말한다(ORB-318). */
export function openCards(app: App, id: string): number {
  ensureApprovals(app);
  return one<{ n: number }>(app.db, "SELECT COUNT(*) AS n FROM approvals WHERE kind='deploy' AND status IN ('open','answered') AND json_extract(payload,'$.targetId')=?", id)?.n ?? 0;
}
export function settingsLocked(app:App,id:string):boolean {
  ensureDeploy(app);return !!one(app.db,"SELECT 1 FROM deployments WHERE target_id=? AND unresolved=1",id);
}
/** Older records may contain console text. Only the fixed classification may cross this boundary. */
function classificationOnly(d: Deployment): Deployment {
  if (d.failure) d.failure = { kind: ["repository-access", "build-script", "unknown"].includes(d.failure.kind) ? d.failure.kind : "unknown" };
  return d;
}
export function deployment(app: App, id: string): Deployment {
  ensureDeploy(app); const r = one<{ data: string }>(app.db, "SELECT data FROM deployments WHERE id=? OR approval_id=?", id, id);
  if (!r) throw new OrbitError("NOT_FOUND", "배포 기록 없음"); return classificationOnly(JSON.parse(r.data) as Deployment);
}
export function deployments(app: App, projectId?: string): Deployment[] {
  ensureDeploy(app); return all<{ data: string }>(app.db, "SELECT data FROM deployments ORDER BY rowid DESC LIMIT 200").map(r => classificationOnly(JSON.parse(r.data) as Deployment)).filter(d => !projectId || d.projectId === projectId);
}
export function record(app: App, d: Deployment): void {
  classificationOnly(d);
  tx(app.db,()=>{
    const current=one<{data:string}>(app.db,"SELECT data FROM deployments WHERE id=?",d.id);
    const stored=current?JSON.parse(current.data) as Deployment:undefined;
    const released=stored?.lockReleased;
    d.jobIdentity=stored?.jobIdentity??d.jobIdentity; // GUARD:deploy-r2-job-pin
    d.transportIdentity=stored?.transportIdentity??d.transportIdentity; // GUARD:deploy-r3-pin-retain
    d.lockReleased=released??d.lockReleased;
    if(d.lockReleased){d.status="unknown";d.reason="OWNER_ACKNOWLEDGED_UNKNOWN";d.appVerification="원격 배포 결과 미확인";} // GUARD:deploy-r2-release-terminal
    d.updatedAt = app.now().toISOString();
    run(app.db, "UPDATE deployments SET data=?,unresolved=? WHERE id=?", JSON.stringify(d), !d.lockReleased&&["reserved", "queued", "running", "unknown"].includes(d.status) ? 1 : 0, d.id);
    audit(app, d.actor, "deploy.state", d.id, { status: d.status, reason: d.reason, queueId: d.queueId, buildNumber: d.buildNumber, attempts: d.attempts });
    app.bus.emit("deploy", { id: d.id, projectId: d.projectId });
  });
}
