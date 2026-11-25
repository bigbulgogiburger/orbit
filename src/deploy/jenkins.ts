import type { DeploymentConnection, Target, Deployment, HttpReply, JobCheck } from "./types.ts";
import { jobDefinition, jobParameters, type JobConfig } from "./job-config.ts";
import { fail, hash, jobPath } from "./store.ts";
import { OrbitError } from "../core/errors.ts";
import { failureKind } from "./failure.ts";
const json = (s: string): Record<string, unknown> => { try { const v: unknown = JSON.parse(s); if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>; } catch { /* fixed error */ } return fail("JENKINS_RESPONSE_INVALID"); };
const STRING_PARAM = /<hudson\.model\.StringParameterDefinition(?:\s[^>]*)?>([\s\S]*?)<\/hudson\.model\.StringParameterDefinition>/g;
/**
 * job 설정(config.xml)에서 Orbit 조건을 본다(ORB-221) — 필수: 문자열 파라미터 ORBIT_DEPLOYMENT_ID·ORBIT_COMMIT 이 각각 하나.
 * 권장(확인 실패로 만들지 않음): 빌드가 ORBIT_COMMIT 을 쓰는지(Git 체크아웃) · artifact 를 정했으면 보관 단계가 있는지.
 * 권장은 XML 구조로만 판정한다 — Freestyle 의 Git Branch Specifier·Archive the artifacts 목록. Pipeline 스크립트(job 안이든 저장소 Jenkinsfile 이든)는
 * 해석하지 않으므로 "모름"으로 둔다: 글자 검색은 파라미터 선언·주석을 사용으로 착각해 거짓 "됨"을 낸다(Codex 1차).
 */
