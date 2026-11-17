// 두뇌 자식 실행(runStream) — 안전 인자 화이트리스트, JSONL 줄 나누기, 잘린 줄, 크기·무활동·시간 초과·중단, 멈춤 확인.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { brainEnv } from "../../src/brains/env.ts";
import { DIRECT_ARG, assertDirectArgs, assertSafeArgs, launchOf, resolveOnPath, runStream, type StreamOptions, which } from "../../src/brains/stream.ts";
import { cleanupDirs, profile, tmpDir } from "./helpers.ts";

after(cleanupDirs);

// 자식이 할 일: argv[2] 모드대로 stdout 에 찍는다. 안전 장치로 스스로도 30초 뒤 끝난다.
const EMIT = `
const mode = process.argv[2];
const w = (s) => process.stdout.write(s);
const later = (ms) => new Promise((r) => setTimeout(r, ms));
setTimeout(() => process.exit(0), 30000).unref();
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => (input += d));
process.stdin.on("end", async () => {
  if (mode === "split") { w('{"a":1}\\r\\n\\r\\n   \\n{"b":'); await later(80); w('2}\\n{"c":3}\\n'); }
  else if (mode === "partial") { w('{"type":"ok"}\\n{"type":"result","subtype":"succ'); }
  else if (mode === "stdin") { w(JSON.stringify({ got: input }) + "\\n"); }
  else if (mode === "exit3") { w('{"x":1}\\n'); process.stderr.write('{"type":"result","from":"stderr"}\\n'); process.exitCode = 3; }
  else if (mode === "silent") { await later(30000); }
  else if (mode === "chatty") { for (let i = 0; i < 300; i++) { w(JSON.stringify({ i, pad: "x".repeat(50) }) + "\\n"); await later(50); } }
  else if (mode === "flood") { for (let i = 0; i < 2000; i++) w(JSON.stringify({ i, pad: "y".repeat(200) }) + "\\n"); await later(30000); }
  else if (mode === "orphan") {
    // 출력을 떼고(stdio ignore) 뒤에 남는 자식을 하나 만들고, 잠깐 뒤 스스로는 정상 종료한다.
    const { spawn } = await import("node:child_process");
    const c = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
    c.unref();
    w(JSON.stringify({ orphan: c.pid }) + "\\n");
    await later(2500);
  }
});
`;

