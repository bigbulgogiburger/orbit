import assert from "node:assert/strict";
import { after, test } from "node:test";
import { existsSync, linkSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { all } from "../../src/core/db.ts";
import { cliEvidence, cliStatusOf, getSource, getTemplate, recordRun, saveSource, setSourceSecret } from "../../src/observe/store.ts";
import { testTemplate } from "../../src/observe/template-verify.ts";
import { enableTemplate } from "../../src/observe/template-card.ts";
import { injectTool } from "../../src/observe/transport.ts";
import { readSource } from "../../src/observe/index.ts";
import { setEstop } from "../../src/heartbeat/index.ts";
import { listNotifications } from "../../src/notify/notify.ts";
import { authOutcome, CLI_TEXT, type CliRun, type RunOutcome } from "../../src/observe/cli-guide.ts";
import { childEnv } from "../../src/runner/secrets.ts";
import { checkTemplate, parseOutput } from "../../src/observe/template.ts";
import { cleanup } from "../web/helpers.ts";
import type { TestReport } from "../../src/observe/types.ts";
const { templateWorld } = await import(new URL("./fake-cloud-cli.mjs", import.meta.url).href);
after(cleanup);
function failed(report: TestReport, step: string, reason: RegExp) {
  assert.equal(report.ok, false); assert.equal(report.steps.length, 6);
  const i = report.steps.findIndex(x => x.step === step); assert.ok(i >= 0);
  assert.equal(report.steps[i]!.ok, false); assert.match(report.steps[i]!.reason, reason);
  assert.ok(report.steps.slice(0, i).every(x => x.ok === true));
  assert.ok(report.steps.slice(i + 1).every(x => x.ok === "skipped" && /앞 단계/.test(x.reason)));
}
for (const cloud of ["aws", "azure", "gcp"]) test(`D3 fake ${cloud}: six real pipeline steps and scoped child env`, async () => {
  const w = await templateWorld(cloud); const c = w.propose(); w.apply(c);
  const report = await testTemplate(w.app, String(c.payload.templateId), w.owner.id);
  assert.equal(report.ok, true, JSON.stringify(report)); assert.equal(report.steps.length, 6); assert.ok(report.steps.every(x => x.ok === true));
  const call = w.calls()[0]; assert.equal(call.cwdFiles.length, 0);
  for (const name of ["GH_TOKEN", "ORBIT_LOGIN_TOKEN", "OPENAI_API_KEY", "AWS_ENDPOINT_URL", "PYTHONPATH"]) assert.equal(call.env[name], undefined, name);
  assert.equal(existsSync(call.cwd), false);
  if (cloud === "azure") assert.equal(call.env.AZURE_CONFIG_DIR, w.app.home);
  if (cloud === "gcp") assert.equal(call.env.CLOUDSDK_CONFIG, w.app.home);
  assert.deepEqual(getTemplate(w.app, String(c.payload.templateId)).test, report);
  assert.equal(all(w.app.db, "SELECT * FROM work_items").length, 0);
});
for (const cloud of ["ncp", "nhn"]) test(`D3 fake ${cloud}: unverified verb closed, fixture output parser only`, async () => {
  const w = await templateWorld(cloud);
  assert.equal(checkTemplate(w.spec).ok, false); assert.throws(() => w.propose(), /명령 템플릿 거절/);
  assert.equal(parseOutput(w.spec, JSON.stringify({ events: [{ id: "fake", timestamp: 1, message: "ERROR fake" }] })).length, 1);
  assert.equal(w.calls().length, 0);
});
test("D3 missing executable fails CLI; every later step skipped", async () => {
  const w = await templateWorld(); const c = w.propose(); w.apply(c); unlinkSync(w.exe);
  const r = await testTemplate(w.app, String(c.payload.templateId), w.owner.id);
  failed(r, "cli", /CLI 실행 파일/); assert.equal(w.calls().length, 0);
  assert.equal(r.steps[0]!.code, "cli-missing"); assert.equal(r.steps[0]!.reason, CLI_TEXT.missingEntry);
  assert.ok(r.steps.slice(1).every(x => x.code === undefined));
});
test("D3 missing vault field fails credentials without a child", async () => {
  const w = await templateWorld("aws", "keys"); const c = w.propose(); w.apply(c);
  const r = await testTemplate(w.app, String(c.payload.templateId), w.owner.id);
  failed(r, "credentials", /access-id/); assert.equal(w.calls().length, 0);
  assert.ok(r.steps.every(x => x.code === undefined), "시크릿 저장소 필드 없음은 로그인 문제가 아니다 - code 없음");
});
test("D3 vault credentials go only to this AWS child and are masked everywhere", async () => {
  const w = await templateWorld("aws", "keys"); const c = w.propose(); w.apply(c);
  await setSourceSecret(w.app, w.s.id, "access-id", "fake-private-access", w.owner.id);
  await setSourceSecret(w.app, w.s.id, "secret-key", "fake-private-secret", w.owner.id);
  w.fixture({ stdout: JSON.stringify({ events: [{ id: "fake-private-secret", timestamp: 1, message: "ERROR fake-private-secret" }] }) });
  const r = await testTemplate(w.app, String(c.payload.templateId), w.owner.id); assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(w.calls()[0].env.AWS_SECRET_ACCESS_KEY, "fake-private-secret"); assert.equal(w.app.env.AWS_SECRET_ACCESS_KEY, undefined);
  assert.equal(JSON.stringify([r, all(w.app.db, "SELECT * FROM observe_templates"), all(w.app.db, "SELECT * FROM audit"), all(w.app.db, "SELECT * FROM runs")]).includes("fake-private-secret"), false);
});
for (const stderr of ["ExpiredToken fake-private-message", "Please run az login", "gcloud auth login required"]) test(`D3 expired login marks credentials: ${stderr.split(" ")[0]}`, async () => {
  const w = await templateWorld(); const c = w.propose(); w.apply(c); w.fixture({ stderr, exitCode: 1 });
  const r = await testTemplate(w.app, String(c.payload.templateId), w.owner.id); failed(r, "credentials", /로그인.*만료/);
  assert.equal(JSON.stringify(r).includes("fake-private-message"), false);
  assert.equal(r.steps[1]!.code, "login"); assert.equal(r.steps[1]!.reason, CLI_TEXT.login());
});
test("ORB-144 reject: a rejected vault key is code keys with key guidance, never a login command (Codex r1)", async () => {
  const w = await templateWorld("aws", "keys"); const c = w.propose(); w.apply(c);
  await setSourceSecret(w.app, w.s.id, "access-id", "fake-private-access", w.owner.id);
  await setSourceSecret(w.app, w.s.id, "secret-key", "fake-private-secret", w.owner.id);
  w.fixture({ stderr: "InvalidClientTokenId fake-private-message", exitCode: 255 });
  const r = await testTemplate(w.app, String(c.payload.templateId), w.owner.id); failed(r, "credentials", /시크릿 저장소/);
  assert.equal(r.steps[1]!.code, "keys"); assert.equal(r.steps[1]!.reason, CLI_TEXT.keys);
  assert.equal(JSON.stringify(r).includes("aws login"), false); assert.equal(JSON.stringify(r).includes("fake-private"), false);
});
test("D3 nonzero exit is response failure", async () => {
  const w = await templateWorld(); const c = w.propose(); w.apply(c); w.fixture({ stderr: "fake-private-remote-stderr", exitCode: 2 });
  const r = await testTemplate(w.app, String(c.payload.templateId), w.owner.id);
  failed(r, "response", /종료 코드 2/); assert.ok(r.steps.every(x => x.code === undefined), "일반 실패는 code 없음");
});
test("D3 truncated output is response failure", async () => {
  const w = await templateWorld(); const c = w.propose(); w.apply(c); w.fixture({ truncated: true });
  failed(await testTemplate(w.app, String(c.payload.templateId), w.owner.id), "response", /잘렸/);
});
test("D3 timeout is response failure", async () => {
  const w = await templateWorld(); const c = w.propose(); w.apply(c); w.fixture({ sleepMs: 5000, timeoutSec: 0.5 });
  failed(await testTemplate(w.app, String(c.payload.templateId), w.owner.id), "response", /시간 상한/);
});
test("D3 invalid JSON path fails parse, never a zero-error success", async () => {
  const w = await templateWorld(); const c = w.propose(); w.apply(c); w.fixture({ stdout: '{"other":[]}' });
  failed(await testTemplate(w.app, String(c.payload.templateId), w.owner.id), "parse", /items 경로.*배열/);
});
test("D3 malformed private key prevents sample and retains no raw bytes", async () => {
  const w = await templateWorld(); const c = w.propose(); w.apply(c);
  w.fixture({ stdout: JSON.stringify({ events: [{ id: "x", timestamp: 1, message: "ERROR -----BEGIN RSA PRIVATE KEY-----\nfake-private-pem-body" }] }) });
  const r = await testTemplate(w.app, String(c.payload.templateId), w.owner.id); failed(r, "sample", /가린 샘플/);
  assert.equal(JSON.stringify(all(w.app.db, "SELECT * FROM observe_templates")).includes("fake-private-pem-body"), false);
});
test("D3 known secret left in sample is refused after masking", async () => {
  const w = await templateWorld(); w.app.env.GH_TOKEN = "[가림]"; const c = w.propose(); w.apply(c);
  // A redaction marker containing the known secret must fail the final residual check.
  w.fixture({ stdout: JSON.stringify({ events: [{ id: "x", timestamp: 1, message: 'ERROR password="remote-private"' }] }) });
  const r = await testTemplate(w.app, String(c.payload.templateId), w.owner.id);
  failed(r, "sample", /비밀 값이 남아/);
});
test("D3 error counting failure fails step five and skips the sample", async () => {
  const w = await templateWorld(); const c = w.propose(); w.apply(c);
  w.s.errorPattern = "^(a+)+$"; saveSource(w.app, w.s);
  w.fixture({ stdout: JSON.stringify({ events: [{ id: "x", timestamp: 1, message: "a".repeat(4000) + "!" }] }) });
  failed(await testTemplate(w.app, String(c.payload.templateId), w.owner.id), "errors", /정규식.*상한/);
});
test("D3 empty logs are six passes with an explicit empty-window reason", async () => {
  const w = await templateWorld(); const c = w.propose(); w.apply(c); w.fixture({ stdout: '{"events":[]}' });
  const r = await testTemplate(w.app, String(c.payload.templateId), w.owner.id); assert.equal(r.ok, true); assert.match(r.steps[4]!.reason, /시간 창 안/);
});
test("D3 missing isolated Python script is a CLI failure", async () => {
  const w = await templateWorld("gcp"); const python = join(w.app.home, "python.exe"); linkSync(w.exe, python);
  w.spec.program = { exe: python, prefix: ["-I", join(w.app.home, "lib", "gcloud.py")] };
  const c = w.propose(); w.apply(c);
  const r = await testTemplate(w.app, String(c.payload.templateId), w.owner.id);
  failed(r, "cli", /python 진입 파일/); assert.equal(w.calls().length, 0); assert.equal(r.steps[0]!.code, "cli-missing");
});
test("D3 launch failure after file lookup fails response", async () => {
  const w = await templateWorld(); const c = w.propose(); w.apply(c);
  injectTool(w.app, async () => ({ started: false, exitCode: "unknown", stdout: "", stderr: "fake-private-launch-error", timedOut: false, truncated: false, bytes: Buffer.alloc(0) }));
  failed(await testTemplate(w.app, String(c.payload.templateId), w.owner.id), "response", /시작하지 못/);
});
test("D3 multiline sample is at most twenty lines and two thousand characters", async () => {
  const w = await templateWorld(); const c = w.propose(); w.apply(c);
  w.fixture({ stdout: JSON.stringify({ events: [{ id: "x", timestamp: 1, message: Array.from({ length: 30 }, () => "x".repeat(120)).join("\n") }] }) });
  const r = await testTemplate(w.app, String(c.payload.templateId), w.owner.id); assert.equal(r.ok, true);
  const detail = r.steps[5]!.detail!; assert.ok(detail.length <= 2000); assert.ok(detail.split("\n").length <= 20);
});

test("fix1 remaining nextToken fails parse with response reason and skips errors/sample", async () => {
  const w = await templateWorld(); w.spec.args.push("--no-paginate"); const c = w.propose(); w.apply(c);
  w.fixture({ stdout: JSON.stringify({ events: [], nextToken: "private-page-token" }) });
  const report = await testTemplate(w.app, String(c.payload.templateId), w.owner.id);
  failed(report, "parse", /남은 페이지가 있어요.*시간 창.*limit/);
  assert.match(report.steps[2]!.reason, /페이지.*④/); assert.equal(JSON.stringify(report).includes("private-page-token"), false);
});
test("fix1 get-log-events finishes only when a forward token repeats the request token", async () => {
  for (const complete of [true, false]) {
    const w = await templateWorld(); w.spec.args[1] = "get-log-events";
    w.spec.args.splice(-2); delete w.spec.slots.filter;
    w.spec.args.push("--start-from-head");
    w.spec.parse.next = "nextForwardToken";
    const c = w.propose(); w.apply(c); const requests: string[][] = [];
    injectTool(w.app, async (_exe, args) => {
      requests.push(args);
      const stdout = JSON.stringify({ events: requests.length === 1 ? [{ id: "forward", timestamp: 1, message: "ERROR forward" }] : [], nextForwardToken: requests.length === 1 || complete ? "opaque-forward-1" : "opaque-forward-2" });
      return { started: true, exitCode: 0, stdout, stderr: "", timedOut: false, truncated: false, bytes: Buffer.from(stdout) };
    });
    const report = await testTemplate(w.app, String(c.payload.templateId), w.owner.id);
    assert.equal(requests.length, 2); assert.ok(requests.every(args => args.includes("--start-from-head")));
    assert.equal(requests[1]![requests[1]!.indexOf("--next-token") + 1], "opaque-forward-1");
    if (complete) { assert.equal(report.ok, true, JSON.stringify(report)); assert.match(report.steps[3]!.reason, /토큰 반복/); }
    else failed(report, "parse", /남은 페이지/);
  }
});

test("ORB-144 템플릿 소스의 CLI 안내: 템플릿 실행 파일로 찾기만, 마지막 시험의 login 코드면 로그인 명령, 다음 성공 시험이면 지운다", async () => {
  const w = await templateWorld("azure"); const c = w.propose(); w.apply(c);
  const env = childEnv(w.app.env);
  const before = cliStatusOf(w.app, getSource(w.app, w.s.id), env)!;
  assert.equal(before.cli, "az"); assert.equal(before.state, "found"); assert.equal(before.path, w.exe); assert.equal(before.loginNeeded, false);
  assert.equal(w.calls().length, 0, "안내가 CLI 를 실행했다");
  w.fixture({ stderr: "AADSTS700082 fake-private-expired", exitCode: 1 });
  await testTemplate(w.app, String(c.payload.templateId), w.owner.id);
  const expired = cliStatusOf(w.app, getSource(w.app, w.s.id), env)!;
  assert.equal(expired.loginNeeded, true); assert.equal(expired.loginCommand, "az login");
  w.fixture();
  assert.equal((await testTemplate(w.app, String(c.payload.templateId), w.owner.id)).ok, true);
  assert.equal(cliStatusOf(w.app, getSource(w.app, w.s.id), env)!.loginNeeded, false);
  unlinkSync(w.exe);
  assert.equal(cliStatusOf(w.app, getSource(w.app, w.s.id), env)!.state, "missing", "읽기 전에 CLI 없음을 보인다");
});
test("ORB-144 reject: permission denied is not a login or key problem - permission code, no login guidance (Codex r2·delta4)", async () => {
  const w = await templateWorld(); const c = w.propose(); w.apply(c);
  w.fixture({ stderr: "An error occurred (AccessDeniedException) when calling the FilterLogEvents operation: fake-private-arn is not authorized to perform: logs:FilterLogEvents", exitCode: 254 });
  const r = await testTemplate(w.app, String(c.payload.templateId), w.owner.id); failed(r, "credentials", /권한/);
  assert.equal(r.steps[1]!.code, "permission"); assert.equal(r.steps[1]!.reason, CLI_TEXT.permission);
  assert.equal(JSON.stringify(r).includes("fake-private-arn"), false);
  const st = cliStatusOf(w.app, getSource(w.app, w.s.id), childEnv(w.app.env))!;
  assert.equal(st.loginNeeded, false); assert.equal(st.keysRejected, false, "a permission problem is not a key problem");
});
test("ORB-144: login guidance follows the newest test of any live version, not only the enabled one (Codex r2)", async () => {
  const w = await templateWorld(); const c1 = w.propose(); w.apply(c1);
  const t1 = String(c1.payload.templateId);
  assert.equal((await testTemplate(w.app, t1, w.owner.id)).ok, true); enableTemplate(w.app, t1, w.owner.id);
  const v2 = structuredClone(w.spec); v2.slots.filter.fallback = "FATAL";
  const c2 = w.propose(v2); w.apply(c2); w.fixture({ stderr: "ExpiredToken fake-private-message", exitCode: 1 });
  const r2 = await testTemplate(w.app, String(c2.payload.templateId), w.owner.id); assert.equal(r2.steps[1]!.code, "login");
  assert.equal(getTemplate(w.app, t1).status, "enabled");
  const st = cliStatusOf(w.app, getSource(w.app, w.s.id), childEnv(w.app.env))!;
  assert.equal(st.loginNeeded, true); assert.ok(st.loginCommand);
});
test("ORB-144 reject: a missing python module after start is cli-missing with install guidance (Codex delta)", async () => {
  const w = await templateWorld("azure"); const c = w.propose(); w.apply(c);
  w.fixture({ stderr: "ModuleNotFoundError: No module named 'azure'", exitCode: 1 });
  const r = await testTemplate(w.app, String(c.payload.templateId), w.owner.id); failed(r, "response", /az CLI 필요/);
  assert.equal(r.steps[2]!.code, "cli-missing"); assert.equal(r.steps[2]!.reason, CLI_TEXT.missing("az"));
  // The source card follows file detection for a file entry; python -m entries use this run as evidence (cli-guide tests).
});
test("ORB-144: a failing test of another version with a different program does not mark the enabled program missing (Codex delta)", async () => {
  const w = await templateWorld(); const c1 = w.propose(); w.apply(c1); const t1 = String(c1.payload.templateId);
  assert.equal((await testTemplate(w.app, t1, w.owner.id)).ok, true); enableTemplate(w.app, t1, w.owner.id);
  const v2 = structuredClone(w.spec); v2.program.exe = join(w.app.home, "missing-dir", "aws.exe");
  const c2 = w.propose(v2); w.apply(c2);
  const r2 = await testTemplate(w.app, String(c2.payload.templateId), w.owner.id); assert.equal(r2.steps[0]!.code, "cli-missing");
  const st = cliStatusOf(w.app, getSource(w.app, w.s.id), childEnv(w.app.env))!;
  assert.equal(st.state, "found"); assert.equal(st.path?.toLowerCase(), w.exe.toLowerCase());
});
// ORB-144 evidence rules as plain data (Codex delta3·4·5·7) — runs are recorded with the real recordRun, in order.
const T = (sec: number) => `2026-11-07T00:00:${String(sec).padStart(2, "0")}.000Z`;
const ran = (sec: number, outcome: RunOutcome, templateId: string | null = "v1"): CliRun => ({ at: T(sec), templateId, outcome });
const src = (...runs: CliRun[]) => { const s: { lastAuth?: CliRun | null; programRuns?: Record<string, CliRun> } = {}; for (const r of runs) recordRun(s as never, r); return s; };
const v = (id: string) => ({ id });
test("ORB-144 evidence: an older version's read failure never marks the newly enabled version's program (Codex delta3)", () => {
  const e = cliEvidence(src(ran(1, "ran", "v2"), ran(2, "missing", "v1")), v("v2"));
  assert.equal(e.programMissing, false); assert.equal(e.programRan, true);
  assert.equal(cliEvidence(src(ran(1, "ran", "v2"), ran(2, "missing", "v2")), v("v2")).programMissing, true, "the same version's newer read counts");
});
test("ORB-144 evidence: a run that says nothing about authentication never clears an earlier login failure (Codex delta3)", () => {
  // The CLI went missing after the login failure: the login failure stays for after the reinstall.
  const gone = cliEvidence(src(ran(3, "login"), ran(5, "missing")), v("v1"));
  assert.equal(gone.lastProblem, "login"); assert.equal(gone.programMissing, true);
  assert.equal(cliEvidence(src(ran(3, "login"), ran(9, "ran", "v3")), v("v1")).lastProblem, null, "a newer run of any version that authenticated clears it");
});
test("ORB-144 evidence: a run that passed authentication and then failed clears login and missing guidance (Codex delta4)", () => {
  assert.equal(cliEvidence(src(ran(1, "login"), ran(5, "ran")), v("v1")).lastProblem, null);
  // Azure: the module was missing, then a read was refused by IAM — authenticated, and the module ran.
  const denied = cliEvidence(src(ran(0, "missing"), ran(5, "permission")), v("v1"));
  assert.equal(denied.lastProblem, null); assert.equal(denied.programMissing, false); assert.equal(denied.programRan, true);
});
test("ORB-144 evidence: another version's success never erases this version's missing program (Codex delta7)", () => {
  const s = src(ran(0, "ran", "v1"), ran(5, "missing", "v1"), ran(9, "ran", "v2"));
  const e = cliEvidence(s, v("v1"));
  assert.equal(e.programMissing, true); assert.equal(e.programRan, false);
  assert.equal(e.lastProblem, null, "authentication is shared by every version of the source");
  assert.equal(cliEvidence(s, v("v2")).programRan, true);
  // Bounded: only the ten newest versions keep evidence.
  const many = src(...Array.from({ length: 12 }, (_, i) => ran(i, "ran", `x${i}`)));
  assert.equal(Object.keys(many.programRuns ?? {}).length, 10); assert.equal(many.programRuns?.x0, undefined);
});
test("ORB-144 reject: re-testing the same version with a failure that says nothing about authentication keeps the login guidance (Codex delta5)", async () => {
  const w = await templateWorld(); const c = w.propose(); w.apply(c); const t = String(c.payload.templateId);
  const loginNeeded = () => cliStatusOf(w.app, getSource(w.app, w.s.id), childEnv(w.app.env))!.loginNeeded;
  w.fixture({ stderr: "An error occurred (ExpiredToken) when calling the FilterLogEvents operation", exitCode: 255 });
  const expired = await testTemplate(w.app, t, w.owner.id); failed(expired, "credentials", /로그인/);
  assert.equal(expired.outcome, "login"); assert.equal(loginNeeded(), true);
  w.fixture({ stderr: "Could not connect to the endpoint URL", exitCode: 255 });
  const unknown = await testTemplate(w.app, t, w.owner.id); failed(unknown, "response", /종료 코드 255/);
  assert.equal(unknown.outcome, null); assert.equal(getTemplate(w.app, t).test?.outcome, null, "the version's report was replaced");
  assert.equal(loginNeeded(), true, "the replaced report must not erase the login evidence");
  w.fixture();
  assert.equal((await testTemplate(w.app, t, w.owner.id)).ok, true); assert.equal(loginNeeded(), false);
});
test("ORB-144 reject: ESTOP arriving right after the CLI answered still records what the run revealed (Codex delta5)", async () => {
  const w = await templateWorld(); const c = w.propose(); w.apply(c); const t = String(c.payload.templateId);
  assert.equal((await testTemplate(w.app, t, w.owner.id)).ok, true); enableTemplate(w.app, t, w.owner.id);
  const loginNeeded = () => cliStatusOf(w.app, getSource(w.app, w.s.id), childEnv(w.app.env))!.loginNeeded;
  w.fixture({ stderr: "An error occurred (ExpiredToken) when calling the FilterLogEvents operation", exitCode: 255 });
  assert.equal((await readSource(w.app, w.s.id)).problemCode, "login"); assert.equal(loginNeeded(), true);
  // The person logged in again; the CLI answers with exit 0, and ESTOP turns on before Orbit looks at the answer.
  const stdout = JSON.stringify({ events: [] });
  injectTool(w.app, async () => { setEstop(w.app, { on: true, by: "test" }); return { started: true, exitCode: 0, stdout, stderr: "", timedOut: false, truncated: false, bytes: Buffer.from(stdout) }; });
  try {
    const stopped = await readSource(w.app, w.s.id);
    assert.equal(stopped.status, "stopped", "모두 멈춤은 못 읽음이 아니라 멈춤(ORB-259)"); assert.equal(stopped.problem, "모두 멈춤 중이에요. 하트비트에서 풀 수 있어요.");
    assert.equal(stopped.lastAuth?.outcome, "ran"); assert.equal(loginNeeded(), false);
  } finally { setEstop(w.app, { on: false, by: "test" }); }
});
test("ORB-144 evidence: a failure with an unknown cause never proves a python module is installed (Codex delta6)", () => {
  // The module was missing at :00 (recorded on the source); the same version then timed out at :05 (no outcome, report replaced).
  const e = cliEvidence(src(ran(0, "missing")), v("v1"));
  assert.equal(e.programMissing, true); assert.equal(e.programRan, false);
});
test("ORB-144 reject: a timeout after a missing module records nothing, and a later page's login failure that meets an ESTOP stays a login failure (Codex delta6)", async () => {
  const w = await templateWorld("azure"); const c = w.propose(); w.apply(c); const t = String(c.payload.templateId);
  w.fixture({ stderr: "ModuleNotFoundError: No module named 'azure'", exitCode: 1 });
  assert.equal((await testTemplate(w.app, t, w.owner.id)).outcome, "missing");
  injectTool(w.app, async () => ({ started: true, exitCode: "unknown", stdout: "", stderr: "", timedOut: true, truncated: false, bytes: Buffer.alloc(0) }));
  const timedOut = await testTemplate(w.app, t, w.owner.id); failed(timedOut, "response", /시간 상한/);
  assert.equal(timedOut.outcome, null); assert.equal(getSource(w.app, w.s.id).programRuns?.[t]?.outcome, "missing", "the timeout must not overwrite the missing module");
  // AWS get-log-events: page 1 answers, page 2 says the login expired while ESTOP turns on.
  const a = await templateWorld(); a.spec.args[1] = "get-log-events"; a.spec.args.splice(-2); delete a.spec.slots.filter;
  a.spec.args.push("--start-from-head"); a.spec.parse.next = "nextForwardToken";
  const ca = a.propose(); a.apply(ca); let calls = 0;
  injectTool(a.app, async () => {
    calls++;
    if (calls === 1) { const stdout = JSON.stringify({ events: [], nextForwardToken: "opaque-forward-1" }); return { started: true, exitCode: 0, stdout, stderr: "", timedOut: false, truncated: false, bytes: Buffer.from(stdout) }; }
    setEstop(a.app, { on: true, by: "test" });
    return { started: true, exitCode: 255, stdout: "", stderr: "An error occurred (ExpiredToken) when calling the GetLogEvents operation", timedOut: false, truncated: false, bytes: Buffer.alloc(0) };
  });
  try {
    const r = await testTemplate(a.app, String(ca.payload.templateId), a.owner.id);
    assert.equal(calls, 2); assert.equal(r.ok, false); assert.equal(r.outcome, "login");
    assert.equal(getSource(a.app, a.s.id).lastAuth?.outcome, "login");
    assert.equal(cliStatusOf(a.app, getSource(a.app, a.s.id), childEnv(a.app.env))!.loginNeeded, true);
  } finally { setEstop(a.app, { on: false, by: "test" }); }
});
test("ORB-259 reject: ESTOP arriving with AWS page 2 makes the read 'stopped', not unreadable, with no unreadable notice (Codex r1)", async () => {
  const w = await templateWorld(); w.spec.args[1] = "get-log-events"; w.spec.args.splice(-2); delete w.spec.slots.filter;
  w.spec.args.push("--start-from-head"); w.spec.parse.next = "nextForwardToken";
  const c = w.propose(); w.apply(c); const t = String(c.payload.templateId);
  const page = () => { const stdout = JSON.stringify({ events: [], nextForwardToken: "opaque-forward-1" }); return { started: true, exitCode: 0, stdout, stderr: "", timedOut: false, truncated: false, bytes: Buffer.from(stdout) }; };
  injectTool(w.app, async () => page());
  assert.equal((await testTemplate(w.app, t, w.owner.id)).ok, true); enableTemplate(w.app, t, w.owner.id);
  let calls = 0;
  injectTool(w.app, async () => { if (++calls === 2) setEstop(w.app, { on: true, by: "test" }); return page(); });
  try {
    const r = await readSource(w.app, w.s.id);
    assert.equal(calls, 2);
    assert.equal(r.status, "stopped"); assert.equal(r.problem, "모두 멈춤 중이에요. 하트비트에서 풀 수 있어요.");
    assert.equal(listNotifications(w.app).filter((n) => n.kind === "observe.unreadable").length, 0);
  } finally { setEstop(w.app, { on: false, by: "test" }); }
});
test("ORB-144 reject: page 1 answered and page 2 timed out - the read still proves the login works (Codex delta7)", async () => {
  const w = await templateWorld(); w.spec.args[1] = "get-log-events"; w.spec.args.splice(-2); delete w.spec.slots.filter;
  w.spec.args.push("--start-from-head"); w.spec.parse.next = "nextForwardToken";
  const c = w.propose(); w.apply(c); const t = String(c.payload.templateId);
  const page = (calls: number) => { const stdout = JSON.stringify({ events: [], nextForwardToken: "opaque-forward-1" }); return { started: true, exitCode: 0, stdout, stderr: "", timedOut: false, truncated: false, bytes: Buffer.from(stdout), calls }; };
  injectTool(w.app, async () => page(0));
  assert.equal((await testTemplate(w.app, t, w.owner.id)).ok, true); enableTemplate(w.app, t, w.owner.id);
  const loginNeeded = () => cliStatusOf(w.app, getSource(w.app, w.s.id), childEnv(w.app.env))!.loginNeeded;
  injectTool(w.app, async () => ({ started: true, exitCode: 255, stdout: "", stderr: "An error occurred (ExpiredToken) when calling the GetLogEvents operation", timedOut: false, truncated: false, bytes: Buffer.alloc(0) }));
  assert.equal((await readSource(w.app, w.s.id)).problemCode, "login"); assert.equal(loginNeeded(), true);
  let calls = 0;
  injectTool(w.app, async () => (++calls === 1 ? page(calls) : { started: true, exitCode: "unknown", stdout: "", stderr: "", timedOut: true, truncated: false, bytes: Buffer.alloc(0) }));
  const r = await readSource(w.app, w.s.id);
  assert.equal(calls, 2); assert.equal(r.status, "unreadable"); assert.equal(r.lastAuth?.outcome, "ran"); assert.equal(loginNeeded(), false);
});
test("ORB-144 reject: a template run with expired AWS env keys asks for the keys, not `aws login` (Codex delta8)", async () => {
  const w = await templateWorld(); const c = w.propose(); w.apply(c);
  w.app.env = { ...w.app.env, AWS_ACCESS_KEY_ID: "AKIAFAKEENVKEY000002", AWS_SECRET_ACCESS_KEY: "fake-env-secret-value-2144" };
  w.fixture({ stderr: "An error occurred (ExpiredToken) when calling the FilterLogEvents operation", exitCode: 255 });
  const r = await testTemplate(w.app, String(c.payload.templateId), w.owner.id); failed(r, "credentials", /환경변수/);
  assert.equal(r.steps[1]!.code, "keys"); assert.equal(r.steps[1]!.reason, CLI_TEXT.envKeys);
  const st = cliStatusOf(w.app, getSource(w.app, w.s.id), childEnv(w.app.env))!;
  assert.equal(st.state, "found"); assert.equal(st.loginNeeded, false);
  assert.equal(st.keysRejected, true, "the card keeps the env-key notice (Codex delta9)"); assert.equal(st.message, CLI_TEXT.envKeys);
});
test("ORB-144 reject: a template run with an expired AWS SSO token asks for `aws sso login` (Codex delta10)", async () => {
  const w = await templateWorld(); const c = w.propose(); w.apply(c);
  w.fixture({ stderr: "Error when retrieving token from sso: Token has expired and refresh failed", exitCode: 255 });
  const r = await testTemplate(w.app, String(c.payload.templateId), w.owner.id); failed(r, "credentials", /SSO/);
  assert.equal(r.steps[1]!.code, "sso"); assert.equal(r.steps[1]!.reason, CLI_TEXT.sso);
  const st = cliStatusOf(w.app, getSource(w.app, w.s.id), childEnv(w.app.env))!;
  assert.equal(st.loginNeeded, true); assert.equal(st.loginCommand, "aws sso login");
});
