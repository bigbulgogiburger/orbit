// 관측 CLI 안내는 찾기만 한다(ORB-144 결정 1·2·5) — 안내를 만드는 동안 자식 프로세스·네트워크 호출이 0 회이고,
// Orbit 에는 설치 프로그램을 받거나 실행하는 길이 없다. 실제 aws·az·gcloud·사용자 설정은 건드리지 않는다.
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import fs from "node:fs";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { syncBuiltinESMExports } from "node:module";
import { fileURLToPath } from "node:url";
import test, { after } from "node:test";
import { addSource, cliStatusOf, getSource, saveSource, sourcePresence } from "../../src/observe/store.ts";
import { findCli } from "../../src/observe/cli-guide.ts";
import { injectTool } from "../../src/observe/transport.ts";
import { childEnv } from "../../src/runner/secrets.ts";
import { runArgv } from "../../src/runner/proc.ts";
import { call, cleanup, login, serve } from "../web/helpers.ts";
import { withoutPath } from "../helpers/env.ts";

const { templateWorld } = await import(new URL("./fake-cloud-cli.mjs", import.meta.url).href);
after(cleanup);
const SRC = fileURLToPath(new URL("../../src/", import.meta.url));

type Counter = { children: number; fetches: number; restore: () => void };
/** child_process 의 띄우기 함수와 전역 fetch 를 세는 스텁 — ESM 이름 가져오기에도 보이게 syncBuiltinESMExports. */
function countSideEffects(): Counter {
  const names = ["spawn", "spawnSync", "execFile", "execFileSync", "exec", "execSync", "fork"] as const;
  const cp = childProcess as unknown as Record<string, (...a: unknown[]) => unknown>;
  const saved = Object.fromEntries(names.map((n) => [n, cp[n]!]));
  const savedFetch = globalThis.fetch;
  const c: Counter = { children: 0, fetches: 0, restore: () => {
    for (const n of names) cp[n] = saved[n]!;
    syncBuiltinESMExports();
    globalThis.fetch = savedFetch;
  } };
  for (const n of names) cp[n] = (...a: unknown[]) => { c.children++; return saved[n]!(...a); };
  syncBuiltinESMExports();
  globalThis.fetch = (async (...a: Parameters<typeof fetch>) => { c.fetches++; return savedFetch(...a); }) as typeof fetch;
  return c;
}

test("스텁 전제: 세는 스텁이 ESM 이름 가져오기의 spawnSync 도 잡는다", async () => {
  const ns = await import("node:child_process");
  const c = countSideEffects();
  try {
    ns.spawnSync(process.execPath, ["-e", "0"]);
    // src 모듈이 가져온 spawn(proc.ts runArgv)도 같은 스텁을 지난다.
    await runArgv(process.execPath, ["-e", "0"], { cwd: process.cwd(), env: childEnv(process.env), timeoutSec: 20, maxBytes: 1024 });
  } finally { c.restore(); }
  assert.ok(c.children >= 2, `세지 못했다: ${c.children}`);
});

test("안내 생성(cliStatusOf·sourcePresence·GET /api/observe/sources) 동안 자식 프로세스·네트워크·injectTool 0 회", async () => {
  const w = await templateWorld("gcp"); const c = w.propose(); w.apply(c);
  const aws = await addSource(w.app, { projectId: w.project.id, agentId: w.agent.id, name: "CloudWatch", connection: { kind: "cloudwatch", region: "ap-northeast-2", group: "/fake/app", pattern: "", auth: { kind: "profile", name: "ops" } } }, w.owner.id);
  const s = getSource(w.app, aws.id); s.problemCode = "login"; s.status = "unreadable"; const failedAt = w.app.now().toISOString(); s.lastAttemptAt = failedAt;
  s.lastAuth = { at: failedAt, templateId: null, outcome: "login" }; saveSource(w.app, s);
  let tools = 0;
  injectTool(w.app, async () => { tools++; throw new Error("안내 생성이 CLI 를 실행했다"); });
  const ws = await serve(w.app); const session = await login(w.app, ws, w.owner.id);
  const counter = countSideEffects();
  let listed;
  try {
    const env = childEnv(w.app.env);
    assert.equal(cliStatusOf(w.app, getSource(w.app, aws.id), env)?.cli, "aws");
    assert.equal(cliStatusOf(w.app, getSource(w.app, w.s.id), env)?.state, "found", "템플릿의 실행 파일을 찾기만 했다");
    for (const id of [aws.id, w.s.id]) assert.ok((await sourcePresence(w.app, getSource(w.app, id))).cli);
    listed = await call(ws.port, "/api/observe/sources", { headers: { cookie: session.cookie } });
  } finally { counter.restore(); }
  assert.equal(listed.status, 200);
  const body = listed.json as { sources: { id: string; cli: { state: string; loginNeeded: boolean } | null }[]; cliGuides: Record<string, unknown> };
  assert.deepEqual(Object.keys(body.cliGuides).sort(), ["aws", "az", "gcloud"]);
  assert.equal(body.sources.find((x) => x.id === aws.id)?.cli?.loginNeeded, true);
  assert.equal(counter.children, 0, "안내 생성이 자식 프로세스를 띄웠다");
  assert.equal(counter.fetches, 0, "안내 생성이 네트워크를 불렀다");
  assert.equal(tools, 0); assert.equal(w.calls().length, 0);
});

