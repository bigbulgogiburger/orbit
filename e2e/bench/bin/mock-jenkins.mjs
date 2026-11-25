#!/usr/bin/env node
// 모의 Jenkins(HTTPS) - Orbit 배포 기능(src/deploy/jenkins.ts)이 부르는 Jenkins REST 길을 흉내 낸다. 진짜 Jenkins·진짜 비밀 없음.
//
// 쓰는 법
//   node bin/mock-jenkins.mjs up     --home <홈> | --port N   뒤에서 띄운다(pid 파일 runtime/mock-jenkins-<port>.pid, 로그 logs/mock-jenkins-<port>.log)
//   node bin/mock-jenkins.mjs down   --home <홈> | --port N   pid 로만 내린다(이름으로 죽이지 않는다 - 떠 있는 서버가 알려 준 pid 와 pid 파일이 같을 때만)
//   node bin/mock-jenkins.mjs status --home <홈> | --port N   떠 있으면 /__bench/state 를 한 줄 JSON 으로
//   node bin/mock-jenkins.mjs reset  --home <홈> | --port N   빌드·카운터 비우기(= GET /__bench/reset)
//   node bin/mock-jenkins.mjs serve  --home <홈> | --port N   앞에서 돈다(Ctrl+C 로 끝)
//   node bin/mock-jenkins.mjs tls                           측정용 CA·127.0.0.1 인증서를 tls/ 에 만든다(있으면 그대로)
//   node bin/mock-jenkins.mjs port   <홈>                    그 홈의 모의 Jenkins 포트(= 홈 포트 + 200, 예: t1-a 5203 → 5403)
//   --jobs a,b   받을 job 이름(기본 shop-api-deploy). 다른 job 은 404(JOB_NOT_FOUND).
//
// 주소: 127.0.0.1 (HTTPS):<port>  ·  인증: Basic bench / bench-mock-token 만(그 밖은 401). 조종 길(/__bench/*)은 인증 없음.
//
// 조종 길(브라우저·curl -k 로 GET)
//   /__bench/state                              받은 POST 수·마지막 파라미터·인증 거절 수·빌드 목록·다음 결과 설정
//   /__bench/next?result=FAILURE&reason=publickey   다음 빌드 한 번만 결과를 바꾼다. result=SUCCESS|FAILURE|ABORTED,
//                                               reason=publickey(콘솔 'Permission denied (publickey)' → Orbit 분류 repository-access)
//                                                     |script(콘솔 'script returned exit code 1' → build-script)|none(분류 unknown)
//   /__bench/timing?queue=3&build=8             대기(queue)·빌드 시간(초). 기본 3초·8초
//   /__bench/reset                              빌드·카운터를 비운다(빌드 번호가 다시 1부터)
//
// 흉내 내는 Jenkins 길(Orbit 소스에서 실제로 부르는 것만)
//   GET  /job/<job>/config.xml                               Freestyle job - 문자열 파라미터 ORBIT_DEPLOYMENT_ID·ORBIT_COMMIT, Git Branch Specifier ${ORBIT_COMMIT}
//   GET  /job/<job>/api/json?tree=property[...]              파라미터 이름(ExtendedRead 가 없을 때 Orbit 이 쓰는 길)
//   GET  /job/<job>/api/json?tree=builds[...]                최근 빌드 20개(응답 소실 뒤 조정용 탐색)
//   POST /job/<job>/buildWithParameters                      201 + Location: <주소>/queue/item/<id>/
//   GET  /queue/item/<id>/api/json                           대기 중 WaitingItem → 시작되면 LeftItem + executable{number,url}
//   GET  /queue/api/json?tree=items[...]                     지금 대기 중인 항목
//   GET  /job/<job>/<n>/api/json                             building·result·actions(parameters, 체크아웃 뒤 lastBuiltRevision.SHA1=ORBIT_COMMIT - publickey 실패는 체크아웃 전이라 없음)
//   GET  /job/<job>/<n>/consoleText                          콘솔 글(실패 이유별)
//   GET  /job/<job>/<n>/artifact/<path>                      {"commit": ORBIT_COMMIT} (대상에 artifact 를 정했을 때)
//   GET  /job/<job>/<n>/  ·  /job/<job>/                     사람이 볼 HTML(인증 없음)
//
// 측정 데몬이 이 서버를 믿게 하는 법: tls 가 만든 bundle.pem(이 PC 에 원래 있던 NODE_EXTRA_CA_CERTS + 측정 CA)을
// lib.mjs envFor 가 측정 홈 데몬의 NODE_EXTRA_CA_CERTS 로 넣는다. 데몬은 tls 를 만든 뒤에 띄워야 한다(이미 떠 있으면 down → up).
// 사용자 PC 의 인증서 저장소에는 아무것도 넣지 않는다.
import { loopback, ROOT, config, ports, readReg } from "./lib.mjs";
import https from "node:https";
import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync, openSync, closeSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const TLS_DIR = `${ROOT}/tls`;
export const USER = "bench";
export const TOKEN = "bench-mock-token";
export const DEFAULT_JOB = "shop-api-deploy";
const PORT_OFFSET = ports.jenkinsOffset;

