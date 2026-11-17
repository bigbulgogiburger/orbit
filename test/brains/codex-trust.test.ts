// ORB-96: 가짜 Codex가 임시 설정 사본에 trust를 쓰는 실제 자식 프로세스 대조.
import assert from "node:assert/strict";
import fs from "node:fs";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import fsPromises from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join, resolve } from "node:path";
import { after, test } from "node:test";
import { mustHold, runBrain } from "../../src/brains/index.ts";
import { codexTrustNotice, codexTrustProjects, codexTrustSnapshot, watchCodexTrust } from "../../src/brains/codex-trust.ts";
import { doctorReport } from "../../src/cli/doctor.ts";
import { ensureAudit } from "../../src/core/audit.ts";
import { listNotifications } from "../../src/notify/notify.ts";
import { endRun, getRun, startRun } from "../../src/org/runs.ts";
import { cleanupDirs, memApp, profile, tmpDir } from "./helpers.ts";

after(cleanupDirs);

function fixture(write = true) {
  const home = tmpDir("orbit-trust-");
  const cwd = join(home, "repo");
  mkdirSync(join(cwd, ".git"), { recursive: true });
  const config = join(home, "config.toml");
  writeFileSync(config, "model = 'keep-model'\n[windows]\nsandbox = 'elevated'\n");
  const script = join(home, "fake.mjs");
  writeFileSync(script, `import {appendFileSync} from 'node:fs';
const a=process.argv.slice(2);
if(a.includes('--version')) console.log('codex-cli 0.162.1');
else if(a.includes('login') && a.includes('status')) console.log('Logged in using ChatGPT');
else if(a.includes('features')) console.log('apps stable false');
else if(a.includes('mcp')) console.log('[]');
else {
 if(${write}) appendFileSync(${JSON.stringify(config)}, ${JSON.stringify(`\n[projects.'${cwd}']\ntrust_level = "trusted"\n`)});
 console.log(JSON.stringify({type:'thread.started',thread_id:'trust-fixture'}));
 console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:1,output_tokens:1}}));
}
`);
  const cli = join(home, process.platform === "win32" ? "codex.cmd" : "codex");
  writeFileSync(cli, process.platform === "win32" ? `@"${process.execPath}" "${script}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
  chmodSync(cli, 0o755);
  const env = { ...process.env, CODEX_HOME: home };
  const app = memApp(env);
  const p = profile({ name: `trust-${home}`, kind: "codex", cli, permission: "workspace-write", envAllow: ["CODEX_HOME"] });
  return { home, cwd, config, app, p, env };
}

test("Codex 실행 중 생긴 해당 저장소 trust를 알림과 run에 남기고 설정은 되돌리지 않는다", async () => {
  const f = fixture();
  const r = startRun(f.app, { kind: "delegate" });
  try {
    const result = await runBrain(f.app, f.p, { prompt: "test", cwd: f.cwd, ...{ runId: r.id } });
    assert.equal(result.outcome, "completed");
    endRun(f.app, r.id, { status: "held", outcome: "fixture" });
    const n = listNotifications(f.app).find((x) => x.kind === "codex.trust");
    assert.ok(n, "전역 trust 변경이 알림에 없다");
    assert.match(n.body, /실행 중 모니터링/);
    assert.ok(n.body.toLowerCase().includes(f.cwd.toLowerCase()));
    assert.ok(String(getRun(f.app, r.id).refs.codexTrustNotice).toLowerCase().includes(f.cwd.toLowerCase()));
    assert.match(readFileSync(f.config, "utf8"), /trust_level = "trusted"/);
    assert.match(readFileSync(f.config, "utf8"), /sandbox = 'elevated'/);
  } finally { f.app.db.close(); }
});

test("변경 없는 Codex는 trust 알림을 만들지 않는다", async () => {
  const f = fixture(false);
  const before = readFileSync(f.config, "utf8");
  try {
    const result = await runBrain(f.app, f.p, { prompt: "test", cwd: f.cwd });
    assert.equal(result.outcome, "completed");
    assert.equal(listNotifications(f.app).some((x) => x.kind === "codex.trust"), false);
    assert.equal(readFileSync(f.config, "utf8"), before);
  } finally { f.app.db.close(); }
});

test("doctor는 Orbit 시험 경로로 보이는 기존 trust만 경로와 함께 보여 주고 파일은 읽기만 한다", async () => {
  const f = fixture(false);
  const path = process.platform === "win32" ? "D:\\orbit-uat32\\05r\\repo" : "/orbit-uat32/05r/repo";
  writeFileSync(f.config, `[projects.'${path}']\ntrust_level = 'trusted'\n[projects.'/ordinary/repo']\ntrust_level = 'trusted'\n`);
  const before = readFileSync(f.config, "utf8");
  try {
    const report = await doctorReport(f.app, f.home, f.env);
    const item = report.items.find((x) => x.name === "Codex 저장소 신뢰");
    assert.ok(item, "기존 trust 안내가 없다");
    assert.equal(item.level, "info");
    assert.match(item.detail, /1개/);
    assert.ok(item.detail.includes("orbit-uat32"));
    assert.equal(item.detail.includes("/ordinary/repo"), false);
    assert.equal(readFileSync(f.config, "utf8"), before);
  } finally { f.app.db.close(); }
});

test("worktree는 본 저장소 trust만 보고하며 다른 동시 실행의 경로와 이미 trusted인 경로는 제외한다", async () => {
  const f = fixture(false);
  const wt = join(f.home, "worktrees", "one");
  const gd = join(f.cwd, ".git", "worktrees", "one");
  mkdirSync(wt, { recursive: true }); mkdirSync(gd, { recursive: true });
  writeFileSync(join(wt, ".git"), `gitdir: ${gd}\n`);
  writeFileSync(join(gd, "commondir"), "../..\n");
  try {
    const original = readFileSync(f.config, "utf8");
    const before = codexTrustSnapshot(f.env);
    writeFileSync(f.config, `${original}[projects.'${f.cwd}']\ntrust_level='trusted'\n[projects.'${join(f.home, "unrelated")}']\ntrust_level='trusted'\n`);
    const after = codexTrustSnapshot(f.env);
    const notice = await codexTrustNotice(before, after, wt);
    assert.ok(notice?.toLowerCase().includes(f.cwd.toLowerCase()));
    assert.equal(notice?.includes("unrelated"), false);
    assert.equal(await codexTrustNotice(after, after, wt), null);
    assert.equal(await codexTrustNotice(before, after, join(f.home, "elsewhere")), null);
  } finally { f.app.db.close(); }
});

test("TOML 문자열·주석 속 가짜 projects는 읽지 않고 doctor는 알아본 표만 돌려준다", () => {
  const prefix = process.platform === "win32" ? "D:" : "";
  const rows = codexTrustProjects(`model_instructions = '''
[projects.'/decoy']
trust_level='trusted'
'''
# [projects.'/comment']
[projects."${prefix}/real/repo"] # comment
trust_level = "trusted" # comment
[projects.'${prefix}/not-trusted']
trust_level = 'untrusted'
`);
  assert.equal(rows?.size, 2);
  assert.equal([...rows!.keys()].some((k) => /decoy|comment/.test(k)), false);
  for (const text of ["projects = { '/inline' = { trust_level='trusted' } }", "[projects]\n'/inline'={trust_level='trusted'}", "instructions='''unterminated"])
    assert.equal(codexTrustProjects(text).size, 0, text);
  assert.equal(codexTrustProjects(`[projects.'${prefix}/bad']\ntrust_level='unexpected'`).get(prefix ? "d:\\bad" : "/bad"), "unexpected");
  assert.equal(codexTrustProjects(`[projects."C:\\\\repo\\\\x"]\ntrust_level='trusted'`)?.size, process.platform === "win32" ? 1 : 0);
});

test("실패한 실행도 finally에서 비교하며 설정 해석 실패를 변경 없음으로 숨기지 않는다", async () => {
  const f = fixture(false);
  const notices: string[] = [];
  try {
    await assert.rejects(watchCodexTrust(f.env, f.cwd, async () => {
      writeFileSync(f.config, `[projects.'${f.cwd}']\ntrust_level='trusted'\n`);
      throw new Error("fixture failure");
    }, (n) => notices.push(n)), /fixture failure/);
    assert.equal(notices.length, 1);
    await watchCodexTrust(f.env, f.cwd, async () => { writeFileSync(f.config, "projects = {}\n"); return 1; }, (n) => notices.push(n));
    assert.match(notices[1]!, /확인하지 못했어요/);
  } finally { f.app.db.close(); }
});

test("r1: 감사 INSERT 실패가 completed·mustHold를 바꾸지 않고 고정 로그 한 줄만 남긴다", async (t) => {
  const f = fixture();
  const logs: string[] = [];
  t.mock.method(process.stderr, "write", (chunk: string | Uint8Array) => { logs.push(String(chunk)); return true; });
  ensureAudit(f.app);
  f.app.db.exec("CREATE TRIGGER fail_trust_audit BEFORE INSERT ON audit WHEN NEW.action = 'codex.trust.observed' BEGIN SELECT RAISE(ABORT, 'private fixture error'); END");
  try {
    const result = await runBrain(f.app, f.p, { prompt: "test", cwd: f.cwd });
    assert.equal(result.outcome, "completed");
    assert.equal(mustHold(result), false);
    assert.equal(result.providerStopped, true);
    assert.equal(logs.filter((line) => line.includes("Codex")).length, 1);
    assert.equal(logs.join("").includes("private fixture error"), false);
  } finally { f.app.db.close(); }
});

test("r1: 모니터링 콜백 실패가 원래 반환 객체·실행 예외를 덮지 않는다", async (t) => {
  const f = fixture(false);
  t.mock.method(process.stderr, "write", () => true);
  const original = { outcome: "completed", id: 1 };
  const failure = new Error("original execution error");
  let callbacks = 0;
  const callback = () => { callbacks++; throw new Error("observer error"); };
  const execute = async () => { writeFileSync(f.config, "projects={}\n"); return original; };
  try {
    assert.equal(await watchCodexTrust(f.env, f.cwd, execute, callback), original);
    writeFileSync(f.config, "model='reset'\n");
    await assert.rejects(watchCodexTrust(f.env, f.cwd, async () => { await execute(); throw failure; }, callback), (error) => error === failure);
    t.mock.method(process.stderr, "write", () => { throw new Error("log error"); });
    writeFileSync(f.config, "model='reset'\n");
    assert.equal(await watchCodexTrust(f.env, f.cwd, execute, callback), original);
    assert.equal(callbacks, 3);
  } finally { f.app.db.close(); }
});

test("r1: 58,000항목·4MiB 미만에서도 0ms 타이머가 돌며 프로젝트별 동기 realpath를 호출하지 않는다", async () => {
  const f = fixture(false);
  const text = Array.from({ length: 58000 }, (_, i) => `[projects.'D:/orb96-large/repo-${String(i).padStart(5, "0")}']\ntrust_level='trusted'\n`).join("");
  assert.ok(Buffer.byteLength(text) < 4 * 1024 * 1024);
  writeFileSync(f.config, text);
  const original = fs.realpathSync.native;
  let syncCalls = 0, timerRan = false;
  fs.realpathSync.native = ((p: fs.PathLike) => { syncCalls++; return String(p); }) as typeof original;
  syncBuiltinESMExports();
  const timer = setTimeout(() => { timerRan = true; }, 0);
  try {
    const result = await watchCodexTrust(f.env, f.cwd, async () => ({ timerRan }), () => {});
    assert.equal(result.timerRan, true, "모니터링이 이벤트 루프를 막아 0ms 타이머보다 먼저 실행에 들어갔다");
    assert.equal(syncCalls, 0, "대상 외 프로젝트 경로를 동기 realpath로 정규화했다");
  } finally { clearTimeout(timer); fs.realpathSync.native = original; syncBuiltinESMExports(); f.app.db.close(); }
});

test("r1: 상대·빈 CODEX_HOME은 자식 cwd·기본 홈의 설정을 비교한다", async () => {
  const f = fixture(false);
  try {
    for (const raw of ["relative-codex", ""]) {
      const user = join(f.home, "fixture-user");
      const childHome = raw === "" ? join(user, ".codex") : join(f.cwd, raw);
      mkdirSync(childHome, { recursive: true });
      const config = join(childHome, "config.toml");
      writeFileSync(config, "model='fixture'\n");
      const notices: string[] = [];
      const env = { ...f.env, CODEX_HOME: raw, USERPROFILE: user, HOME: user };
      assert.equal(await watchCodexTrust(env, f.cwd, async () => {
        writeFileSync(config, `model='fixture'\n[projects.'${f.cwd}']\ntrust_level='trusted'\n`); return 42;
      }, (n) => notices.push(n)), 42);
      assert.equal(notices.length, 1, `CODEX_HOME=${JSON.stringify(raw)}`);
      assert.match(notices[0]!, /실행 중 모니터링/);
      assert.ok(notices[0]!.toLowerCase().includes(config.toLowerCase()));
    }
  } finally { f.app.db.close(); }
});

test("r1: 모르는 대상 trust 표현과 TOML 아닌 글을 확인 못 함으로 알린다", async () => {
  const f = fixture(false);
  try {
    for (const text of [`[projects.'${f.cwd}']\ntrust_level.trust='trusted'\n`, "this is not TOML", `projects = { '${f.cwd}' = { trust_level='trusted' } }`]) {
      writeFileSync(f.config, "model='before'\n");
      const notices: string[] = [];
      assert.equal(await watchCodexTrust(f.env, f.cwd, async () => { writeFileSync(f.config, text); return 7; }, (n) => notices.push(n)), 7);
      assert.equal(notices.length, 1, text);
      assert.match(notices[0]!, /확인하지 못했어요|확인 못 함/);
    }
  } finally { f.app.db.close(); }
});

test("r1: 설정 읽기 실패·4MiB 초과와 대상 경로만 있는 모르는 머리도 확인 못 함으로 알린다", async () => {
  const f = fixture(false);
  try {
    const notices: string[] = [];
    for (const text of ["#".repeat(4 * 1024 * 1024 + 1), `[projects.\`${f.cwd}\`]\ntrust_level='trusted'\n`]) {
      writeFileSync(f.config, "model='before'\n");
      assert.equal(await watchCodexTrust(f.env, f.cwd, async () => { writeFileSync(f.config, text); return "completed"; }, (n) => notices.push(n)), "completed");
      assert.match(notices.at(-1)!, /확인하지 못했어요/);
    }
    const blockedHome = join(f.home, "read-error");
    mkdirSync(join(blockedHome, "config.toml"), { recursive: true });
    assert.equal(await watchCodexTrust({ ...f.env, CODEX_HOME: blockedHome }, f.cwd, async () => "completed", (n) => notices.push(n)), "completed");
    assert.equal(notices.length, 3);
    assert.match(notices.at(-1)!, /설정 읽기 실패/);
    writeFileSync(f.config, "model='before'\n");
    await watchCodexTrust(f.env, f.cwd, async () => { writeFileSync(f.config, `note = '${f.cwd}'\n`); }, (n) => notices.push(n));
    assert.equal(notices.length, 4, "대상과 관계없는 일반 설정 변경도 남은 글의 변경이다");
    assert.match(notices.at(-1)!, /알아보지 못한 부분이 바뀌었어요/);
  } finally { f.app.db.close(); }
});