function setup(): { cwd: string; base: (mode: string, o?: Partial<StreamOptions>) => StreamOptions; got: string[] } {
  const cwd = tmpDir();
  writeFileSync(join(cwd, "emit.mjs"), EMIT);
  const got: string[] = [];
  const base = (mode: string, o: Partial<StreamOptions> = {}): StreamOptions => ({
    cli: "node",
    args: ["emit.mjs", mode],
    cwd,
    env: brainEnv(process.env, profile()),
    timeoutSec: 20,
    inactivitySec: 20,
    onLine: (l) => got.push(l),
    ...o,
  });
  return { cwd, base, got };
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test("reject: 안전하지 않은 실행 파일 이름", () => {
  for (const cli of ["claude;calc", "claude&&calc", "claude|x", "-rf", "./claude", "sub/claude", "claude x", "$(id)", "`id`", "%X%", "", "relative\\x.cmd", "C:\\a\\b.cmd&calc"]) {
    assert.throws(() => assertSafeArgs(cli, []), /실행 파일/, JSON.stringify(cli));
  }
  for (const cli of ["claude", "codex", "node", "C:\\tools\\claude.cmd", "/usr/bin/claude", "C:\\Program Files\\x\\y.exe"]) assert.doesNotThrow(() => assertSafeArgs(cli, []), cli);
});

test("reject: 셸 메타·따옴표·줄바꿈·끝 역슬래시·빈 인자·긴 인자", () => {
  const bad = ["a;b", "a&b", "a|b", "a>b", "a<b", "$(id)", "`id`", "%PATH%", "!x!", "a^b", 'a"b', "a'b", "a\nb", "a\tb", "a(b)", "a*b", "a?b", "~", "dir\\", "", "가", "x".repeat(301)];
  for (const a of bad) assert.throws(() => assertSafeArgs("claude", ["-p", a]), /안전하지 않은 인자/, JSON.stringify(a));
  assert.doesNotThrow(() => assertSafeArgs("claude", ["-p", "--allowedTools=Read,Grep,Glob", "--model", "claude-opus-4.1", "C:\\work dir\\x", "-"]));
});

test("reject: runStream 은 안전하지 않은 인자면 자식을 띄우기 전에 던진다", () => {
  const { base } = setup();
  assert.throws(() => runStream(base("split", { args: ["emit.mjs", "split & calc"] })), /안전하지 않은 인자/);
  assert.throws(() => runStream(base("split", { cli: "node & calc" })), /실행 파일/);
});

test("JSONL: 덩어리로 끊겨 와도 줄 단위로 넘기고, CRLF·빈 줄은 정리한다", async () => {
  const { base, got } = setup();
  const r = await runStream(base("split"));
  assert.deepEqual(got, ['{"a":1}', '{"b":2}', '{"c":3}']);
  assert.equal(r.lines, 3);
  assert.equal(r.ended, "exit");
  assert.equal(r.exitCode, 0);
  assert.equal(r.closed, true);
  assert.equal(r.truncated, false);
});

test("JSONL: 줄바꿈 없이 끝난 마지막 줄도 넘기지만 잘린 JSON 이라 읽히지 않는다", async () => {
  const { base, got } = setup();
  const r = await runStream(base("partial"));
  assert.equal(got.length, 2);
  assert.equal(got[1], '{"type":"result","subtype":"succ');
  assert.throws(() => JSON.parse(got[1] as string));
  assert.equal(r.closed, true);
});

test("파서가 던져도 그 줄만 버리고 다음 줄은 계속 받는다", async () => {
  const { base } = setup();
  const seen: string[] = [];
  const r = await runStream(
    base("split", {
      onLine: (l) => {
        seen.push(l);
        if (l.includes('"a"')) throw new Error("파서 오류");
      },
    }),
  );
  assert.equal(seen.length, 3);
  assert.equal(r.exitCode, 0);
});

test("지시는 stdin 으로 그대로 간다", async () => {
  const { base, got } = setup();
  const prompt = "여러 줄\n지시 \"따옴표\" & 메타 $(문자)도 그대로";
  await runStream(base("stdin", { stdin: prompt }));
  assert.equal((JSON.parse(got[0] as string) as { got: string }).got, prompt);
});

test("종료 코드를 그대로 돌려주고, stderr 는 줄로 넘기지 않는다", async () => {
  const { base, got } = setup();
  const r = await runStream(base("exit3"));
  assert.equal(r.exitCode, 3);
  assert.deepEqual(got, ['{"x":1}']);
  assert.match(r.stderr, /from/);
});

test("무활동: 출력이 없으면 끊고 inactivity · 자식 트리가 실제로 끝났다(closed)", async () => {
  const { base } = setup();
  let pid = 0;
  const t0 = Date.now();
  const r = await runStream(base("silent", { inactivitySec: 1, onSpawn: (p) => (pid = p) }));
  assert.equal(r.ended, "inactivity");
  assert.equal(r.closed, true);
  assert.ok(Date.now() - t0 < 10_000);
  assert.ok(pid > 0);
  assert.equal(alive(pid), false, "끊은 뒤에도 자식이 살아 있다");
});

test("남은 자손: 뿌리가 정상 종료해도 출력을 떼고 남은 자손을 찾아 끊고, 끊긴 것을 확인해야 treeStopped", async () => {
  const { base, got } = setup();
  const r = await runStream(base("orphan"));
  assert.equal(r.closed, true);
  assert.equal(r.exitCode, 0);
  const orphan = (JSON.parse(got[0] as string) as { orphan: number }).orphan;
  assert.ok(orphan > 0);
  assert.equal(alive(orphan), false, "뿌리가 끝난 뒤 남은 자손이 아직 살아 있다");
  assert.equal(r.treeStopped, true);
});

test("treeStopped: 자손 없이 끝난 실행도 확인됨으로 본다", async () => {
  const { base } = setup();
  const r = await runStream(base("stdin", { stdin: "x" }));
  assert.equal(r.closed, true);
  assert.equal(r.treeStopped, true);
});

test("시간 초과: 계속 떠들어도 제한 시간이 지나면 끊고 timeout", async () => {
  const { base } = setup();
  const t0 = Date.now();
  const r = await runStream(base("chatty", { timeoutSec: 1, inactivitySec: 20 }));
  assert.equal(r.ended, "timeout");
  assert.equal(r.closed, true);
  assert.ok(Date.now() - t0 < 10_000);
});

test("중단: 신호를 받으면 cancelled · 이미 중단된 신호면 바로 끝낸다", async () => {
  const { base } = setup();
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 300);
  const r = await runStream(base("silent", { signal: ac.signal }));
  assert.equal(r.ended, "cancelled");
  assert.equal(r.closed, true);

  const pre = new AbortController();
  pre.abort();
  const t0 = Date.now();
  const r2 = await runStream(base("silent", { signal: pre.signal }));
  assert.equal(r2.ended, "cancelled");
  assert.ok(Date.now() - t0 < 10_000);
});

