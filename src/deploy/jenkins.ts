import type { DeploymentConnection, Target, Deployment } from "./types.ts";
import { fail, hash, jobPath } from "./store.ts";
import { OrbitError } from "../core/errors.ts";
const json = (s: string): Record<string, unknown> => { try { const v: unknown = JSON.parse(s); if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>; } catch { /* fixed error */ } return fail("JENKINS_RESPONSE_INVALID"); };
export class Jenkins {
  private gets = 0;
  private started = Date.now();
  private connection: DeploymentConnection;
  private target: Target;
  private auth: string;
  constructor(connection: DeploymentConnection, target: Target, auth: string) { this.connection = connection; this.target = target; this.auth = auth; }
  async request(method: "GET" | "POST", path: string, body?: string, beforeSend?: () => void) {
    if (method === "GET" && (++this.gets > 120 || Date.now() - this.started > 600_000)) fail("POLL_LIMIT"); // GUARD:deploy-r2-poll-limit
    // GUARD:deploy-no-repost
    const r = await this.connection.request(method, path, this.auth, body, beforeSend);
    if (r.status === 401) fail("AUTH_REJECTED");
    if (r.status === 403) fail("PERMISSION_DENIED_OR_TOKEN_REVOKED");
    if (r.status >= 300 && r.status < 400) fail("REDIRECT_REJECTED");
    return r;
  }
  async config(): Promise<string> {
    try {
      const r = await this.request("GET", jobPath(this.target) + "/config.xml");
      const root = /^\s*(?:<\?xml[^>]*>\s*)?<(project|flow-definition|maven2-moduleset|org[.\w-]+)[\s>]/.exec(r.body)?.[1];
      if (r.status !== 200 || !root || !r.body.trimEnd().endsWith("</" + root + ">")) fail("JOB_CONFIG_UNVERIFIED");
      if (/<!DOCTYPE|<!ENTITY/i.test(r.body)) fail("JOB_CONFIG_UNVERIFIED");
      const clean = r.body.replace(/<!--[\s\S]*?-->/g, "");
      const definitions = [...clean.matchAll(/<hudson\.model\.StringParameterDefinition(?:\s[^>]*)?>([\s\S]*?)<\/hudson\.model\.StringParameterDefinition>/g)].map(m => m[1]!);
      for (const name of ["ORBIT_DEPLOYMENT_ID", "ORBIT_COMMIT"]) if (definitions.filter(block => new RegExp("<name>\\s*" + name + "\\s*</name>").test(block)).length !== 1) fail("RESERVED_PARAMETER_UNDECLARED");
      return hash(r.body);
    } catch (e) { if (e instanceof OrbitError && e.code==="HOLD" && e.message.startsWith("TRANSPORT_IDENTITY_CHANGED:")) throw e;
      if (e instanceof Error && /^(AUTH_REJECTED|PERMISSION_DENIED|RESERVED_PARAMETER)/.test(e.message)) throw e;
      if (!(e instanceof OrbitError) || e.message.startsWith("TRANSPORT_") || e.message === "HTTP_TIMEOUT") return fail("JENKINS_UNREACHABLE"); // GUARD:orb185-unreachable
      return fail("JOB_CONFIG_UNVERIFIED"); }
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
        if (b.building === true) { d.status = "running"; onProgress?.(); }
        else {
          if (b.result === "FAILURE" || b.result === "ABORTED") { d.status = b.result === "FAILURE" ? "failed" : "aborted"; d.reason = "JENKINS_" + String(b.result); return; }
          const revisions = actions.map(a => (a.lastBuiltRevision as { SHA1?: unknown } | undefined)?.SHA1).filter(x => x !== undefined);
          if (revisions.length === 0) fail("BUILD_COMMIT_UNVERIFIED");
          if (revisions.some(x => x !== commit)) { d.status = "failed"; d.reason = "BUILT_OTHER_COMMIT"; return; } // GUARD:deploy-result
          if (b.result !== "SUCCESS") fail("BUILD_RESULT_UNKNOWN");
          d.status = "succeeded"; d.reason = "JENKINS_SUCCESS_APP_PENDING";
          d.appVerification = this.target.artifact ? "앱 검증 대기" : "앱 검증 미설정";
          if (this.target.artifact) {
            const artifact = await this.request("GET", jobPath(this.target) + "/" + d.buildNumber + "/artifact/" + this.target.artifact);
            const result = artifact.status === 200 ? json(artifact.body) : null;
            d.appVerification = result?.commit === commit ? "앱 자료의 커밋 일치 · 실측 대기" : "앱 자료 미확인";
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