test("r3: 비동기 모니터링 거부를 기다려 원래 결과·예외를 유지하고 unhandledRejection은 0이다", async (t) => {
  const f = fixture(false);
  const logs: string[] = [];
  const rejected: unknown[] = [];
  const listener = (error: unknown) => { rejected.push(error); };
  process.on("unhandledRejection", listener);
  t.mock.method(process.stderr, "write", (chunk: string | Uint8Array) => { logs.push(String(chunk)); return true; });
  const original = { outcome: "completed", providerStopped: true };
  const failure = new Error("original execution failure");
  let observed = 0;
  const callback = async () => {
    await new Promise<void>((done) => setImmediate(done));
    observed++;
    throw new Error("private async observer error");
  };
  const change = () => { writeFileSync(f.config, `[projects.'${f.cwd}']\ntrust_level='trusted'\n`); };
  try {
    assert.equal(await watchCodexTrust(f.env, f.cwd, async () => { change(); return original; }, callback), original);
    assert.equal(observed, 1, "모니터링 콜백 완료를 기다리지 않았다");
    writeFileSync(f.config, "model='reset'\n");
    await assert.rejects(watchCodexTrust(f.env, f.cwd, async () => { change(); throw failure; }, callback), (error) => error === failure);
    assert.equal(observed, 2);
    await new Promise<void>((done) => setImmediate(done));
    assert.equal(rejected.length, 0);
    assert.equal(logs.filter((line) => line.includes("Codex")).length, 2);
    assert.equal(logs.join("").includes("private async observer error"), false);
  } finally { await new Promise<void>((done) => setImmediate(done)); process.off("unhandledRejection", listener); f.app.db.close(); }
});