// ── 띄우는 길: 셸 없이(.exe·Windows 밖) / cmd.exe(.cmd·.bat) ───────────
const win = process.platform === "win32";

test("launchOf: Windows 밖은 늘 셸 없이, Windows 는 실제 실행 파일이 .exe·.com 일 때만 셸 없이(그 절대 경로로) - .cmd·.bat·못 찾음은 cmd.exe", () => {
  assert.deepEqual(launchOf("hermes", {}, "linux"), { mode: "direct", file: "hermes" });
  const a = tmpDir();
  const b = tmpDir();
  writeFileSync(join(a, "tool.cmd"), "");
  writeFileSync(join(b, "tool.exe"), "");
  const env = { Path: `${a};${b}`, PATHEXT: ".COM;.EXE;.BAT;.CMD" }; // Windows 는 변수 이름의 대소문자를 가리지 않는다(Path)
  assert.deepEqual(launchOf("tool", env, "win32"), { mode: "shell" }, "PATH 순서상 앞의 .cmd 를 cmd 도 고른다");
  assert.deepEqual(launchOf("tool", { ...env, Path: `${b};${a}` }, "win32"), { mode: "direct", file: join(b, "tool.exe") });
  writeFileSync(join(a, "tool.exe"), "");
  assert.deepEqual(launchOf("tool", env, "win32"), { mode: "direct", file: join(a, "tool.exe") }, "같은 폴더에서는 PATHEXT 순서(.EXE 가 .CMD 보다 먼저)");
  assert.deepEqual(launchOf(join(b, "tool.exe"), env, "win32"), { mode: "direct", file: join(b, "tool.exe") });
  assert.deepEqual(launchOf(join(a, "tool.cmd"), env, "win32"), { mode: "shell" });
  assert.deepEqual(launchOf("nothere", env, "win32"), { mode: "shell" });
  if (win) assert.equal(launchOf("node", brainEnv(process.env, profile())).mode, "direct", "node 는 node.exe - 셸 없이");
});

test("reject: 실행 파일을 찾을 때 현재 폴더(작업공간)·PATH 의 상대 경로 칸은 보지 않는다 - 모델이 작업공간에 심은 실행 파일을 고르지 않게", () => {
  const planted = tmpDir();
  writeFileSync(join(planted, "planted.exe"), "");
  const old = process.cwd();
  process.chdir(planted);
  try {
    assert.equal(resolveOnPath("planted", { PATH: `.;planted;${tmpDir()}` }), null);
    assert.deepEqual(launchOf("planted", { PATH: "." }, "win32"), { mode: "shell" });
  } finally {
    process.chdir(old);
  }
});

test("reject: 셸 없는 길의 인자 - 한글·공백은 되지만 셸 메타·따옴표·제어 문자·WorstFit 글자(ʺ ＂ ＆)·끝 역슬래시·빈 인자·긴 인자는 안 된다", () => {
  assert.doesNotThrow(() => assertDirectArgs("C:\\Program Files (x86)\\h\\hermes.exe", ["C:\\Users\\홍길동\\작업 공간", "/home/홍길동/x", "日本語", "é", "--in", "."]));
  const bad = ["a;b", "a&b", "a|b", "a>b", "a<b", "$(id)", "`id`", "%PATH%", "!x!", "a^b", 'a"b', "a'b", "a\nb", "a\tb", "a\u0000b", "a(b)", "a*b", "a?b", "dir\\", "", "가".repeat(301), "aʺb", "a＂b", "a＆b", "a\u3000b"];
  // WorstFit(1252 최적 맞춤): 결합 부호 U+030E→" · U+0302→^ · U+0300→` · 흡착음 글자 U+01C0→| · U+01C3→! — 낱자(\p{L})·결합 부호(\p{M})라도 ASCII 메타문자로 바뀐다.
  bad.push("a\u030Eb", "a\u0302b", "a\u0300b", "a\u01C0b", "a\u01C3b", "a\u20D2b", "a\u1DC0b", "a\uFE20b");
  for (const a of bad) assert.throws(() => assertDirectArgs("C:\\x\\h.exe", ["-p", a]), /안전하지 않은 인자/, JSON.stringify(a));
  for (const f of ['C:\\a"b.exe', "C:\\a&b\\h.exe", "C:\\%X%\\h.exe", "C:\\a\nb.exe"]) assert.throws(() => assertDirectArgs(f, []), /실행 파일/, JSON.stringify(f));
});

