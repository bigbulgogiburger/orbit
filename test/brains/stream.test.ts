// 두뇌 자식 실행(runStream) — 안전 인자 화이트리스트, JSONL 줄 나누기, 잘린 줄, 크기·무활동·시간 초과·중단, 멈춤 확인.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { brainEnv } from "../../src/brains/env.ts";
import { assertSafeArgs, runStream, type StreamOptions } from "../../src/brains/stream.ts";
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

test("크기 상한: 넘치면 truncated 로 표시하고 자식을 끊는다", async () => {
  const { base } = setup();
  const t0 = Date.now();
  const r = await runStream(base("flood", { maxBytes: 4096 }));
  assert.equal(r.truncated, true);
  assert.equal(r.closed, true);
  assert.ok(Date.now() - t0 < 15_000, "상한을 넘은 뒤에도 자식이 30초 동안 돌았다");
});
