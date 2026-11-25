// ORB-292 - 관측이 막혔을 때 진짜 이유: 넣은 ssh 경로 없음(H-17)·AWS 프로필 없음(S52), 지문 확인 전에는 정기 읽기를 돌리지 않음(S50).
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test, { after } from "node:test";
import { createBudget } from "../../src/budget/budget.ts";
import { main } from "../../src/cli/main.ts";
import { run } from "../../src/core/db.ts";
import { listNotifications } from "../../src/notify/notify.ts";
import { createAgent } from "../../src/org/agents.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { childEnv } from "../../src/runner/secrets.ts";
import { runArgv } from "../../src/runner/proc.ts";
import { addSource, confirmHost, getSource, injectTool, nextReadAt, observeTick, readSource, saveSource, scanHost, SSH_PATH_MISSING, type Tool } from "../../src/observe/index.ts";
import { profileMissing } from "../../src/observe/cli-guide.ts";
import { createMemoryVault } from "../../src/vault/index.ts";
import { cleanup, client, diskApp, login, memApp, serve } from "../web/helpers.ts";
import { tmp } from "../runner/helpers.ts";
import { listRuns } from "../../src/org/runs.ts";

after(cleanup);
const shim = fileURLToPath(new URL("./fake-tool.mjs", import.meta.url));
let seq = 0;