test("r3: 점·대소문자·구분자·끝 슬래시가 다른 머리도 doctor와 같은 대상이다", async () => {
  const f = fixture(false);
  const parent = join(f.cwd, "..");
  const forms = process.platform === "win32"
    ? [`${parent}\\.\\repo`, `${parent.toUpperCase()}/./REPO/`, f.cwd.replace(/\\/g, "/").toUpperCase() + "/"]
    : [`${parent}/./repo`, f.cwd + "/"];
  try {
    for (const path of forms) {
      writeFileSync(f.config, "model='before'\n");
      const notices: string[] = [];
      const text = `model='before'\n[projects.'${path}']\ntrust_level='trusted'\n`;
      assert.equal(await watchCodexTrust(f.env, f.cwd, async () => { writeFileSync(f.config, text); return 42; }, (n) => notices.push(n)), 42);
      assert.equal(notices.length, 1, path);
      assert.match(notices[0]!, /실행 중 모니터링.*1개/);
      assert.ok(notices[0]!.toLowerCase().includes(f.cwd.toLowerCase()));
      assert.equal(codexTrustProjects(text)?.get(process.platform === "win32" ? f.cwd.toLowerCase() : f.cwd), "trusted");
    }
  } finally { f.app.db.close(); }
});

test("r3: 큰따옴표 머리의 허용된 이스케이프와 작은·큰따옴표 trust 값을 읽는다", async () => {
  const f = fixture(false);
  const quoted = JSON.stringify(f.cwd);
  try {
    for (const level of ["'trusted'", '"trusted"']) {
      writeFileSync(f.config, "model='before'\n");
      const notices: string[] = [];
      const text = `model='before'\n[projects.${quoted}]\ntrust_level=${level}\n`;
      await watchCodexTrust(f.env, f.cwd, async () => { writeFileSync(f.config, text); }, (n) => notices.push(n));
      assert.equal(notices.length, 1);
      assert.match(notices[0]!, /실행 중 모니터링.*1개/);
      assert.equal(codexTrustProjects(text)?.get(process.platform === "win32" ? f.cwd.toLowerCase() : f.cwd), "trusted");
    }
    const path = process.platform === "win32" ? 'D:\\repo\\quoted"name' : '/repo/quoted"name';
    const escaped = codexTrustProjects(`[projects.${JSON.stringify(path)}]\ntrust_level="trusted"`);
    assert.equal(escaped?.size, 1);
    assert.ok([...escaped!.keys()][0]!.includes('quoted"name'));
  } finally { f.app.db.close(); }
});