test("reject: 셸 없는 길의 검사기는 실패하는 긴 경로에서도 바로 끝난다(되돌림 폭발로 멈추지 않는다)", () => {
  const t0 = Date.now();
  for (const a of [`C:\\Users\\${"a".repeat(280)}&`, "x".repeat(400), `${"홍길동".repeat(90)}%`, `C:\\${"ab\\".repeat(95)}!`]) {
    assert.equal(DIRECT_ARG.test(a), false);
    assert.throws(() => assertDirectArgs(`C:\\${"b".repeat(290)}&.exe`, [a]));
  }
  assert.ok(Date.now() - t0 < 2000, `검사에 ${Date.now() - t0}ms 걸렸다`);
});

test("셸 없는 길: 한글·공백 폴더에서 한글·공백이 든 인자로 돌고 지시(stdin)·결과·멈춤 확인이 그대로다", async () => {
  const ko = join(tmpDir(), "한글 폴더");
  mkdirSync(ko);
  writeFileSync(join(ko, "emit.mjs"), EMIT);
  const got: string[] = [];
  const r = await runStream({ cli: "node", args: [join(ko, "emit.mjs"), "stdin"], cwd: ko, env: brainEnv(process.env, profile()), stdin: "안녕 \"따옴표\" & 메타", timeoutSec: 20, inactivitySec: 20, onLine: (l) => got.push(l) });
  assert.equal(r.exitCode, 0, r.stderr);
  assert.equal((JSON.parse(got[0] as string) as { got: string }).got, "안녕 \"따옴표\" & 메타");
  assert.equal(r.closed, true);
  assert.equal(r.treeStopped, true, r.stderr);
});

test("reject: cmd.exe 길(.cmd 래퍼)에는 한글 인자가 못 들어간다 - 띄우기 전에 던진다", { skip: win ? false : "Windows 전용(.cmd)" }, () => {
  const d = tmpDir();
  const cmd = join(d, "x.cmd");
  writeFileSync(cmd, "@echo off\r\n");
  const env = brainEnv(process.env, profile());
  assert.equal(launchOf(cmd, env).mode, "shell");
  assert.throws(() => runStream({ cli: cmd, args: ["홍길동"], cwd: d, env, timeoutSec: 5, inactivitySec: 5, onLine: () => {} }), /안전하지 않은 인자/);
});

test("크기 상한: 넘치면 truncated 로 표시하고 자식을 끊는다", async () => {
  const { base } = setup();
  const t0 = Date.now();
  const r = await runStream(base("flood", { maxBytes: 4096 }));
  assert.equal(r.truncated, true);
  assert.equal(r.closed, true);
  assert.ok(Date.now() - t0 < 15_000, "상한을 넘은 뒤에도 자식이 30초 동안 돌았다");
});

test("reject: which(지문·헬스 체크가 보는 실행 파일)는 Windows 에서 띄우는 길과 같은 파일을 고른다 - 확장자 없는 sh 래퍼·현재 폴더의 파일이 아니라 PATH 의 .cmd", { skip: win ? false : "Windows 전용(PATHEXT)" }, () => {
  const d = tmpDir();
  writeFileSync(join(d, "tool"), "#!/bin/sh\n"); // npm 이 .cmd 옆에 두는 sh 래퍼 — cmd 는 이것을 띄우지 않는다(`where` 는 이것을 먼저 내놓는다)
  writeFileSync(join(d, "tool.cmd"), "@echo off\r\n");
  const env = { PATH: `${d};${join(process.env.SystemRoot ?? "C:\\Windows", "System32")}`, PATHEXT: ".COM;.EXE;.BAT;.CMD", SystemRoot: process.env.SystemRoot ?? "C:\\Windows" }; // where.exe 도 찾을 수 있게(약화 대조가 같은 이유로 실패하게)
  assert.equal(which("tool", env), join(d, "tool.cmd"));
  assert.equal(launchOf("tool", env).mode, "shell", "시험 전제: 띄우는 길도 그 .cmd(셸 길)");
  const planted = tmpDir();
  writeFileSync(join(planted, "tool.exe"), "");
  const old = process.cwd();
  process.chdir(planted);
  try {
    assert.equal(which("tool", env), join(d, "tool.cmd"), "현재 폴더에 심은 실행 파일을 골랐다");
  } finally {
    process.chdir(old);
  }
  assert.equal(which("no-such-tool-zz9", env), null);
});
