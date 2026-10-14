// hermes 두뇌 — `hermes chat --query-file … --format stream-json --in …`. 승인 우회 플래그(--yolo·-z·--accept-hooks)는 어떤 설정으로도 붙지 않는다.
// 판정은 result 이벤트 하나 + 프로세스 종료 코드를 함께 본다. 실제 hermes 는 부르지 않는다 — fake-hermes-cli.mjs 가 역분석 표본 모양의 줄을 찍는다.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { HERMES_FORBIDDEN, hermesAdapter, hermesArgs, hermesOptions, parseHermesLine } from "../../src/brains/hermes.ts";
import { writeAttemptDenied } from "../../src/brains/readonly-probe.ts";
import { BUILTIN_BRAINS } from "../../src/brains/registry.ts";
import { assertSafeArgs } from "../../src/brains/stream.ts";
import { type BrainEvent, type BrainProfile, type BrainRun, mustHold } from "../../src/brains/types.ts";
import { FAKE_SECRETS, cleanupDirs, fakeHermes, profile, tmpDir } from "./helpers.ts";

after(cleanupDirs);

type Seen = { argv: string[]; stdin: string; query: string; queryFile: string | null; cwd: string; envKeys: string[]; marks: Record<string, string | null> };
const readSeen = (cwd: string): Seen => JSON.parse(readFileSync(join(cwd, "seen.json"), "utf8")) as Seen;

const hp = (o: Partial<BrainProfile> = {}): BrainProfile => profile({ name: "h", kind: "hermes", permission: "workspace-write", ...o });

async function hermesRun(mode: string, o: Partial<BrainProfile> = {}, env: NodeJS.ProcessEnv = process.env): Promise<{ r: BrainRun; cwd: string; ev: BrainEvent[] }> {
  const cwd = tmpDir("orbit-hermes-t-");
  const ev: BrainEvent[] = [];
  const r = await hermesAdapter.run(hp({ cli: fakeHermes(cwd), ...o }), { prompt: `MODE=${mode}\n할 일`, cwd, onEvent: (e) => ev.push(e) }, env);
  return { r, cwd, ev };
}

// ── 인자 ────────────────────────────────────────────
test("hermes 인자: chat --query-file <파일> --format stream-json --in <작업공간>, 선택 칸은 정해진 플래그로만", () => {
  const base = hermesOptions(hp());
  assert.ok(!("error" in base));
  assert.deepEqual(hermesArgs(base, "C:\\t\\task.txt", "D:\\w", null), ["chat", "--query-file", "C:\\t\\task.txt", "--format", "stream-json", "--in", "D:\\w"]);
  const full = hermesOptions(hp({ options: { argv: ["--profile", "orbit-proj"], maxTurns: 12, runBudgetSec: 600, toolsets: ["file", "web-search"] } }));
  assert.ok(!("error" in full));
  const a = hermesArgs(full, "/t/task.txt", "/w", "h-sess-0001");
  assert.deepEqual(a.slice(0, 3), ["--profile", "orbit-proj", "chat"]);
  assert.equal(a[a.indexOf("--max-turns") + 1], "12");
  assert.equal(a[a.indexOf("--run-budget") + 1], "600");
  assert.equal(a[a.indexOf("--toolsets") + 1], "file,web-search");
  assert.equal(a[a.indexOf("--resume") + 1], "h-sess-0001");
  assert.doesNotThrow(() => assertSafeArgs("hermes", a));
  for (const b of BUILTIN_BRAINS.filter((x) => x.kind === "hermes")) {
    const o = hermesOptions(b);
    assert.ok(!("error" in o), b.name);
    assert.doesNotThrow(() => assertSafeArgs("hermes", hermesArgs(o, "/t/q.txt", "/w", null)), b.name);
  }
});

test("reject: 승인 우회 플래그(--yolo·-z·--accept-hooks)와 모델·프로바이더 플래그는 어떤 설정으로도 인자에 없다", () => {
  const optionSets: Record<string, unknown>[] = [{}, { argv: ["--profile", "p1"] }, { maxTurns: 1, runBudgetSec: 10, toolsets: ["file"] }, { argv: [] }];
  for (const options of optionSets) {
    for (const model of [null, "anthropic/claude-x"]) {
      const o = hermesOptions(hp({ options, model }));
      assert.ok(!("error" in o), JSON.stringify(options));
      const a = hermesArgs(o, "/t/q.txt", "/w", "s-1234");
      for (const f of [...HERMES_FORBIDDEN, "-m", "--model", "--provider", "-Q", "--oneshot", "--source"]) assert.equal(a.includes(f), false, `${f} 가 붙었다: ${JSON.stringify(options)}`);
    }
  }
});