test("r3: 모르는 projects 표현은 바뀌면 미확인·그대로면 무알림이며 알려진 변경도 숨기지 않는다", async () => {
  const f = fixture(false);
  try {
    for (const shape of ["projects.'elsewhere'.trust_level='trusted'", "projects={elsewhere={trust_level='trusted'}}", "[projects.`elsewhere`]\ntrust_level='trusted'", '["projects".elsewhere]\ntrust_level="trusted"']) {
      const notices: string[] = [];
      writeFileSync(f.config, "model='before'\n");
      await watchCodexTrust(f.env, f.cwd, async () => { writeFileSync(f.config, shape); }, (n) => notices.push(n));
      assert.equal(notices.length, 1, shape);
      assert.match(notices[0]!, /확인하지 못했어요.*알아보지 못한 부분이 바뀌었어요/);
      notices.length = 0;
      await watchCodexTrust(f.env, f.cwd, async () => {}, (n) => notices.push(n));
      assert.equal(notices.length, 0, "전후 같은 모르는 표현");
      await watchCodexTrust(f.env, f.cwd, async () => { writeFileSync(f.config, `model='after'\n${shape}\n`); }, (n) => notices.push(n));
      assert.equal(notices.length, 1, "일반 설정만 바뀌어도 남은 글의 변경을 알린다");
      assert.match(notices[0]!, /알아보지 못한 부분이 바뀌었어요/);
      notices.length = 0;
      await watchCodexTrust(f.env, f.cwd, async () => { writeFileSync(f.config, `model='after'\n${shape}\n[projects.'${f.cwd}']\ntrust_level='trusted'\n`); }, (n) => notices.push(n));
      assert.equal(notices.length, 1, "기존 모르는 표현이 알려진 대상의 변경을 숨겼다");
      assert.match(notices[0]!, /실행 중 모니터링/);
    }
  } finally { f.app.db.close(); }
});