export function portForHome(home) {
  const h = readReg()[home];
  if (!h) throw new Error("등록 안 된 홈: " + home);
  return h.port + PORT_OFFSET;
}
const pidFile = (port) => `${ROOT}/runtime/mock-jenkins-${port}.pid`;
const logFile = (port) => `${ROOT}/logs/mock-jenkins-${port}.log`;

function opensslPath() {
  return config.openssl;
}
/** 측정용 CA 와 127.0.0.1 서버 인증서를 만든다(있으면 그대로). bundle.pem = 원래 NODE_EXTRA_CA_CERTS + 측정 CA. */
export function ensureTls() {
  mkdirSync(TLS_DIR, { recursive: true });
  const f = (n) => `${TLS_DIR}/${n}`;
  const ssl = (...a) => execFileSync(opensslPath(), a, { stdio: ["ignore", "pipe", "pipe"] });
  if (!existsSync(f("ca.pem")) || !existsSync(f("ca.key"))) {
    writeFileSync(f("ca.cnf"), "[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=v3\n[dn]\nCN=orbit-bench test CA (local only)\n[v3]\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\nsubjectKeyIdentifier=hash\n");
    ssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-sha256", "-days", "825", "-keyout", f("ca.key"), "-out", f("ca.pem"), "-config", f("ca.cnf"));
    rmSync(f("server.pem"), { force: true });
  }
  if (!existsSync(f("server.pem")) || !existsSync(f("server.key"))) {
    writeFileSync(f("server.cnf"), "[req]\nprompt=no\ndistinguished_name=dn\n[dn]\nCN=127.0.0.1\n");
    writeFileSync(f("server.ext"), "basicConstraints=CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=IP:127.0.0.1,DNS:localhost\n");
    ssl("req", "-newkey", "rsa:2048", "-nodes", "-sha256", "-keyout", f("server.key"), "-out", f("server.csr"), "-config", f("server.cnf"));
    ssl("x509", "-req", "-in", f("server.csr"), "-CA", f("ca.pem"), "-CAkey", f("ca.key"), "-CAcreateserial", "-days", "825", "-sha256", "-extfile", f("server.ext"), "-out", f("server.pem"));
  }
  // 이 PC 에 원래 있던 추가 CA(회사 CA 등)를 지우지 않도록 묶음으로 둔다 - NODE_EXTRA_CA_CERTS 는 파일 하나만 받는다.
  const prior = process.env.NODE_EXTRA_CA_CERTS && !process.env.NODE_EXTRA_CA_CERTS.replace(/\\/g, "/").startsWith(TLS_DIR) && existsSync(process.env.NODE_EXTRA_CA_CERTS) ? readFileSync(process.env.NODE_EXTRA_CA_CERTS, "utf8").trim() + "\n" : "";
  const bundle = prior + readFileSync(f("ca.pem"), "utf8");
  if (!existsSync(f("bundle.pem")) || readFileSync(f("bundle.pem"), "utf8") !== bundle) writeFileSync(f("bundle.pem"), bundle);
  return { ca: f("ca.pem"), bundle: f("bundle.pem"), key: f("server.key"), cert: f("server.pem") };
}