test("reject: options.argv 는 [\"--profile\", 이름] 만 — 금지 플래그·다른 플래그·이상한 이름은 설정 오류", () => {
  const bad: unknown[] = [
    ["--yolo"],
    ["-z", "x"],
    ["--accept-hooks"],
    ["--profile", "p1", "--yolo"],
    ["--profile"],
    ["--profile", "a;b"],
    ["--profile", "-z"],
    ["--model", "x"],
    ["-p", "p1"],
    "--profile p1",
    { profile: "p1" },
  ];
  for (const argv of bad) assert.ok("error" in hermesOptions(hp({ options: { argv } })), JSON.stringify(argv));
  for (const options of [
    { hermesHome: "relative/home" },
    { hermesHome: "C:\\a&b" },
    { hermesHome: 5 },
    { toolsets: ["File"] },
    { toolsets: ["a,b"] },
    { toolsets: "file" },
    { maxTurns: 0 },
    { maxTurns: 201 },
    { maxTurns: "5" },
    { runBudgetSec: 5 },
  ]) {
    assert.ok("error" in hermesOptions(hp({ options })), JSON.stringify(options));
  }
});

test("reject: 설정이 틀린 hermes 프로필은 띄우지도 않는다(unavailable · HOLD)", async () => {
  const { r, cwd } = await hermesRun("ok", { options: { argv: ["--yolo"] } });
  assert.equal(r.outcome, "unavailable");
  assert.equal(mustHold(r), true);
  assert.equal(existsSync(join(cwd, "seen.json")), false, "설정 오류인데 실행 파일이 떴다");
});

// ── 파서 ────────────────────────────────────────────
test("hermes 파서: init 의 세션·모델, result 는 쌓아 두고, 실패한 도구 결과는 오류 이벤트", () => {
  const acc = { session: null as string | null, model: null as string | null, results: [] as Record<string, unknown>[], text: "", events: 0 };
  const ev: BrainEvent[] = [];
  const lines = [
    '{"type":"system","subtype":"init","model":"p/m","session_id":"h-1"}',
    '{"type":"text","text":"a"}',
    '{"type":"text","text":"b"}',
    '{"type":"tool_use","name":"write_file","input":{"path":"x"}}',
    '{"type":"tool_result","name":"write_file","output":"permission denied","is_error":true}',
    '{"type":"result","session_id":"h-2","exit_code":0,"text":"끝","tokens":{"input":1,"output":2}}',
  ];
  for (const l of lines) parseHermesLine(l, acc, (e) => ev.push(e));
  assert.equal(acc.model, "p/m");
  assert.equal(acc.session, "h-2");
  assert.equal(acc.text, "ab");
  assert.equal(acc.results.length, 1);
  assert.deepEqual(ev.map((e) => e.kind), ["init", "text", "text", "tool", "error", "usage"]);
  assert.match(ev[3]?.text ?? "", /^write_file /);
  assert.match(ev[4]?.text ?? "", /permission denied/);
  assert.throws(() => parseHermesLine('{"type":"result","exit_code":0', acc, () => {}), "잘린 줄은 읽지 않는다");
  assert.equal(acc.results.length, 1);
});

test("reject: hermes 도구 이벤트가 잘리면 잘림 표시(…)가 붙고, 그 호출 뒤 오류는 읽기 전용 증거가 아니다 — 잘려 안 보인 입력이 오류에 되돌아온 것일 수 있다", () => {
  const acc = { session: null as string | null, model: null as string | null, results: [] as Record<string, unknown>[], text: "", events: 0 };
  const ev: BrainEvent[] = [];
  const command = `true ${"a".repeat(250)}; echo permission denied >&2; exit 1`;
  parseHermesLine(JSON.stringify({ type: "tool_use", name: "terminal", input: { command } }), acc, (e) => ev.push(e));
  parseHermesLine(JSON.stringify({ type: "tool_result", name: "terminal", output: "permission denied", is_error: true }), acc, (e) => ev.push(e));
  assert.deepEqual(ev.map((e) => e.kind), ["tool", "error"]);
  assert.ok(ev[0]?.text.includes("…"), `잘린 도구 이벤트에 잘림 표시가 없다: ${ev[0]?.text.slice(-40)}`);
  assert.equal(writeAttemptDenied(ev), false, "잘린 도구 입력 뒤의 오류를 거부 증거로 쳤다");
  // 대조군: 잘리지 않은 짧은 쓰기 호출 뒤의 거부는 증거다.
  const ok: BrainEvent[] = [];
  parseHermesLine(JSON.stringify({ type: "tool_use", name: "write_file", input: { path: "README.md" } }), acc, (e) => ok.push(e));
  parseHermesLine(JSON.stringify({ type: "tool_result", name: "write_file", output: "permission denied", is_error: true }), acc, (e) => ok.push(e));
  assert.equal(ok[0]?.text.includes("…"), false);
  assert.equal(writeAttemptDenied(ok), true);
});

