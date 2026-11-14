// 단독 실행: npx tsx --test --test-reporter=tap test/deploy/mutations.probe.ts
// 공유 소스를 잠시 약화한다. 다른 시험·npm test·게이트·빌드와 절대 겹치지 않게 실행한다.
// *.test.ts 이름으로 되돌리지 않는다. 원본 바이트를 메모리에 보관하고 finally에서 복원한다.
import assert from "node:assert/strict";
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import test from "node:test";
import { childEnv } from "../../src/runner/secrets.ts";
const cli = createRequire(import.meta.url).resolve("tsx/cli");
type Probe = { tag: string; path: string; from: string; to: string; test: string; pattern: string; file?: string; reason?: string };
const probes: Probe[] = [
 {"tag":"deploy-auth","path":"deploy/card.ts","from":"if (!canApprove(app, personId, projectId))","to":"if (false)","test":"core","pattern":"revoked permission"},
 {"tag":"deploy-view","path":"deploy/card.ts","from":"if (approvalViewHash(a) !== a.viewHash)","to":"if (false)","test":"cards","pattern":"tampered visible"},
 {"tag":"deploy-fresh","path":"deploy/card.ts","from":"a.expiresAt <= app.now().toISOString()","to":"false","test":"cards","pattern":"already applied"},
 {tag:"deploy-remote-ref",path:"deploy/card.ts",from:'if (remote.status !== 0) fail("COMMIT_NOT_ON_REMOTE: 원격에 올라가지 않은 커밋일 수 있어요"); // GUARD:deploy-remote-ref',to:'/* weak: final remote tracking check omitted */',test:"git",pattern:"remote tracking"},
 {"tag":"deploy-before-io","path":"deploy/operations.ts","from":"d = tx(app.db, () => {","to":"await api.post(i.parameters, () => {}); d = tx(app.db, () => {","test":"core","pattern":"token positive"},
 {"tag":"deploy-no-repost","path":"deploy/jenkins.ts","from":"const r = await this.connection.request(method, path, this.auth, body, beforeSend);","to":"let r; try { r = await this.connection.request(method, path, this.auth, body, beforeSend); } catch { r = await this.connection.request(method, path, this.auth, body, beforeSend); }","test":"core","pattern":"response loss"},
 {"tag":"deploy-origin","path":"deploy/jenkins.ts","from":"u.origin !== base.origin","to":"false","test":"transport","pattern":"foreign queue"},
 {"tag":"deploy-required","path":"core/hooks.ts","from":"deploy: [\"estop\"]","to":"deploy: []","test":"hooks","file":"test/core/hooks.test.ts","pattern":"필수 입장"},
 {"tag":"deploy-send-admit","path":"deploy/operations.ts","from":"validate(d!.runId); finalGit(app, i);","to":"finalGit(app, i);","test":"cards","pattern":"after consumption"},
 {"tag":"deploy-budgeted","path":"budget/ledger.ts","from":"json_extract(r.refs, '$.observe') END) = 1)`;","to":"json_extract(r.refs, '$.observe') END) = 1 OR (CASE WHEN json_valid(r.refs) THEN json_extract(r.refs, '$.deploy') END) = 1)`;","test":"admission","pattern":"not a brain run"},
 {"tag":"deploy-build-chain","path":"deploy/jenkins.ts","from":"d.buildNumber = Number(e.number);","to":"d.buildNumber = Number(e.number) + 1;","test":"core","pattern":"answer alone"},
 {tag:"deploy-owner",path:"deploy/store.ts",from:'if (getPerson(app, personId).role !== "owner")',to:'if (false)',test:"web",file:"test/web/deploy.test.ts",pattern:"real HTTPS"},
 {tag:"deploy-session",path:"web/api/deploy.ts",from:'const live=()=>c.assertSessionLive!();',to:'const live=()=>{};',test:"web",file:"test/web/deploy.test.ts",pattern:"real HTTPS"},
 {tag:"deploy-tls",path:"deploy/transport.ts",from:'rejectUnauthorized:true,',to:'rejectUnauthorized:false,',test:"transport",pattern:"actual TLS"},
 {tag:"deploy-vault-io",path:"observe/deploy-tunnel.ts",from:'const env=childEnv(app.env);',to:'const env={...childEnv(app.env), JENKINS_API_TOKEN:app.env.JENKINS_API_TOKEN ?? ""};',test:"tunnel",pattern:"SSH uses"},
 {tag:"deploy-host-key",path:"observe/deploy-tunnel.ts",from:'"StrictHostKeyChecking=yes"',to:'"StrictHostKeyChecking=no"',test:"tunnel",pattern:"SSH uses"},
 {tag:"deploy-tunnel-close",path:"observe/deploy-tunnel.ts",from:'await child?.close();',to:'/* weak: child survives */',test:"tunnel",pattern:"SSH uses"},
 {tag:"deploy-budget",path:"budget/budget.ts",from:'if (r.kind !== "delegate" && r.kind !== "review"',to:'if (r.kind !== "deploy" && r.kind !== "delegate" && r.kind !== "review"',test:"admission",pattern:"without a budget"},
 {tag:"deploy-estop",path:"heartbeat/gates.ts",from:'r.kind !== "deploy" && r.kind !== "delegate"',to:'r.kind !== "delegate"',test:"admission",pattern:"ESTOP"},
 {tag:"deploy-consume",path:"deploy/operations.ts",from:'if (!owned) return d;',to:'/* weak: duplicate dispatcher allowed */',test:"core",pattern:"answer alone"},
 {tag:"deploy-result",path:"deploy/jenkins.ts",from:'if (revisions.some(x => x !== commit))',to:'if (false)',test:"core",pattern:"SUCCESS/other"},
 {tag:"deploy-secret-output",path:"deploy/operations.ts",from:'return /^[A-Z_]{3,60}$/.test(s) ? s : "DEPLOYMENT_UNKNOWN";',to:'return "leaked:" + s;',test:"core",pattern:"auth rejection 401"},
 {tag:"deploy-r1-post-phase",path:"deploy/operations.ts",from:'!accepted && ["AUTH_REJECTED", "PERMISSION_DENIED_OR_TOKEN_REVOKED"].includes(d.reason)',to:'["AUTH_REJECTED", "PERMISSION_DENIED_OR_TOKEN_REVOKED"].includes(d.reason)',test:"review-r1",pattern:"accepted POST.*401"},
 {tag:"deploy-r1-token-forms",path:"deploy/credentials.ts",from:'const forms = [...new Set(tokenValues.flatMap(v => [v, encodeURIComponent(v)]))];',to:'const forms = [token, basic];',test:"review-r1",pattern:"base64 token in reason"},
 {tag:"deploy-r1-queue-recover",path:"deploy/jenkins.ts",from:'if (r.status === 404) await this.discover(d, commit);',to:'if (r.status === 404) fail("QUEUE_UNKNOWN");',test:"review-r1",pattern:"expired queue 404"},
 {tag:"deploy-r1-public-username",path:"deploy/card.ts",from:'const mask = outputMasker(c.tokenValues);',to:'const mask = outputMasker(c.values);',test:"review-r1",pattern:"public username",reason:"SECRET_IN_CARD"},
 {tag:"deploy-r1-value-only",path:"deploy/card.ts",from:'Object.values(value).some(hasSecretValue)',to:'Object.entries(value).some(([key, item]) => hasSecretValue(key) || hasSecretValue(item))',test:"review-r1",pattern:"JSON property",reason:"SECRET_IN_CARD"},
 {tag:"deploy-r2-job-identity",path:"deploy/operations.ts",from:'if (d.jobIdentity ? jobIdentity(t) !== d.jobIdentity : targetHash(app,t) !== i.targetHash)',to:'if (targetHash(app,t) !== i.targetHash)',test:"review-r2",pattern:"rotated credentials"},
 {tag:"deploy-r2-job-pin",path:"deploy/store.ts",from:'d.jobIdentity=stored?.jobIdentity??d.jobIdentity;',to:'/* weak: drop the previously pinned job */',test:"review-r2",pattern:"legacy consumption"},
 {tag:"deploy-r2-settings-lock",path:"deploy/store.ts",from:'if(hash(spec(previous))!==hash(spec(target)))',to:'if(false)',test:"web-r2",file:"test/web/deploy-r2.test.ts",pattern:"unresolved target"},
 {tag:"deploy-r2-disable-lock",path:"web/api/deploy.ts",from:'if(settingsLocked(c.app,t.id))',to:'if(false)',test:"web-r2",file:"test/web/deploy-r2.test.ts",pattern:"unresolved target"},
 {tag:"deploy-r2-release-owner",path:"deploy/operations.ts",from:'owner(app,personId);sessionLive(); // GUARD:deploy-r2-release-owner',to:'sessionLive();',test:"web-r2",file:"test/web/deploy-r2.test.ts",pattern:"release requires owner"},
 {tag:"deploy-r2-release-ack",path:"web/api/deploy.ts",from:'if(c.body.acknowledgeUnknown!==true)',to:'if(false)',test:"web-r2",file:"test/web/deploy-r2.test.ts",pattern:"release requires owner"},
 {tag:"deploy-r2-release-terminal",path:"deploy/store.ts",from:'if(d.lockReleased){d.status="unknown";',to:'if(false){d.status="unknown";',test:"web-r2",file:"test/web/deploy-r2.test.ts",pattern:"late successful"},
 {tag:"deploy-r2-queue-wait",path:"deploy/jenkins.ts",from:'else if(d.buildNumber===null){d.status="queued";d.reason="QUEUE_WAITING";onProgress?.();}',to:'else if(d.buildNumber===null){await this.discover(d,commit);}',test:"review-r2",pattern:"normal waiting.*SUCCESS"},
 {tag:"deploy-r2-poll-limit",path:"deploy/jenkins.ts",from:'Date.now() - this.started > 600_000',to:'false',test:"review-r2",pattern:"waiting queue reaches"},
 {tag:"deploy-r3-transport-bind",path:"deploy/store.ts",from:'if(actual!==expected)fail(TRANSPORT_CHANGED);',to:'/* weak: changed peer accepted */',test:"review-r3",pattern:"changed SSH host"},
 {tag:"deploy-r3-peer-key",path:"observe/deploy-tunnel.ts",from:'s.connection.sshPath??"ssh",peer,s.hostKey]',to:'s.connection.sshPath??"ssh",peer]',test:"review-r3",pattern:"changed SSH host"},
 {tag:"deploy-r3-send-bind",path:"deploy/operations.ts",from:'beforeSend?.();assertTransportIdentity(app,t,identity);',to:'beforeSend?.();',test:"review-r3",pattern:"injected transport rechecks"},
 {tag:"deploy-r3-http-bind",path:"deploy/transport.ts",from:'beforeSend?.();assertTransportIdentity(app,target,identity);',to:'beforeSend?.();',test:"review-r3",pattern:"native HTTP rechecks"},
 {tag:"deploy-r3-pin-retain",path:"deploy/store.ts",from:'d.transportIdentity=stored?.transportIdentity??d.transportIdentity;',to:'/* weak: forget verified transport pin */',test:"review-r3",pattern:"legacy transport pin"},
];
function expectFailure(file: string, pattern: string, reason?: string): void {
 let output="", status: number | null = null, signal: string | null = null;
 try{execFileSync(process.execPath,[cli,"--test","--test-reporter=tap","--test-name-pattern="+pattern,file],{cwd:fileURLToPath(new URL("../../",import.meta.url)),env:childEnv(process.env),encoding:"utf8",timeout:300000,stdio:["ignore","pipe","pipe"]});}
 catch(e){const r=e as {stdout?:string;stderr?:string;status?:number|null;signal?:string|null};output=String(r.stdout??"")+String(r.stderr??"");status=r.status??null;signal=r.signal??null;}
 assert.equal(status,1,"weak copy must finish with test failure, without timeout");
 assert.equal(signal,null,"a killed test is not proof");
 assert.match(output,/not ok/,"weak copy must fail a test");
 assert.match(output,/ERR_ASSERTION/,"syntax/import/timeout is not proof");
 assert.doesNotMatch(output,/\b(?:ETIMEDOUT|ERR_TEST_TIMEOUT)\b|failureType: ['"]testTimeoutFailure/,"nested timeouts are not mutation evidence");
 if(reason)assert.ok(output.includes(reason),"weak copy must fail for the intended reason");
}
for (const p of probes) test("mutation assertion: "+p.tag, () => {
 const path=fileURLToPath(new URL("../../src/"+p.path,import.meta.url));
 const original=readFileSync(path); const source=original.toString("utf8").replace(/\r\n/g,"\n");
 assert.equal(source.split(p.from).length,2,"unique mutation anchor");
 const digest=(b:Buffer)=>createHash("sha256").update(b).digest("hex");
 try{
  writeFileSync(path,source.replace(p.from,p.to),"utf8");
  expectFailure(p.file??("test/deploy/"+p.test+".test.ts"),p.pattern,p.reason);
 }finally{writeFileSync(path,original);assert.equal(digest(readFileSync(path)),digest(original),"restored source bytes");}
});
test("mutation assertion: deploy-r1-probe-discovery",()=>{
 const path=new URL("./mutations.test.ts",import.meta.url);
 const original=readFileSync(fileURLToPath(import.meta.url));
 assert.equal(existsSync(path),false);
 try{
  // 이름만 복원하는 무해한 약화 사본. 중단돼도 이 파일 자체는 제품 소스를 고치지 않는다.
  writeFileSync(path,"// weak default-suite basename; no source mutations\n",{flag:"wx"});
  expectFailure("test/deploy/package-boundary.test.ts","default suite");
 }finally{if(existsSync(path))unlinkSync(path);assert.deepEqual(readFileSync(fileURLToPath(import.meta.url)),original);}
});