test("r3: 모르는 인라인 표의 다중줄 값도 전후 변경을 잃지 않는다", async () => {
  const f = fixture(false);
  const before = "projects = { elsewhere = { trust_level = '''untrusted''' } }\n";
  const after = "projects = { elsewhere = { trust_level = '''trusted''' } }\n";
  const notices: string[] = [];
  writeFileSync(f.config, before);
  try {
    await watchCodexTrust(f.env, f.cwd, async () => { writeFileSync(f.config, after); }, (n) => notices.push(n));
    assert.equal(notices.length, 1);
    assert.match(notices[0]!, /확인하지 못했어요.*알아보지 못한 부분이 바뀌었어요/);
    notices.length = 0;
    await watchCodexTrust(f.env, f.cwd, async () => {}, (n) => notices.push(n));
    assert.equal(notices.length, 0);
  } finally { f.app.db.close(); }
});

test("r4: 이스케이프한 루트 키는 남은 글이므로 추가되면 미확인 1개다", async () => {
  const f = fixture(false);
  const notices: string[] = [];
  writeFileSync(f.config, "");
  try {
    const text = `["proje\\u0063ts".'${f.cwd}']\ntrust_level='trusted'\n`;
    assert.equal(await watchCodexTrust(f.env, f.cwd, async () => { writeFileSync(f.config, text); return 42; }, (n) => notices.push(n)), 42);
    assert.equal(notices.length, 1);
    assert.match(notices[0]!, /확인하지 못했어요.*알아보지 못한 부분이 바뀌었어요/);
    assert.equal(notices.some((n) => n.includes("실행 중 모니터링")), false);
    assert.equal(codexTrustProjects(text)?.size, 0);
    notices.length = 0;
    await watchCodexTrust(f.env, f.cwd, async () => {}, (n) => notices.push(n));
    assert.equal(notices.length, 0);
  } finally { f.app.db.close(); }
});