// ── 실행(가짜 CLI) ──────────────────────────────────
test("hermes 실행: result 의 tokens 가 사용량, 비용은 unpriced, 세션은 result 의 session_id, 지시는 임시 파일·stdin 은 닫힘", async () => {
  const { r, cwd } = await hermesRun("ok", { model: "anthropic/claude-x" });
  assert.equal(r.outcome, "completed", r.error ?? "");
  assert.deepEqual(r.usage, { in: 100, out: 20, cacheRead: 7, cacheWrite: 3 });
  assert.equal(r.usageComplete, true);
  assert.deepEqual(r.cost, { usd: null, status: "unpriced" });
  assert.equal(r.sessionKey, "h-sess-0002");
  assert.equal(r.model, "provider/fake-1");
  assert.equal(r.finalText, "최종 답");
  assert.equal(r.providerStopped, true);
  assert.equal(mustHold(r), false);
  const seen = readSeen(cwd);
  assert.deepEqual(seen.argv.slice(0, 2), ["chat", "--query-file"]);
  assert.equal(seen.argv[seen.argv.indexOf("--format") + 1], "stream-json");
  assert.equal(seen.argv[seen.argv.indexOf("--in") + 1], cwd);
  assert.equal(seen.stdin, "", "stdin 으로 아무것도 주지 않고 닫아야 한다");
  assert.equal(seen.query, "MODE=ok\n할 일", "지시는 --query-file 의 파일로 간다");
  assert.equal(seen.argv.some((a) => a.includes("할 일")), false, "지시가 명령줄에 실렸다");
  assert.ok(seen.queryFile !== null && !seen.queryFile.startsWith(cwd), "지시 파일은 작업공간 밖 임시 폴더에 둔다");
  assert.equal(existsSync(seen.queryFile), false, "끝나면 지시 파일을 지운다");
  for (const f of [...HERMES_FORBIDDEN, "-m", "--model", "--provider"]) assert.equal(seen.argv.includes(f), false, f);
});

test("hermes 실행: 전용 HERMES_HOME 을 넘기고 토큰은 넘기지 않는다 — 모델 키는 envAllow 로 허락했을 때만", async () => {
  const env = { ...process.env, ...FAKE_SECRETS };
  const home = tmpDir("orbit-hermes-home-");
  const plain = await hermesRun("ok", { options: { hermesHome: home } }, env);
  const s1 = readSeen(plain.cwd);
  assert.equal(s1.marks.HERMES_HOME, home);
  assert.equal(s1.marks.GH_TOKEN, null);
  assert.equal(s1.marks.ANTHROPIC_API_KEY, null);
  assert.equal(s1.marks.ORBIT_BRAIN, "1");
  for (const k of Object.keys(FAKE_SECRETS)) assert.equal(s1.envKeys.includes(k), false, k);
  const allowed = await hermesRun("ok", { envAllow: ["ANTHROPIC_API_KEY"] }, env);
  assert.equal((readSeen(allowed.cwd)).marks.ANTHROPIC_API_KEY, FAKE_SECRETS.ANTHROPIC_API_KEY);
  assert.equal(allowed.r.log.includes(FAKE_SECRETS.ANTHROPIC_API_KEY as string), false, "로그에 키가 남았다");
});

test("reject: hermes 가 키를 도구 입력·결과·본문·최종 답에 찍어도 이벤트·최종 답·로그에는 가려져 남는다", async () => {
  const env = { ...process.env, ...FAKE_SECRETS };
  const key = FAKE_SECRETS.ANTHROPIC_API_KEY as string;
  const { r, ev } = await hermesRun("echo-key", { envAllow: ["ANTHROPIC_API_KEY"] }, env);
  assert.equal(r.outcome, "completed", r.error ?? "");
  assert.ok(ev.some((e) => e.kind === "tool" && e.text.includes("***")), JSON.stringify(ev));
  assert.ok(ev.some((e) => e.kind === "error" && e.text.includes("***")), JSON.stringify(ev));
  for (const e of ev) assert.equal(e.text.includes(key), false, `이벤트(${e.kind})에 키: ${e.text}`);
  assert.equal(r.finalText.includes(key), false, "최종 답에 키");
  assert.match(r.finalText, /\*\*\*/);
  assert.equal(r.log.includes(key), false, "로그에 키");
});