export function jobChecks(body: string, target: Pick<Target, "artifact">): JobCheck[] {
  const clean = body.replace(/<!--[\s\S]*?-->/g, "");
  const definitions = [...clean.matchAll(STRING_PARAM)].map(m => m[1]!);
  const param = (name: "ORBIT_DEPLOYMENT_ID" | "ORBIT_COMMIT"): JobCheck => ({ id: `param:${name}`, required: true,
    status: definitions.filter(block => new RegExp("<name>\\s*" + name + "\\s*</name>").test(block)).length === 1 ? "ok" : "missing" });
  const pipeline = /^\s*(?:<\?xml[^>]*>\s*)?<flow-definition[\s>]/.test(clean);
  const texts = (outer: string, inner: string): string[] =>
    [...clean.matchAll(new RegExp(`<${outer}(?:\\s[^>]*)?>([\\s\\S]*?)</${outer}>`, "g"))].flatMap(m => [...m[1]!.matchAll(new RegExp(`<${inner}>([^<]*)</${inner}>`, "g"))].map(x => x[1]!.trim()));
  const git = (): JobCheck["status"] => {
    if (pipeline) return "unknown";
    return texts("hudson\\.plugins\\.git\\.BranchSpec", "name").some(n => /^\$(?:\{ORBIT_COMMIT\}|ORBIT_COMMIT)$/.test(n)) ? "ok" : "missing";
  };
  const artifact = (path: string): JobCheck["status"] => {
    if (pipeline) return "unknown";
    const listed = texts("hudson\\.tasks\\.ArtifactArchiver", "artifacts").flatMap(a => a.split(",").map(x => x.trim()).filter(Boolean));
    // 제외 규칙(excludes)은 해석하지 않는다 — 있으면 "모름"(포함 목록에 있어도 제외될 수 있다).
    const excluded = texts("hudson\\.tasks\\.ArtifactArchiver", "excludes").some(Boolean);
    return listed.includes(path) ? (excluded ? "unknown" : "ok") : listed.some(x => /[*?]/.test(x)) ? "unknown" : "missing";
  };
  return [
    param("ORBIT_DEPLOYMENT_ID"),
    param("ORBIT_COMMIT"),
    { id: "git:ORBIT_COMMIT", required: false, status: git() },
    { id: "artifact", required: false, status: target.artifact ? artifact(target.artifact) : "off" },
    { id: "repository-access", required: false, status: "unknown" },
  ];
}
export class Jenkins {
  private gets = 0;
  private started = Date.now();
  private connection: DeploymentConnection;
  private target: Target;
  private auth: string;
  constructor(connection: DeploymentConnection, target: Target, auth: string) { this.connection = connection; this.target = target; this.auth = auth; }
  private async failureConsole(d: Deployment): Promise<void> {
    try {
      const r = await this.request("GET", jobPath(this.target) + "/" + d.buildNumber + "/consoleText");
      if (r.status !== 200 || Buffer.byteLength(r.body, "utf8") > 256 * 1024) return;
      d.failure = { kind: failureKind(r.body) };
    } catch { /* Optional evidence must never replace the observed build outcome. */ }
  }
  async request(method: "GET" | "POST", path: string, body?: string, beforeSend?: () => void, onResponse?: () => void) {
    if (method === "GET" && (++this.gets > 120 || Date.now() - this.started > 600_000)) fail("POLL_LIMIT"); // GUARD:deploy-r2-poll-limit
    // GUARD:deploy-no-repost
    const r = await this.connection.request(method, path, this.auth, body, beforeSend);
    onResponse?.();
    if (r.status === 401) fail("AUTH_REJECTED");
    if (r.status === 403) fail("PERMISSION_DENIED_OR_TOKEN_REVOKED");
    if (r.status >= 300 && r.status < 400) fail("REDIRECT_REJECTED");
    return r;
  }
  async config(): Promise<JobConfig> { return (await this.inspect()).config; }
  /**
   * job 설정을 읽어 정의 지문(ORB-232)과 조건 목록(ORB-221)을 낸다. 빠진 필수 조건은 한 번에 다 모아 RESERVED_PARAMETER_UNDECLARED 의 detail.checks 로 낸다.
   * config.xml 을 못 읽으면(403 — Jenkins ExtendedRead 권한 없음) 막지 않고, Read 권한만으로 되는 api/json 의 파라미터 이름으로
   * 예약 파라미터만 확인한 뒤 unread 로 진행한다(ORB-235) — 그 사실은 카드 본문·화면에 보인다.
   */
  async inspect(verification?: { onResponse: () => void; visible: (value: string) => boolean }): Promise<{ config: JobConfig; checks: JobCheck[]; parameters?: ReturnType<typeof jobParameters> }> {
    try {
      let r: HttpReply;
      try { r = await this.request("GET", jobPath(this.target) + "/config.xml", undefined, undefined, verification?.onResponse); }
      catch (e) { if (e instanceof Error && e.message === "PERMISSION_DENIED_OR_TOKEN_REVOKED") return await this.parameterNames(); throw e; } // GUARD:orb235-unread
      if (r.status === 404) fail("JOB_NOT_FOUND");
      const root = /^\s*(?:<\?xml[^>]*>\s*)?<(project|flow-definition|maven2-moduleset|org[.\w-]+)[\s>]/.exec(r.body)?.[1];
      if (r.status !== 200 || !root || !r.body.trimEnd().endsWith("</" + root + ">")) fail("JOB_CONFIG_UNVERIFIED");
      if (/<!DOCTYPE|<!ENTITY/i.test(r.body)) fail("JOB_CONFIG_UNVERIFIED");
      const checks = jobChecks(r.body, this.target);
      if (checks.some(c => c.required && c.status !== "ok")) throw new OrbitError("HOLD", "RESERVED_PARAMETER_UNDECLARED", { checks });
      const config = jobDefinition(r.body, root) ?? fail("JOB_CONFIG_UNVERIFIED");
      return { config: { ...config, legacy: hash(r.body) }, checks, ...(verification ? { parameters: jobParameters(r.body, root, verification.visible) } : {}) }; // ORB-297: 이전 판 지문과 견줄 몸 통째 해시
    } catch (e) { if (e instanceof OrbitError && e.code==="HOLD" && e.message.startsWith("TRANSPORT_IDENTITY_CHANGED:")) throw e;
      if (e instanceof Error && /^(AUTH_REJECTED|PERMISSION_DENIED|RESERVED_PARAMETER|JOB_NOT_FOUND)/.test(e.message)) throw e;
      if (!(e instanceof OrbitError) || e.message.startsWith("TRANSPORT_") || e.message === "HTTP_TIMEOUT") return fail("JENKINS_UNREACHABLE"); // GUARD:orb185-unreachable
      return fail("JOB_CONFIG_UNVERIFIED"); }
  }
  /**
   * config.xml 을 못 읽을 때 — 파라미터 이름만(Job/Read). 예약 파라미터가 꼭 하나씩 있어야 한다. 지문은 파라미터 이름 목록.
   * 조건 목록(ORB-221)은 이름으로 알 수 있는 필수 둘만 ok/missing, 설정을 읽어야 아는 권장(Git 체크아웃·artifact)은 "모름".
   */
  private async parameterNames(): Promise<{ config: JobConfig; checks: JobCheck[] }> {
    const r = await this.request("GET", jobPath(this.target) + "/api/json?" + new URLSearchParams({ tree: "property[parameterDefinitions[name]]" }));
    if (r.status === 404) fail("JOB_NOT_FOUND");
    if (r.status !== 200) fail("JOB_CONFIG_UNVERIFIED");
    const props = json(r.body).property;
    if (!Array.isArray(props) || props.length > 100) fail("JOB_CONFIG_UNVERIFIED");
    const names = props.flatMap(p => p && Array.isArray(p.parameterDefinitions) ? p.parameterDefinitions : []).map(d => d && typeof d.name === "string" ? d.name : null);
    if (names.length > 200 || names.includes(null)) fail("JOB_CONFIG_UNVERIFIED");
    const param = (name: "ORBIT_DEPLOYMENT_ID" | "ORBIT_COMMIT"): JobCheck => ({ id: `param:${name}`, required: true, status: names.filter(n => n === name).length === 1 ? "ok" : "missing" });
    const checks: JobCheck[] = [param("ORBIT_DEPLOYMENT_ID"), param("ORBIT_COMMIT"), { id: "git:ORBIT_COMMIT", required: false, status: "unknown" }, { id: "artifact", required: false, status: this.target.artifact ? "unknown" : "off" }];
    checks.push({ id: "repository-access", required: false, status: "unknown" });
    if (checks.some(c => c.required && c.status !== "ok")) throw new OrbitError("HOLD", "RESERVED_PARAMETER_UNDECLARED", { checks });
    return { config: { hash: hash(["unread", [...names as string[]].sort()]), parts: {}, unread: true }, checks };
  }
  location(raw: string, kind: "queue" | "build", number?: number): string {
    let u: URL; try { u = new URL(raw, this.target.endpoint + "/"); } catch { return fail("LOCATION_INVALID"); }
    const base = new URL(this.target.endpoint);
    if (u.origin !== base.origin || u.username || u.password || u.search || u.hash) fail("LOCATION_ORIGIN_REJECTED"); // GUARD:deploy-origin
    const path = kind === "queue" ? base.pathname.replace(/\/$/, "") + "/queue/item/" : jobPath(this.target) + "/";
    if (!u.pathname.startsWith(path) || !/^[0-9]+\/?$/.test(u.pathname.slice(path.length))) fail("LOCATION_INVALID");
    const id = Number(u.pathname.slice(path.length).replace(/\/$/, ""));
    if (!Number.isSafeInteger(id) || id < 1 || number !== undefined && id !== number) fail("LOCATION_INVALID");
    return String(id);
  }
  async post(parameters: Record<string, string>, beforeSend: () => void): Promise<number> {
    const r = await this.request("POST", jobPath(this.target) + "/buildWithParameters", new URLSearchParams(parameters).toString(), beforeSend);
    if (r.status !== 201 || !r.location) fail("POST_OUTCOME_UNKNOWN");
    return Number(this.location(r.location, "queue"));
  }
  async discover(d: Deployment, commit: string): Promise<void> {
    const matches = (actions: unknown): boolean => {
      if (!Array.isArray(actions)) return false;
      const params = actions.flatMap(a => a && Array.isArray(a.parameters) ? a.parameters : []);
      return Object.entries({ ORBIT_DEPLOYMENT_ID: d.id, ORBIT_COMMIT: commit }).every(([name,value]) => {
        const found = params.filter(p => p && p.name === name); return found.length === 1 && found[0].value === value;
      });
    };
    if (d.queueId === null) {
      const base = new URL(this.target.endpoint).pathname.replace(/\/$/, "");
      const queue = await this.request("GET", base + "/queue/api/json?" + new URLSearchParams({ tree: "items[id,task[url],actions[parameters[name,value]]]" }));
      if (queue.status !== 200) fail("QUEUE_DISCOVERY_UNVERIFIED");
      const items = json(queue.body).items;
      if (!Array.isArray(items) || items.length > 200) fail("QUEUE_DISCOVERY_UNVERIFIED");
      const job = new URL(jobPath(this.target) + "/", this.target.endpoint).href;
      const found = items.filter(q => q && q.task?.url === job && matches(q.actions));
      if (found.length > 1) fail("QUEUE_DISCOVERY_AMBIGUOUS");
      if (found.length === 1) {
        if (!Number.isSafeInteger(found[0].id) || found[0].id < 1) fail("QUEUE_DISCOVERY_UNVERIFIED");
        d.queueId = found[0].id; return;
      }
    }
    const builds = await this.request("GET", jobPath(this.target) + "/api/json?" + new URLSearchParams({ tree: "builds[number,queueId,actions[parameters[name,value]]]{0,20}" }));
    if (builds.status !== 200) fail("BUILD_DISCOVERY_UNVERIFIED");
    const list = json(builds.body).builds;
    if (!Array.isArray(list) || list.length > 20) fail("BUILD_DISCOVERY_UNVERIFIED");
    const candidates = list.filter(b => b && matches(b.actions) && (d.queueId === null || b.queueId === d.queueId));
    if (candidates.length !== 1) fail("BUILD_DISCOVERY_AMBIGUOUS");
    const b = candidates[0];
    if (!Number.isSafeInteger(b.number) || b.number < 1 || !Number.isSafeInteger(b.queueId) || b.queueId < 1) fail("BUILD_DISCOVERY_UNVERIFIED");
    d.queueId = b.queueId; d.buildNumber = b.number;
  }
  async poll(d: Deployment, commit: string, signal?: AbortSignal, onProgress?: () => void, parameters?: Record<string, string>): Promise<void> {
    while (true) {
      signal?.throwIfAborted();
      if (d.buildNumber === null) {
        if (d.queueId === null) fail("QUEUE_UNKNOWN");
        const path = new URL(this.target.endpoint).pathname.replace(/\/$/, "") + "/queue/item/" + d.queueId + "/api/json";
        const r = await this.request("GET", path);
        if (r.status !== 200 && r.status !== 404) fail("QUEUE_UNKNOWN");
        if (r.status === 200) {
          const q = json(r.body);
          if (q.id !== d.queueId) fail("QUEUE_MISMATCH");
          if (q.cancelled === true) { d.status = "aborted"; d.reason = "QUEUE_CANCELLED"; return; }
          const e = q.executable as Record<string, unknown> | undefined;
          if (e) {
            if (!Number.isSafeInteger(e.number) || Number(e.number) < 1 || typeof e.url !== "string") fail("BUILD_CHAIN_INVALID");
            this.location(e.url, "build", Number(e.number)); d.buildNumber = Number(e.number); // GUARD:deploy-build-chain
          }
        }
        if (r.status === 404) await this.discover(d, commit); // GUARD:deploy-r1-queue-recover
        else if(d.buildNumber===null){d.status="queued";d.reason="QUEUE_WAITING";onProgress?.();} // GUARD:deploy-r2-queue-wait
        if (d.buildNumber !== null) onProgress?.();
      }
      if (d.buildNumber !== null) {
        const r = await this.request("GET", jobPath(this.target) + "/" + d.buildNumber + "/api/json");
        if (r.status !== 200) fail("BUILD_UNKNOWN");
        const b = json(r.body);
        if (b.number !== d.buildNumber || b.queueId !== d.queueId || !Array.isArray(b.actions)) fail("BUILD_CHAIN_INVALID");
        const actions = b.actions as Record<string, unknown>[];
        const params = actions.flatMap(a => Array.isArray(a.parameters) ? a.parameters as { name: string; value: unknown }[] : []);
        for (const [name, value] of Object.entries(parameters ?? { ORBIT_DEPLOYMENT_ID: d.id, ORBIT_COMMIT: commit })) {
          const found = params.filter(p => p.name === name);
          if (found.length !== 1 || found[0]!.value !== value) fail("BUILD_PARAMETERS_MISMATCH");
        }
        if (b.building === true) { d.status = "running"; d.reason = "BUILD_RUNNING"; onProgress?.(); } // GUARD:orb317-running-reason — 대기열 이유(QUEUE_WAITING)를 남기지 않는다
        else {
          // A remote loopback address behind an SSH tunnel is not a usable browser link.
          if (this.target.transport.kind === "https") d.jenkinsBuildUrl = new URL(jobPath(this.target) + "/" + d.buildNumber + "/", this.target.endpoint).href;
          if (b.result === "FAILURE" || b.result === "ABORTED") { d.status = b.result === "FAILURE" ? "failed" : "aborted"; d.reason = "JENKINS_" + String(b.result); if (b.result === "FAILURE") await this.failureConsole(d); return; }
          const revisions = actions.map(a => (a.lastBuiltRevision as { SHA1?: unknown } | undefined)?.SHA1).filter(x => x !== undefined);
          if (revisions.length === 0) fail("BUILD_COMMIT_UNVERIFIED");
          if (revisions.some(x => x !== commit)) { d.status = "failed"; d.reason = "BUILT_OTHER_COMMIT"; return; } // GUARD:deploy-result
          if (b.result !== "SUCCESS") fail("BUILD_RESULT_UNKNOWN");
          d.status = "succeeded"; d.reason = "JENKINS_SUCCESS_APP_PENDING";
          d.appVerification = this.target.artifact ? "앱 검증 대기" : "앱 검증 미설정";
          if (this.target.artifact) {
            const artifact = await this.request("GET", jobPath(this.target) + "/" + d.buildNumber + "/artifact/" + this.target.artifact);
            const result = artifact.status === 200 ? json(artifact.body) : null;
            d.appVerification = result?.commit === commit ? "앱 자료의 커밋 일치" : "앱 자료 미확인";
          }
          return;
        }
      }
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(done, 2000);
        function done() { signal?.removeEventListener("abort", aborted); resolve(); }
        function aborted() { clearTimeout(timer); signal?.removeEventListener("abort", aborted); reject(new Error("POLL_ABORTED")); }
        signal?.addEventListener("abort", aborted, { once: true });
      });
    }
  }
}
