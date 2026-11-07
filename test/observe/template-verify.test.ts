import assert from "node:assert/strict";
import { after, test } from "node:test";
import { existsSync, linkSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { all } from "../../src/core/db.ts";
import { getTemplate, saveSource, setSourceSecret } from "../../src/observe/store.ts";
import { testTemplate } from "../../src/observe/template-verify.ts";
import { injectTool } from "../../src/observe/transport.ts";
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
  assert.equal(checkTemplate(w.spec).ok, false); assert.throws(() => w.propose(), /명령 틀 거절/);
  assert.equal(parseOutput(w.spec, JSON.stringify({ events: [{ id: "fake", timestamp: 1, message: "ERROR fake" }] })).length, 1);
  assert.equal(w.calls().length, 0);
});
test("D3 missing executable fails CLI; every later step skipped", async () => {
  const w = await templateWorld(); const c = w.propose(); w.apply(c); unlinkSync(w.exe);
  failed(await testTemplate(w.app, String(c.payload.templateId), w.owner.id), "cli", /CLI 실행 파일/); assert.equal(w.calls().length, 0);
});
test("D3 missing vault field fails credentials without a child", async () => {
  const w = await templateWorld("aws", "keys"); const c = w.propose(); w.apply(c);
  failed(await testTemplate(w.app, String(c.payload.templateId), w.owner.id), "credentials", /access-id/); assert.equal(w.calls().length, 0);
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
});
test("D3 nonzero exit is response failure", async () => {
  const w = await templateWorld(); const c = w.propose(); w.apply(c); w.fixture({ stderr: "fake-private-remote-stderr", exitCode: 2 });
  failed(await testTemplate(w.app, String(c.payload.templateId), w.owner.id), "response", /종료 코드 2/);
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
  failed(await testTemplate(w.app, String(c.payload.templateId), w.owner.id), "cli", /python 진입 파일/); assert.equal(w.calls().length, 0);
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