test("r4: 드라이브 상대 키를 Orbit cwd로 절대화해 이번 실행에 귀속하지 않는다", async () => {
  const f = fixture(false);
  const relative = process.platform === "win32" ? `${process.cwd()[0]}:Repo` : "D:Repo";
  const child = resolve(relative);
  const notices: string[] = [];
  writeFileSync(f.config, "");
  try {
    const text = `[projects.'${relative}']\ntrust_level='trusted'\n`;
    await watchCodexTrust(f.env, child, async () => { writeFileSync(f.config, text); return "completed"; }, (n) => notices.push(n));
    assert.equal(notices.filter((n) => n.includes("실행 중 모니터링")).length, 0);
    assert.equal(notices.length, 1);
    assert.match(notices[0]!, /확인하지 못했어요.*알아보지 못한 부분이 바뀌었어요/);
    assert.equal(codexTrustProjects(text)?.size, 0);
  } finally { f.app.db.close(); }
});

test("r4: Windows·POSIX 절대 경로를 글자로만 정규화하고 Linux·macOS 대소문자는 구별한다", () => {
  const original = Object.getOwnPropertyDescriptor(process, "platform")!;
  try {
    for (const platform of ["win32", "linux", "darwin"]) {
      Object.defineProperty(process, "platform", { ...original, value: platform });
      const prefix = platform === "win32" ? "D:" : "";
      const rows = codexTrustProjects(`[projects.'${prefix}/Case/Repo']\ntrust_level='trusted'\n`);
      assert.equal(rows?.get(platform === "win32" ? "d:\\case\\repo" : "/Case/Repo"), "trusted");
      assert.equal(rows?.has("/Case/repo"), false, `${platform}: 다른 대소문자의 경로가 같은 대상이다`);
      const other = codexTrustProjects(`[projects.'${prefix}/Case/repo']\ntrust_level='trusted'\n`);
      assert.equal([...rows.keys()][0] === [...other.keys()][0], platform === "win32", `${platform}: 대상 키의 대소문자 구별`);
      const windows = codexTrustProjects("[projects.'D:/Case/./Repo/../Repo/']\ntrust_level='trusted'\n");
      if (platform === "win32") assert.equal(windows.get("d:\\case\\repo"), "trusted");
      else assert.equal(windows.size, 0, "POSIX에서 Windows 경로를 알아보지 않는다");
      const unc = codexTrustProjects("[projects.'\\\\?\\UNC\\server\\share\\Repo\\.\\']\ntrust_level='trusted'\n");
      if (platform === "win32") assert.equal(unc.get("\\\\server\\share\\repo"), "trusted");
      else assert.equal(unc.size, 0);
      const drive = codexTrustProjects("[projects.'\\\\?\\D:\\Repo\\']\ntrust_level='trusted'\n");
      if (platform === "win32") assert.equal(drive.get("d:\\repo"), "trusted");
      else assert.equal(drive.size, 0);
      const posix = codexTrustProjects("[projects.'/Case/./Repo/../Repo/']\ntrust_level='trusted'\n");
      if (platform === "win32") assert.equal(posix.size, 0, "Windows에서 드라이브 없는 루트는 모르는 부분");
      else assert.equal(posix.get("/Case/Repo"), "trusted");
      for (const path of ["D:Repo", "relative/repo", "", "\\root-relative", "\\\\server-only"])
        assert.equal(codexTrustProjects(`[projects.'${path}']\ntrust_level='trusted'`).size, 0, path);
    }
  } finally { Object.defineProperty(process, "platform", original); }
});