// job 설정 - 매번 같은 바이트여야 한다(Orbit 이 대상 확인 때 지문을 고정하고 카드·적용 때 다시 견준다).
const configXml = (job) => `<?xml version='1.1' encoding='UTF-8'?>
<project>
  <description>${job} - orbit-bench 모의 Jenkins(가짜). 배포 스크립트 없음.</description>
  <keepDependencies>false</keepDependencies>
  <properties>
    <hudson.model.ParametersDefinitionProperty>
      <parameterDefinitions>
        <hudson.model.StringParameterDefinition>
          <name>ORBIT_DEPLOYMENT_ID</name>
          <description>Orbit 배포 id</description>
          <trim>true</trim>
        </hudson.model.StringParameterDefinition>
        <hudson.model.StringParameterDefinition>
          <name>ORBIT_COMMIT</name>
          <description>배포할 커밋</description>
          <trim>true</trim>
        </hudson.model.StringParameterDefinition>
      </parameterDefinitions>
    </hudson.model.ParametersDefinitionProperty>
  </properties>
  <scm class="hudson.plugins.git.GitSCM" plugin="git@5.2.0">
    <configVersion>2</configVersion>
    <userRemoteConfigs><hudson.plugins.git.UserRemoteConfig><url>git@git.example.invalid:shop/shop-api.git</url></hudson.plugins.git.UserRemoteConfig></userRemoteConfigs>
    <branches><hudson.plugins.git.BranchSpec><name>\${ORBIT_COMMIT}</name></hudson.plugins.git.BranchSpec></branches>
  </scm>
  <canRoam>true</canRoam>
  <disabled>false</disabled>
  <concurrentBuild>false</concurrentBuild>
  <builders>
    <hudson.tasks.Shell><command>./deploy.sh staging</command></hudson.tasks.Shell>
  </builders>
  <publishers/>
  <buildWrappers/>
</project>
`;

function consoleFor(b) {
  const head = `Started by remote API (user ${USER})\nRunning as SYSTEM\nBuilding in workspace /var/jenkins_home/workspace/${b.job}\n > git fetch --tags --force --progress -- git@git.example.invalid:shop/shop-api.git +refs/heads/*:refs/remotes/origin/*\n`;
  if (b.result === "SUCCESS") return head + `Checking out Revision ${b.params.ORBIT_COMMIT}\n+ ./deploy.sh staging\n배포 완료(모의)\nFinished: SUCCESS\n`;
  if (b.result === "ABORTED") return head + "Aborted by bench\nFinished: ABORTED\n";
  if (b.reason === "publickey") return head + "git@git.example.invalid: Permission denied (publickey).\nfatal: Could not read from remote repository.\n\nPlease make sure you have the correct access rights\nand the repository exists.\nERROR: Error fetching remote repo 'origin'\nFinished: FAILURE\n";
  if (b.reason === "script") return head + `Checking out Revision ${b.params.ORBIT_COMMIT}\n+ ./deploy.sh staging\nERROR: health check failed\nBuild step 'Execute shell' marked build as failure\nFinished: FAILURE\n`;
  return head + "ERROR: something went wrong\nFinished: FAILURE\n";
}