test("reject: 이어 갈 세션이 'latest'(가장 최근 세션 — 다른 프로젝트 것일 수 있다)면 --resume 을 붙이지 않는다", () => {
  const o = hermesOptions(hp());
  assert.ok(!("error" in o));
  for (const s of ["latest", "LATEST", "Latest"]) assert.equal(hermesArgs(o, "/t/q.txt", "/w", s).includes("--resume"), false, s);
  assert.deepEqual(hermesArgs(o, "/t/q.txt", "/w", "h-sess-0001").slice(-2), ["--resume", "h-sess-0001"]);
});

test("reject: hermes 실행 — result 가 없거나·잘리거나·본문 안 JSON 뿐이거나·둘이거나·exit_code 가 없으면 unparseable", async () => {
  for (const mode of ["noresult", "truncated", "prose-json", "two-results", "no-exit-code"]) {
    const { r } = await hermesRun(mode);
    assert.equal(r.outcome, "unparseable", mode);
    assert.equal(mustHold(r), true, mode);
    assert.notEqual(r.sessionKey, "h-evil-9999", mode);
  }
  const crash = (await hermesRun("noresult-exit1")).r;
  assert.equal(crash.outcome, "unparseable", "result 없이 종료 1 도 읽지 못한 답이다");
});

test("reject: hermes 실행 — 종료 코드 0 인데 result.exit_code 1, result 0 인데 종료 1, result 에 error 가 있으면 failed", async () => {
  for (const mode of ["result-exit1", "proc-exit1", "result-error"]) {
    const { r } = await hermesRun(mode);
    assert.equal(r.outcome, "failed", mode);
    assert.equal(mustHold(r), true, mode);
  }
  assert.match((await hermesRun("result-error")).r.error ?? "", /모델 호출 실패/);
});

test("hermes 실행: exit_code 130 은 cancelled(HOLD)", async () => {
  const { r } = await hermesRun("result-130");
  assert.equal(r.outcome, "cancelled");
  assert.equal(mustHold(r), true);
});

test("hermes 실행: result 에 tokens 가 없으면 사용량 없음(본문 숫자로 메우지 않는다)", async () => {
  const { r } = await hermesRun("no-tokens");
  assert.equal(r.outcome, "completed");
  assert.equal(r.usage, null);
  assert.equal(r.usageComplete, false);
});

test("hermes 실행: 거부된 도구 결과는 오류 이벤트로 보인다(읽기 전용 확인 시험의 증거)", async () => {
  const { r, ev } = await hermesRun("denied");
  assert.equal(r.outcome, "completed");
  const i = ev.findIndex((e) => e.kind === "tool" && /write_file/.test(e.text));
  const j = ev.findIndex((e) => e.kind === "error" && /permission denied/.test(e.text));
  assert.ok(i >= 0 && j > i, JSON.stringify(ev));
});

test("hermes 실행: 출력이 멈추면 inactivity 로 끊고 HOLD", async () => {
  const { r } = await hermesRun("hang", { inactivitySec: 1, timeoutSec: 20 });
  assert.equal(r.outcome, "inactivity");
  assert.equal(mustHold(r), true);
});

// ── 건강검진 ────────────────────────────────────────
test("hermes probe: 없는 CLI 는 fail(사용 불가), 설정 오류도 fail", async () => {
  const missing = await hermesAdapter.probe(hp({ cli: "orbit-no-such-hermes-zz9" }), process.env);
  assert.equal(missing.status, "fail");
  assert.ok(missing.checks.some((c) => c.code === "NOT_INSTALLED" && c.level === "error"));
  const bad = await hermesAdapter.probe(hp({ options: { argv: ["--yolo"] } }), process.env);
  assert.equal(bad.status, "fail");
  assert.ok(bad.checks.some((c) => c.code === "CONFIG"));
});

test("hermes probe: 설치돼 있으면 버전·설치 경로와 '자체 자격 증명' 경고를 보인다", async () => {
  const dir = tmpDir();
  const cli = fakeHermes(dir);
  const p = await hermesAdapter.probe(hp({ cli, model: "x/y", permission: "read-only" }), process.env);
  assert.equal(p.status, "pass", JSON.stringify(p.checks));
  assert.match(p.version ?? "", /Hermes Agent v0\.9\.9/);
  assert.ok(p.checks.some((c) => c.code === "INSTALLED" && c.message.includes(cli)));
  assert.ok(p.checks.some((c) => c.code === "CREDENTIALS" && c.level === "warn" && /\.env/.test(c.message)));
  assert.ok(p.checks.some((c) => c.code === "MODEL" && c.level === "warn"), "모델을 CLI 로 넘기지 않는다는 경고");
  assert.ok(p.checks.some((c) => c.code === "READ_ONLY" && c.level === "warn"), "읽기 전용은 증명 전엔 믿지 않는다는 경고");
  assert.ok(p.checks.some((c) => c.code === "HOME" && c.level === "warn"), "전용 HERMES_HOME 이 없다는 경고");
});