test("r4: 표 안의 다른 키·일반 설정·여러 줄 문자열 변화도 대상과 무관하게 미확인이다", async () => {
  const f = fixture(false);
  try {
    for (const tail of ["model='after'", "instructions='''\n[projects.'/decoy']\ntrust_level='trusted'\n'''", "projects={other={trust_level='trusted'}}", "[profiles.other]\nmodel='after'", "[projects.'/other']\ntrust_level='trusted'\nother='after'"]) {
      writeFileSync(f.config, "");
      const notices: string[] = [];
      await watchCodexTrust(f.env, f.cwd, async () => { writeFileSync(f.config, tail); }, (n) => notices.push(n));
      assert.equal(notices.length, 1, tail);
      assert.match(notices[0]!, /확인하지 못했어요.*알아보지 못한 부분이 바뀌었어요/);
      notices.length = 0;
      await watchCodexTrust(f.env, f.cwd, async () => {}, (n) => notices.push(n));
      assert.equal(notices.length, 0, "같은 남은 글은 무알림");
      await watchCodexTrust(f.env, f.cwd, async () => { writeFileSync(f.config, `# comment\n\n${tail}\n# last comment\n`); }, (n) => notices.push(n));
      assert.equal(notices.length, 0, "빈 줄·주석만 줄의 변경은 무알림");
    }
  } finally { f.app.db.close(); }
});

test("r4: doctor는 남은 글을 누출하지 않고 알아본 표의 경로·개수만 표시한다", async () => {
  const f = fixture(false);
  const privateText = "private-doctor-fixture";
  const path = process.platform === "win32" ? "D:\\orbit-uat99\\repo" : "/orbit-uat99/repo";
  const untrusted = path + (process.platform === "win32" ? "\\untrusted-repo" : "/untrusted-repo");
  writeFileSync(f.config, `model='${privateText}'\n["proje\\u0063ts".'/unrecognized']\ntrust_level='trusted'\n[projects.'${path}']\ntrust_level='trusted'\n[projects.'${untrusted}']\ntrust_level='untrusted'\n`);
  const before = readFileSync(f.config, "utf8");
  try {
    assert.equal(codexTrustProjects(before)?.size, 2);
    const item = (await doctorReport(f.app, f.home, f.env)).items.find((x) => x.name === "Codex 저장소 신뢰")!;
    assert.match(item.detail, /알아본 표 기준.*1개/);
    assert.ok(item.detail.includes("orbit-uat99"));
    assert.equal(item.detail.includes(privateText), false);
    assert.equal(item.detail.includes("unrecognized"), false);
    assert.equal(item.detail.includes("untrusted-repo"), false);
    assert.equal(readFileSync(f.config, "utf8"), before);
  } finally { f.app.db.close(); }
});

test("r5: Windows 슬래시 UNC 머리도 실행 대상과 같아 모니터링 1개다", { skip: process.platform !== "win32" }, async (t) => {
  const f = fixture(false);
  const originalStat = fsPromises.stat, originalRealpath = fsPromises.realpath;
  const resolved: string[] = [];
  t.mock.method(fsPromises, "stat", async (path: fs.PathLike) => {
    if (String(path).startsWith("\\\\server\\")) throw Object.assign(new Error("fixture missing git"), { code: "ENOENT" });
    return originalStat(path);
  });
  t.mock.method(fsPromises, "realpath", async (path: fs.PathLike) => {
    if (String(path).startsWith("\\\\server\\")) { resolved.push(String(path)); return String(path); }
    return originalRealpath(path);
  });
  syncBuiltinESMExports();
  try {
    for (const path of ["//server/share/repo", "\\\\server/share\\repo/", "//SERVER\\share/./REPO/"]) {
      writeFileSync(f.config, "");
      const notices: string[] = [];
      const original = { outcome: "completed" };
      assert.equal(await watchCodexTrust(f.env, "\\\\server\\share\\repo", async () => {
        writeFileSync(f.config, `[projects.'${path}']\ntrust_level='trusted'\n`); return original;
      }, (n) => notices.push(n)), original);
      assert.equal(notices.length, 1, path);
      assert.match(notices[0]!, /실행 중 모니터링.*1개/);
      assert.equal(notices[0]!.includes("확인하지 못했어요"), false);
      assert.ok(notices[0]!.includes("\\\\server\\share\\repo"));
    }
    assert.equal(resolved.length, 3, "대상 한 개에만 realpath를 적용했다");
  } finally { t.mock.restoreAll(); syncBuiltinESMExports(); f.app.db.close(); }
});