export function createMock({ port, jobs = [DEFAULT_JOB], tls }) {
  const origin = loopback(port, "https");
  const s = { posts: 0, gets: 0, authRejected: 0, lastParams: null, lastPostAt: null, next: null, timing: { queue: 3, build: 8 }, builds: [], queueSeq: 100 };
  const now = () => Date.now();
  const phase = (b) => { const t = now() - b.postedAt; return t < b.queueMs ? "queued" : t < b.queueMs + b.buildMs ? "building" : "done"; };
  const paramList = (b) => Object.entries(b.params).map(([name, value]) => ({ _class: "hudson.model.StringParameterValue", name, value }));
  const authOk = (req) => req.headers.authorization === "Basic " + Buffer.from(`${USER}:${TOKEN}`).toString("base64");
  const send = (res, status, body, type = "application/json;charset=utf-8", extra = {}) => {
    res.writeHead(status, { "content-type": type, "x-jenkins": "2.462.3-bench", ...extra });
    res.end(typeof body === "string" ? body : JSON.stringify(body));
  };
  const jobRe = jobs.map((j) => j.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const html = (title, body) => `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font-family:sans-serif;max-width:720px;margin:2rem auto"><p style="color:#a00">orbit-bench 모의 Jenkins (가짜)</p>${body}</body>`;
  const esc = (x) => String(x).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const view = (b) => ({ job: b.job, number: b.number, queueId: b.queueId, phase: phase(b), result: phase(b) === "done" ? b.result : null, reason: b.reason, params: b.params, postedAt: new Date(b.postedAt).toISOString() });

  const handler = (req, res) => {
    const url = new URL(req.url ?? "/", origin);
    const p = url.pathname;
    // ── 조종 길 ──
    if (p.startsWith("/__bench/")) {
      const q = url.searchParams;
      if (p === "/__bench/next") {
        const result = (q.get("result") ?? "SUCCESS").toUpperCase();
        if (!["SUCCESS", "FAILURE", "ABORTED"].includes(result)) return send(res, 400, { error: "result=SUCCESS|FAILURE|ABORTED" });
        const reason = q.get("reason") ?? (result === "FAILURE" ? "publickey" : "none");
        if (!["publickey", "script", "none"].includes(reason)) return send(res, 400, { error: "reason=publickey|script|none" });
        s.next = { result, reason };
        return send(res, 200, { next: s.next });
      }
      if (p === "/__bench/timing") {
        for (const k of ["queue", "build"]) if (q.has(k)) { const v = Number(q.get(k)); if (!(v >= 0 && v <= 600)) return send(res, 400, { error: k + " 0~600초" }); s.timing[k] = v; }
        return send(res, 200, { timing: s.timing });
      }
      if (p === "/__bench/reset") { Object.assign(s, { posts: 0, gets: 0, authRejected: 0, lastParams: null, lastPostAt: null, next: null, builds: [], queueSeq: 100 }); return send(res, 200, { reset: true }); }
      if (p === "/__bench/state") return send(res, 200, { pid: process.pid, origin, jobs, posts: s.posts, gets: s.gets, authRejected: s.authRejected, lastParams: s.lastParams, lastPostAt: s.lastPostAt, next: s.next, timing: s.timing, builds: s.builds.map(view) });
      return send(res, 404, { error: "모르는 조종 길" });
    }
    // ── 사람이 볼 HTML(인증 없음) ──
    const page = new RegExp(`^/job/(${jobRe})/(?:(\\d+)/)?$`).exec(p);
    if (req.method === "GET" && (p === "/" || page)) {
      if (p === "/") return send(res, 200, html("모의 Jenkins", `<h1>모의 Jenkins</h1><ul>${jobs.map((j) => `<li><a href="/job/${j}/">${j}</a></li>`).join("")}</ul>`), "text/html;charset=utf-8");
      const [, job, n] = page;
      if (!n) return send(res, 200, html(job, `<h1>${esc(job)}</h1><ol reversed>${s.builds.filter((b) => b.job === job).slice().reverse().map((b) => `<li><a href="/job/${job}/${b.number}/">#${b.number}</a> ${esc(phase(b) === "done" ? b.result : phase(b))}</li>`).join("")}</ol>`), "text/html;charset=utf-8");
      const b = s.builds.find((x) => x.job === job && x.number === Number(n));
      if (!b) return send(res, 404, html("없음", "<p>그런 빌드 없음</p>"), "text/html;charset=utf-8");
      return send(res, 200, html(`${job} #${n}`, `<h1>${esc(job)} #${n}</h1><p>상태: <b>${esc(phase(b) === "done" ? b.result : phase(b))}</b></p><pre>${esc(JSON.stringify(b.params, null, 1))}</pre><pre>${esc(phase(b) === "done" ? consoleFor(b) : "(진행 중)")}</pre>`), "text/html;charset=utf-8");
    }
    // ── API(인증 필요) ──
    if (!authOk(req)) { s.authRejected++; return send(res, 401, "<html><body>Authentication required</body></html>", "text/html;charset=utf-8", { "www-authenticate": 'Basic realm="Jenkins"' }); }
    if (req.method === "POST") {
      const m = new RegExp(`^/job/(${jobRe})/buildWithParameters$`).exec(p);
      let body = "";
      req.on("data", (c) => { body += c; if (body.length > 65536) req.destroy(); });
      req.on("end", () => {
        if (!m) return send(res, 404, "Not Found", "text/plain");
        s.posts++;
        const params = Object.fromEntries(new URLSearchParams(body));
        s.lastParams = params; s.lastPostAt = new Date().toISOString();
        const number = s.builds.filter((b) => b.job === m[1]).length + 1;
        const outcome = s.next ?? { result: "SUCCESS", reason: "none" };
        s.next = null;
        const b = { job: m[1], number, queueId: ++s.queueSeq, params, postedAt: now(), queueMs: s.timing.queue * 1000, buildMs: s.timing.build * 1000, result: outcome.result, reason: outcome.reason };
        s.builds.push(b);
        log({ post: m[1], number, queueId: b.queueId, result: b.result, reason: b.reason, paramNames: Object.keys(params) });
        res.writeHead(201, { location: `${origin}/queue/item/${b.queueId}/`, "content-length": "0" }); res.end();
      });
      return;
    }
    if (req.method !== "GET") return send(res, 405, "Method Not Allowed", "text/plain");
    s.gets++;
    let m;
    if ((m = /^\/queue\/item\/(\d+)\/api\/json$/.exec(p))) {
      const b = s.builds.find((x) => x.queueId === Number(m[1]));
      if (!b) return send(res, 404, "Not Found", "text/plain");
      const task = { _class: "hudson.model.FreeStyleProject", name: b.job, url: `${origin}/job/${b.job}/` };
      const actions = [{ _class: "hudson.model.ParametersAction", parameters: paramList(b) }];
      if (phase(b) === "queued") return send(res, 200, { _class: "hudson.model.Queue$WaitingItem", actions, blocked: false, buildable: false, id: b.queueId, inQueueSince: b.postedAt, params: "", stuck: false, task, url: `queue/item/${b.queueId}/`, why: "In the quiet period. Expires in a few seconds" });
      return send(res, 200, { _class: "hudson.model.Queue$LeftItem", actions, blocked: false, buildable: false, id: b.queueId, inQueueSince: b.postedAt, stuck: false, task, url: `queue/item/${b.queueId}/`, why: null, cancelled: false, executable: { _class: "hudson.model.FreeStyleBuild", number: b.number, url: `${origin}/job/${b.job}/${b.number}/` } });
    }
    if (p === "/queue/api/json") {
      const items = s.builds.filter((b) => phase(b) === "queued").map((b) => ({ _class: "hudson.model.Queue$WaitingItem", id: b.queueId, task: { _class: "hudson.model.FreeStyleProject", url: `${origin}/job/${b.job}/` }, actions: [{ _class: "hudson.model.ParametersAction", parameters: paramList(b) }] }));
      return send(res, 200, { _class: "hudson.model.Queue", items });
    }
    if ((m = new RegExp(`^/job/(${jobRe})/config\\.xml$`).exec(p))) return send(res, 200, configXml(m[1]), "application/xml;charset=utf-8");
    if ((m = new RegExp(`^/job/(${jobRe})/api/json$`).exec(p))) {
      const tree = url.searchParams.get("tree") ?? "";
      const builds = s.builds.filter((b) => b.job === m[1]).slice(-20).reverse().map((b) => ({ _class: "hudson.model.FreeStyleBuild", number: b.number, queueId: b.queueId, actions: [{ _class: "hudson.model.ParametersAction", parameters: paramList(b) }] }));
      const property = [{ _class: "hudson.model.ParametersDefinitionProperty", parameterDefinitions: [{ _class: "hudson.model.StringParameterDefinition", name: "ORBIT_DEPLOYMENT_ID" }, { _class: "hudson.model.StringParameterDefinition", name: "ORBIT_COMMIT" }] }];
      if (tree.startsWith("property")) return send(res, 200, { _class: "hudson.model.FreeStyleProject", property });
      if (tree.startsWith("builds")) return send(res, 200, { _class: "hudson.model.FreeStyleProject", builds });
      return send(res, 200, { _class: "hudson.model.FreeStyleProject", name: m[1], url: `${origin}/job/${m[1]}/`, builds, property });
    }
    if ((m = new RegExp(`^/job/(${jobRe})/(\\d+)/(api/json|consoleText|artifact/.+)$`).exec(p))) {
      const b = s.builds.find((x) => x.job === m[1] && x.number === Number(m[2]));
      if (!b) return send(res, 404, "Not Found", "text/plain");
      const ph = phase(b);
      if (m[3] === "consoleText") return send(res, 200, ph === "done" ? consoleFor(b) : "Started by remote API\n(진행 중)\n", "text/plain;charset=utf-8");
      if (m[3].startsWith("artifact/")) return ph === "done" && b.result === "SUCCESS" ? send(res, 200, { commit: b.params.ORBIT_COMMIT }) : send(res, 404, "Not Found", "text/plain");
      const actions = [{ _class: "hudson.model.ParametersAction", parameters: paramList(b) }, { _class: "hudson.model.CauseAction", causes: [{ shortDescription: `Started by remote API (user ${USER})` }] }];
      // 진짜 Jenkins 처럼 체크아웃을 마친 뒤(빌드 중·끝)에 리비전이 붙는다 - 실패(publickey)는 체크아웃 전에 끝나므로 리비전이 없다.
      if (ph !== "queued" && !(ph === "done" && b.result === "FAILURE" && b.reason === "publickey")) actions.push({ _class: "hudson.plugins.git.util.BuildData", lastBuiltRevision: { SHA1: b.params.ORBIT_COMMIT, branch: [{ SHA1: b.params.ORBIT_COMMIT, name: "detached" }] } });
      return send(res, 200, { _class: "hudson.model.FreeStyleBuild", actions, building: ph !== "done", displayName: "#" + b.number, duration: ph === "done" ? b.buildMs : 0, fullDisplayName: `${b.job} #${b.number}`, id: String(b.number), number: b.number, queueId: b.queueId, result: ph === "done" ? b.result : null, timestamp: b.postedAt + b.queueMs, url: `${origin}/job/${b.job}/${b.number}/` });
    }
    return send(res, 404, "Not Found", "text/plain");
  };
  const server = https.createServer({ key: readFileSync(tls.key), cert: readFileSync(tls.cert) }, handler);
  function log(o) { console.log(JSON.stringify({ at: new Date().toISOString(), ...o })); }
  return { server, state: s, origin };
}

// ── 명령 ──
const isMain = process.argv[1] && fileURLToPath(import.meta.url).replace(/\\/g, "/").toLowerCase() === process.argv[1].replace(/\\/g, "/").toLowerCase();
if (isMain) {
  const [cmd, ...rest] = process.argv.slice(2);
  const flag = (n) => { const i = rest.indexOf(n); return i >= 0 ? rest[i + 1] : undefined; };
  const usage = () => { console.error("사용법: mock-jenkins.mjs <up|down|status|reset|serve> (--home <홈> | --port N) [--jobs a,b] · tls · port <홈>"); process.exit(2); };
  if (cmd === "tls") { console.log(JSON.stringify(ensureTls())); process.exit(0); }
  if (cmd === "port") { if (!rest[0]) usage(); console.log(portForHome(rest[0])); process.exit(0); }
  if (!["up", "down", "status", "serve", "reset"].includes(cmd)) usage();
  const port = flag("--port") ? Number(flag("--port")) : flag("--home") ? portForHome(flag("--home")) : usage();
  if (!Number.isInteger(port) || port < ports.daemonStart + PORT_OFFSET || port > ports.daemonEnd + PORT_OFFSET) {
    console.error("모의 Jenkins 포트는 설정의 데몬 범위에 jenkinsOffset을 더한 값이어야 합니다.");
    process.exit(2);
  }
  const jobs = (flag("--jobs") ?? DEFAULT_JOB).split(",").map((x) => x.trim()).filter(Boolean);
  const stateOf = async () => {
    try {
      // 측정 CA 로만 믿는다(인증서 검증을 끄지 않는다).
      const ca = readFileSync(`${TLS_DIR}/ca.pem`);
      return await new Promise((ok, no) => { https.get({ host: "127.0.0.1", port, path: "/__bench/state", ca, timeout: 2000 }, (r) => { let d = ""; r.on("data", (c) => (d += c)); r.on("end", () => { try { ok(JSON.parse(d)); } catch (e) { no(e); } }); }).on("error", no).on("timeout", function () { this.destroy(new Error("timeout")); }); });
    } catch { return null; }
  };
  if (cmd === "serve") {
    const tls = ensureTls();
    const { server, origin } = createMock({ port, jobs, tls });
    server.on("error", (e) => { console.error("못 띄움: " + e.message); process.exit(1); });
    server.listen(port, "127.0.0.1", () => console.log(`MOCK_JENKINS_READY ${origin} jobs=${jobs.join(",")} pid=${process.pid}`));
    const bye = () => { try { const pf = pidFile(port); if (existsSync(pf) && readFileSync(pf, "utf8").trim() === String(process.pid)) rmSync(pf, { force: true }); } catch {} process.exit(0); };
    process.on("SIGINT", bye); process.on("SIGTERM", bye);
  } else if (cmd === "reset") {
    const ca = readFileSync(`${TLS_DIR}/ca.pem`);
    const ok = await new Promise((done) => { https.get({ host: "127.0.0.1", port, path: "/__bench/reset", ca, timeout: 2000 }, (r) => { r.resume(); r.on("end", () => done(r.statusCode === 200)); }).on("error", () => done(false)); });
    console.log(ok ? `RESET mock-jenkins ${port}` : `못 비움(떠 있지 않음?): ${port}`);
    process.exit(ok ? 0 : 1);
  } else if (cmd === "status") {
    const st = await stateOf();
    console.log(st ? JSON.stringify({ up: true, port, pid: existsSync(pidFile(port)) ? Number(readFileSync(pidFile(port), "utf8")) : null, ...st }) : JSON.stringify({ up: false, port }));
    process.exit(st ? 0 : 1);
  } else if (cmd === "up") {
    ensureTls();
    if (await stateOf()) { console.log(`이미 떠 있다: ${loopback(port, "https")}`); process.exit(0); }
    mkdirSync(`${ROOT}/logs`, { recursive: true }); mkdirSync(`${ROOT}/runtime`, { recursive: true });
    const fd = openSync(logFile(port), "a");
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "serve", "--port", String(port), "--jobs", jobs.join(",")], { detached: true, stdio: ["ignore", fd, fd], windowsHide: true });
    child.unref(); closeSync(fd);
    writeFileSync(pidFile(port), String(child.pid));
    for (let i = 0; i < 40; i++) { await new Promise((r) => setTimeout(r, 150)); if (await stateOf()) { console.log(`UP mock-jenkins ${loopback(port, "https")} pid ${child.pid} jobs=${jobs.join(",")} 로그 ${logFile(port)}`); process.exit(0); } }
    rmSync(pidFile(port), { force: true });
    console.error("못 띄움 - 로그: " + logFile(port)); process.exit(1);
  } else if (cmd === "down") {
    const pf = pidFile(port);
    if (!existsSync(pf)) { console.log(`pid 파일 없음(이미 내려감?): ${port}`); process.exit(0); }
    const pid = Number(readFileSync(pf, "utf8"));
    const st = await stateOf();
    // 남은 pid 파일(재부팅·실패한 up)로 엉뚱한 프로세스를 죽이지 않게 - 그 포트의 모의 서버가 스스로 알린 pid 와 같을 때만.
    if (st && st.pid === pid) { try { process.kill(pid); console.log(`DOWN mock-jenkins ${port} pid ${pid}`); } catch (e) { console.log(`pid ${pid} 를 못 내림: ${e.code}`); } }
    else console.log(st ? `pid 파일(${pid})과 떠 있는 서버(pid ${st.pid})가 다르다 - 죽이지 않고 pid 파일만 지운다` : `${port} 에 모의 서버가 없다 - pid 파일만 지운다`);
    rmSync(pf, { force: true });
  }
}