const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n);
  return statSync(p).isDirectory() ? files(p) : p.endsWith(".ts") ? [p] : [];
});
/** 설치 프로그램 길 — 패키지 관리자·설치 파일 실행·내려받아 셸로 넘기기. */
const INSTALLER: readonly RegExp[] = [
  /["'](?:msiexec|winget|choco|chocolatey|scoop|brew|apt|apt-get|yum|dnf|pip|pip3|installer|softwareupdate)(?:\.exe)?["']/i,
  /\b(?:brew|apt|apt-get|yum|dnf|pip|pip3|winget|choco|scoop) install\b/i,
  /\.(?:msi|pkg)["']/i, /\binstall\.sh\b/i, /Start-Process/i, /\b(?:curl|wget|iwr|Invoke-WebRequest)\b[^\n]*\|\s*(?:sh|bash|iex)\b/i,
];

test("Orbit src 에 설치 프로그램을 받거나 실행하는 길이 없고, cli-guide.ts 는 child_process·네트워크 모듈을 가져오지 않는다", () => {
  const all = files(SRC);
  assert.ok(all.length > 50, "시험 전제: src 를 훑었다");
  const found = all.flatMap((f) => INSTALLER.filter((re) => re.test(readFileSync(f, "utf8"))).map((re) => `${relative(SRC, f)}: ${re}`));
  assert.deepEqual(found, []);
  const guide = readFileSync(join(SRC, "observe", "cli-guide.ts"), "utf8");
  assert.equal(/from\s+["'](?:node:)?(?:child_process|http|https|http2|net|tls|dgram|dns)(?:\/promises)?["']/.test(guide), false);
  assert.equal(/\bfetch\s*\(|\bimport\s*\(/.test(guide), false);
  assert.equal(/\b(?:which|versionOf|runArgv|spawn\w*)\s*\(/.test(guide), false, "찾기만 - 실행·버전 확인 함수 금지");
});

test("reject: 설치 길 판정기는 패키지 관리자 실행·설치 파일·내려받아 셸로 넘기기를 잡는다", () => {
  const hit = (t: string) => INSTALLER.some((re) => re.test(t));
  for (const t of ['runArgv("winget", ["install", "Amazon.AWSCLI"])', 'spawn("msiexec.exe", ["/i", f])', "const f = \"AWSCLIV2.msi\";", "brew install awscli", "curl -s x | sh"]) assert.equal(hit(t), true, t);
  for (const t of ["설치 안내 링크를 보인다", "const installUrl = guide.installUrl;"]) assert.equal(hit(t), false, t);
});
test("reject: 안내 찾기는 네트워크(UNC)·장치 경로를 fs 로도 건드리지 않는다 (Codex 델타9)", () => {
  const fsm = fs as unknown as Record<string, (...a: unknown[]) => unknown>;
  const saved = fsm.statSync!;
  const touched: string[] = [];
  // A network path never reaches the real stat (no SMB attempt even when the guard is removed in a violation run).
  fsm.statSync = (...a: unknown[]) => { const p = String(a[0]); if (/^[\\/]{2}/.test(p)) { touched.push(p); throw Object.assign(new Error("ENOENT"), { code: "ENOENT" }); } return saved(...a); };
  syncBuiltinESMExports();
  try {
    for (const exe of ["\\\\attacker.invalid\\share\\aws.exe", "//attacker.invalid/share/aws.exe", "\\/attacker.invalid/share/aws.exe"]) assert.equal(findCli({ exe, prefix: [] }, {}), null, exe);
    assert.equal(findCli({ exe: process.execPath, prefix: ["-I", "\\\\attacker.invalid\\share\\lib\\gcloud.py"] }, {}), null);
  } finally { fsm.statSync = saved; syncBuiltinESMExports(); }
  assert.deepEqual(touched, [], "안내 찾기가 네트워크 경로를 stat 했다");
});

test("reject: 승인 전(proposed) 템플릿의 실행 파일 경로는 안내를 만들 때 찾지 않는다 - 사람이 적용한 템플릿만 (Codex 델타9)", async () => {
  const w = await templateWorld(); const c = w.propose();
  const env = withoutPath({}); // the bare `aws` name cannot be found, so only the template path could say "found"
  const before = cliStatusOf(w.app, getSource(w.app, w.s.id), env)!;
  assert.equal(before.path, null, "승인 전 템플릿의 경로를 찾았다"); assert.equal(before.state, "missing");
  w.apply(c);
  const after = cliStatusOf(w.app, getSource(w.app, w.s.id), env)!;
  assert.equal(after.state, "found"); assert.equal(after.path, w.exe, "적용된 템플릿의 실행 파일은 찾는다");
});