/** 가짜 도구 - 기본은 fake-tool.mjs, special 이 답하면 그 결과(띄우지 못함·정해진 stderr). */
function world(special: (tool: string) => Awaited<ReturnType<Tool>> | null = () => null, app = memApp({ vault: createMemoryVault() })) {
  app.env = { ...childEnv(process.env), HOME: app.home, USERPROFILE: app.home };
  const owner = addPerson(app, { name: "주인" }, "test");
  const project = createProject(app, { name: `orb292-${++seq}` }, "test");
  const lead = createAgent(app, { name: `lead-${seq}`, role: "lead", projectId: project.id }, "test");
  const ops = createAgent(app, { name: `ops-${seq}`, role: "ops", projectId: project.id, reportsTo: lead.id }, "test");
  createBudget(app, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
  const config = join(app.home, "fake-config.json"); const record = join(app.home, "fake-record.jsonl");
  writeFileSync(config, JSON.stringify({ stdout: `${app.now().toISOString()} INFO fine\n` }));
  const tool: Tool = async (cli, args, o) => special(cli) ?? runArgv(process.execPath, [shim, cli, ...args], { ...o, env: { ...o.env, ORBIT_FAKE_CONFIG: config, ORBIT_FAKE_RECORD: record } });
  injectTool(app, tool);
  // These fixtures cover SSH setup/log scheduling, independently of numeric sampling.
  const ssh = (extra: Record<string, unknown> = {}) => addSource(app, { projectId: project.id, agentId: ops.id, name: `서버-${seq}`, metrics: { enabled: false, cpuPercent: 90, memoryPercent: 90, diskPercent: 90, durationMinutes: 5 }, connection: { kind: "ssh", target: { host: "example.internal", port: 22, user: "operator", auth: { kind: "agent" } }, log: { kind: "docker-logs", container: "app", since: "2026-10-20T00:00:00Z" }, ...extra } }, owner.id);
  const confirm = async (id: string) => { await scanHost(app, id, owner.id); return confirmHost(app, id, getSource(app, id).pendingHost!.fingerprint, owner.id); };
  return { app, owner, project, ops, ssh, confirm };
}
const notStarted = { started: false, exitCode: "unknown" as const, stdout: "", stderr: "", timedOut: false, truncated: false, bytes: Buffer.alloc(0) };

test("ORB-292 H-17 넣은 SSH 실행 파일을 띄우지 못하면 '경로를 찾지 못했어요' - 'ssh CLI 필요'(설치 문제)로 읽히지 않는다", async () => {
  const path = "/nonexistent/orb292/ssh";
  const w = world((cli) => (cli === path ? notStarted : null));
  await assert.rejects(w.ssh({ sshPath: path }), /SSH 실행 파일/);
  // 예전 버전에서 저장한 경로도 읽을 때는 계속 같은 안내를 낸다.
  const s = await w.ssh();
  if (s.connection.kind !== "ssh") throw Error("fixture");
  s.connection.sshPath = path; saveSource(w.app, s);
  await w.confirm(s.id);
  const r = await readSource(w.app, s.id);
  assert.equal(r.status, "unreadable");
  assert.equal(r.problem, SSH_PATH_MISSING);
  assert.doesNotMatch(r.problem ?? "", /CLI 필요/);
  // 경로를 넣지 않았는데 이 PC 에 ssh 가 없으면 지금처럼 설치 안내
  const v = world((cli) => (cli === "ssh" ? notStarted : null));
  const t = await v.ssh();
  await v.confirm(t.id);
  assert.match((await readSource(v.app, t.id)).problem ?? "", /ssh CLI 필요/);
});

const profiles = {
  "public profile": "prod-readonly",
  "AWS SSO profile": "AdministratorAccess-123456789012",
  "43-char base64url": "aB7dEf9GhJkLmN2pQr4s_Tu8VxY0z-Ab2Cd3Ef4Gh5J",
  "32-char base64url": "mV6pQL7ce4-KBs3yX20_r8aN9zTh5UjW",
  "32-char hex": "013a86bef935d074c2e8f561ba907c43",
  "long profile name": "prod-readonly-west-team-analytics",
  "access key ID": "AKIA" + "A1".repeat(8),
  "session access key ID": "ASIA" + "B2".repeat(8),
  "secret key shape": "w91SdYx8J04zNA4ptKUi8Mc7dvrALNuxwZqba4Jy",
  "overlong opaque value": "a0B9cD".repeat(11),
  "known value": "known-fixture-profile",
};
for (const [label, name] of Object.entries(profiles)) test(`FX15a-4 ORB-292 S52 missing AWS profile guidance (${label})`, async () => {
  const visible = label === "public profile" || label === "AWS SSO profile";
  const creatable = visible || label.endsWith("base64url") || label === "32-char hex" || label === "long profile name";
  const stderr = `\nThe config profile (${name}) could not be found\n`;
  const app = diskApp(tmp("orb292-profile-"));
  const w = world((cli) => (cli === "aws" ? { started: true, exitCode: 255, stdout: "", stderr, timedOut: false, truncated: false, bytes: Buffer.alloc(0) } : null), app);
  w.app.env.ORB_FIXTURE_TOKEN = profiles["known value"];
  const input = { projectId: w.project.id, agentId: w.ops.id, name: "cw", connection: { kind: "cloudwatch", region: "ap-northeast-2", group: "/fake/app", pattern: "", auth: { kind: "profile", name } } };
  const ws = await serve(w.app);
  const api = client(ws, await login(w.app, ws, w.owner.id));
  const created = await api.post("/api/observe/sources", input);
  assert.equal(created.status, creatable ? 200 : 400);
  assert.equal(created.text.includes(name), visible);
  const hidden = /프로필 이름이 비밀처럼 보여 숨겼어요.*소스를 다시 만들어/;
  let s;
  if (creatable) {
    s = getSource(w.app, (created.json as { id: string }).id);
    assert.deepEqual(s.connection.kind === "cloudwatch" && s.connection.auth, { kind: "profile", name });
    if (!visible) assert.match(created.text, hidden);
  } else {
    s = await addSource(w.app, { ...input, connection: { ...input.connection, auth: { kind: "profile", name: "prod-readonly" } } }, w.owner.id);
    run(w.app.db, "UPDATE observe_sources SET data = json_set(data, '$.connection.auth.name', ?) WHERE id = ?", name, s.id);
  }
  const r = await readSource(w.app, s.id);
  assert.equal(r.status, "unreadable");
  assert.match(r.problem ?? "", /AWS 프로필을 찾지 못했어요/);
  assert.ok(!r.problem?.includes(name));
  assert.doesNotMatch(r.problem ?? "", /종료 코드 255/);
  assert.equal(JSON.stringify(r).includes("could not be found"), false, "stderr 원문을 남겼다");
  assert.equal(profileMissing("An error occurred (AccessDeniedException)"), false);
  for (const action of ["probe", "connect"]) {
    const checked = await api.post(`/api/observe/sources/${s.id}/${action}`, {});
    assert.equal(checked.status, 200);
    const reply = checked.json as typeof s;
    assert.match(reply.problem ?? "", /AWS 프로필을 찾지 못했어요/);
    if (!visible) assert.match(reply.problem ?? "", hidden);
    assert.deepEqual(reply.connection.kind === "cloudwatch" && reply.connection.auth, { kind: "profile", name: visible ? name : "" });
    assert.equal(checked.text.includes(name), visible);
  }
  const list = await api.get("/api/observe/sources");
  assert.equal(list.status, 200);
  const [listed] = (list.json as { sources: (typeof s & { cli: { loginCommand: string | null } })[] }).sources;
  assert.equal(listed?.cli.loginCommand, visible ? `aws login --profile ${name}` : null);
  assert.equal(list.text.includes(name), visible);
  if (visible) assert.ok(listed?.problem?.includes(name));
  else assert.match(listed?.problem ?? "", hidden);
  const output: string[] = [];
  assert.equal(await main(["observe", "source", "list"], { cwd: w.app.home, env: { ...w.app.env, ORBIT_HOME: w.app.home }, out: text => output.push(text), err: text => output.push(text) }), 0);
  assert.equal(output.join("").includes(name), visible);
  if (!visible) assert.match(output.join(""), /프로필 이름이 비밀처럼 보여 숨겼어요/);
  const alerts = listNotifications(w.app).filter(n => n.kind === "observe.unreadable");
  assert.ok(alerts.length > 0);
  assert.ok(!JSON.stringify([alerts, listRuns(w.app)]).includes(name));
});

test("ORB-292 S50 지문 확인 전 ssh 소스는 정기 읽기·다음 읽기 시각에서 빠지고 '못 읽음' 알림을 남기지 않는다 - 확인하면 다음 틱부터 읽는다", async () => {
  const w = world();
  const s = await w.ssh();
  assert.equal(nextReadAt(w.app, getSource(w.app, s.id)), null);
  const ticked = await observeTick(w.app);
  assert.equal(ticked.some((x) => x.id === s.id), false, "지문 확인 전에 정기 읽기를 돌렸다");
  assert.equal(getSource(w.app, s.id).status, "new");
  assert.equal(listNotifications(w.app).filter((n) => n.kind === "observe.unreadable").length, 0, "거짓 '못 읽음' 알림");
  await w.confirm(s.id);
  assert.notEqual(nextReadAt(w.app, getSource(w.app, s.id)), null);
  const after = await observeTick(w.app);
  assert.equal(after.find((x) => x.id === s.id)?.status, "ok");
});