test("r5: 이스케이프 trust 값은 남은 글로 남겨 미확인 1개다", async () => {
  const f = fixture(false);
  try {
    for (const value of ['"un\\u0074rusted"', '"tru\\U00000073ted"', '"a\\tb"', '"a\\nb"', '"a\\\\b"', '"a\\\"b"']) {
      writeFileSync(f.config, "");
      const notices: string[] = [];
      const text = `[projects.'${f.cwd}']\ntrust_level=${value}\n`;
      await watchCodexTrust(f.env, f.cwd, async () => { writeFileSync(f.config, text); return "completed"; }, (n) => notices.push(n));
      assert.equal(notices.length, 1, value);
      assert.match(notices[0]!, /확인하지 못했어요.*알아보지 못한 부분이 바뀌었어요/);
      assert.equal(codexTrustProjects(text).size, 0);
      notices.length = 0;
      await watchCodexTrust(f.env, f.cwd, async () => {}, (n) => notices.push(n));
      assert.equal(notices.length, 0, "같은 남은 글은 무알림");
    }
  } finally { f.app.db.close(); }
});

test("r5: 알아본 대상 trust는 untrusted 추가·값 변경·제거·빈 값도 모니터링한다", async () => {
  const f = fixture(false);
  const privateValue = "private-trust-value-".repeat(30);
  const text = (value: string | undefined) => value === undefined ? "" : `[projects.'${f.cwd}']\ntrust_level='${value}'\n`;
  const cases: Array<[string | undefined, string | undefined]> = [
    [undefined, "untrusted"], ["trusted", "untrusted"], ["untrusted", undefined],
    ["trusted", undefined], [undefined, ""], [privateValue, "another-value"],
  ];
  try {
    for (const [before, after] of cases) {
      writeFileSync(f.config, text(before));
      const notices: string[] = [];
      assert.equal(await watchCodexTrust(f.env, f.cwd, async () => { writeFileSync(f.config, text(after)); return 42; }, (n) => notices.push(n)), 42);
      assert.equal(notices.length, 1, `${before} -> ${after}`);
      assert.match(notices[0]!, /실행 중 모니터링.*1개/);
      assert.equal(notices[0]!.includes("확인하지 못했어요"), false);
      assert.equal(notices[0]!.includes(privateValue), false);
      notices.length = 0;
      await watchCodexTrust(f.env, f.cwd, async () => {}, (n) => notices.push(n));
      assert.equal(notices.length, 0, "같은 값은 무알림");
    }
  } finally { f.app.db.close(); }
});

test("r5: Windows 드라이브 없는 루트 머리는 남은 글이어서 미확인이다", { skip: process.platform !== "win32" }, async () => {
  const f = fixture(false);
  try {
    for (const path of ["\\foo", "/foo"]) {
      writeFileSync(f.config, "");
      const notices: string[] = [];
      await watchCodexTrust(f.env, f.cwd, async () => { writeFileSync(f.config, `[projects.'${path}']\ntrust_level='trusted'\n`); }, (n) => notices.push(n));
      assert.equal(notices.length, 1);
      assert.match(notices[0]!, /확인하지 못했어요/);
      assert.equal(codexTrustProjects(`[projects.'${path}']\ntrust_level='trusted'`).size, 0);
    }
  } finally { f.app.db.close(); }
});

test("r5: Unicode·제어 문자 이스케이프 머리는 풀지 않고 남은 글로 비교한다", async () => {
  const f = fixture(false);
  const json = JSON.stringify(f.cwd);
  const sameTarget = json.replace(/^"./, `"\\U${f.cwd.charCodeAt(0).toString(16).padStart(8, "0")}`);
  const quotedPaths = [sameTarget, ...["\\u0078", "\\U00000078", "\\t", "\\n"].map((escape) => json.slice(0, -1) + escape + '"')];
  try {
    for (const quoted of quotedPaths) {
      const text = `[projects.${quoted}]\ntrust_level='trusted'\n`;
      writeFileSync(f.config, "");
      const notices: string[] = [];
      await watchCodexTrust(f.env, f.cwd, async () => { writeFileSync(f.config, text); }, (n) => notices.push(n));
      assert.equal(notices.length, 1, quoted);
      assert.match(notices[0]!, /확인하지 못했어요/);
      assert.equal(codexTrustProjects(text).size, 0);
      notices.length = 0;
      await watchCodexTrust(f.env, f.cwd, async () => {}, (n) => notices.push(n));
      assert.equal(notices.length, 0);
    }
  } finally { f.app.db.close(); }
});
