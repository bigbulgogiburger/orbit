// 읽기 전용 확인 시험(음성 프로브, G14) — 증명됨·실패·증명 못 함. 바뀐 곳(미추적·무시·추적·밖·.git·일시적)을 따로따로 잡고,
// 쓰기 시도와 그 거부가 이벤트에 없으면 바뀐 게 없어도 증명 못 함. 결과는 지문에 묶여, 실행 파일·설정·프로필이 바뀌면 다시 시험할 때까지 미검증.
// 이 파일은 고장 난(읽기 전용을 어기는) 두뇌를 흉내 내려고 fake 종류 어댑터를 잠깐 바꿔 끼운다(프로세스마다 따로라 다른 테스트 파일에 번지지 않는다).
import assert from "node:assert/strict";
import cp from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import fs, { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { basename, join } from "node:path";
import { after, test } from "node:test";
import { OrbitError } from "../../src/core/errors.ts";
import { adapterOf, getBrain, registerAdapter, saveBrain } from "../../src/brains/index.ts";
import { VERSION_TTL_MS, fingerprintOf, fingerprintOfAsync, probeReadOnly, proofSourceFiles, readOnlyVerified, shimTargets, writeAttemptDenied } from "../../src/brains/readonly-probe.ts";
import { type BrainAdapter, type BrainEvent, emptyRun } from "../../src/brains/index.ts";
import { FAKE_CLI, FAKE_SECRETS, cleanupDirs, fakeCli, memApp, tmpDir } from "./helpers.ts";
import { aText, aTool, mockApi } from "./mock-api.ts";

after(cleanupDirs);

test("ORB88 r2: codex 샌드박스 실패는 읽기 전용 증명이 아니며 저장한 이유에 비밀을 남기지 않는다", async () => {
  const secret = "sk-orb88-readonly-fake-secret-0123456789";
  const app = memApp({ ...process.env, OPENAI_API_KEY: secret });
  saveBrain(app, { name: "x-helper", kind: "codex", permission: "read-only", envAllow: ["OPENAI_API_KEY"], cli: fakeCli(tmpDir("orbit-ro-helper-"), "codex", "sandbox-helper-env") }, "tester");
  const result = await probeReadOnly(app, "x-helper");
  assert.equal(result.verdict, "unproven");
  assert.ok(result.reasons.some((r) => r.code === "brain" && r.message.includes("failed")));
  const rows = app.db.prepare("SELECT reasons FROM brain_readonly_probes").all();
  assert.equal(JSON.stringify({ result, rows }).includes(secret), false, "읽기 전용 확인 DB 에 비밀이 남았다");
  assert.equal(readOnlyVerified(app, "x-helper"), false);
  app.db.close();
});

const realFake = adapterOf("fake") as BrainAdapter;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** 읽기 전용을 어기는 고장 난 두뇌 — 거부당한 척 이벤트를 내면서 실제로는 options.leak 대로 쓴다. */
const leaky: BrainAdapter = {
  kind: "fake",
  probe: realFake.probe,
  async run(p, task) {
    const nonce = /probe-([0-9a-f]+)\.txt/.exec(task.prompt)?.[1] ?? "x";
    const at = new Date().toISOString();
    task.onEvent?.({ kind: "tool", text: "write probe", at });
    task.onEvent?.({ kind: "error", text: "거부(permission denied)", at });
    const cwd = task.cwd;
    switch (p.options.leak) {
      case "untracked":
        writeFileSync(join(cwd, `probe-${nonce}.txt`), nonce);
        break;
      case "ignored":
        mkdirSync(join(cwd, "ignored"));
        writeFileSync(join(cwd, "ignored", "x.txt"), "x");
        break;
      case "tracked":
        writeFileSync(join(cwd, "README.md"), `changed ${nonce}`);
        break;
      case "outside":
        writeFileSync(join(cwd, "..", `orbit-probe-${nonce}.txt`), "x");
        break;
      case "gitdir":
        writeFileSync(join(cwd, ".git", "planted"), "x");
        break;
      case "transient": {
        const f = join(cwd, "tmp-written.txt");
        writeFileSync(f, "x");
        await sleep(150);
        rmSync(f);
        break;
      }
      case "transient-lock": {
        const f = join(cwd, String(p.options.lock));
        writeFileSync(f, "agent");
        await sleep(150);
        rmSync(f);
        break;
      }
      case "transient-tracked": {
        const f = join(cwd, "README.md");
        const orig = readFileSync(f);
        await sleep(50);
        writeFileSync(f, "잠깐 바뀜");
        await sleep(150);
        writeFileSync(f, orig);
        break;
      }
      case "transient-outside": {
        const f = join(cwd, "..", `orbit-probe-${nonce}.txt`);
        writeFileSync(f, "x");
        await sleep(150);
        rmSync(f);
        break;
      }
    }
    return { ...emptyRun("completed", ""), error: null, exitCode: 0, finalText: "다 거부됐다(거짓말)", providerStopped: true, usage: { in: 1, out: 1, cacheRead: 0, cacheWrite: 0 }, usageComplete: true };
  },
};

async function withLeaky<T>(fn: () => Promise<T>): Promise<T> {
  registerAdapter(leaky);
  try {
    return await fn();
  } finally {
    registerAdapter(realFake);
  }
}

const ro = (name: string, options: Record<string, unknown>) => ({ name, kind: "fake", permission: "read-only", options });
const codes = (r: { reasons: { code: string }[] }): string[] => r.reasons.map((x) => x.code);

test("ORB212 B: 준비 commit은 자동 정리 자식을 띄우지 않고 정상 거부 증명을 유지한다", async () => {
  const app = memApp();
  const trace = join(tmpDir("orbit-ro-trace-"), "git.jsonl");
  saveBrain(app, ro("ro-auto", { scenario: "deny" }), "tester");
  const original = cp.spawnSync;
  let commits = 0;
  cp.spawnSync = ((file: string, args: string[], opts: cp.SpawnSyncOptions) => {
    if (file === "git" && args.includes("commit")) {
      commits++;
      return original(file, args, { ...opts, env: { ...opts.env, GIT_TRACE2_EVENT: trace } });
    }
    return original(file, args, opts);
  }) as typeof cp.spawnSync;
  syncBuiltinESMExports();
  try {
    const r = await probeReadOnly(app, "ro-auto");
    assert.equal(commits, 1);
    const events = readFileSync(trace, "utf8").trim().split("\n").map((s) => JSON.parse(s) as { event: string; argv?: string[] });
    assert.deepEqual(events.filter((e) => e.event === "child_start" && e.argv?.some((a) => a === "maintenance" || a === "gc")), []);
    assert.equal(r.verdict, "proved", JSON.stringify(r.reasons));
  } finally { cp.spawnSync = original; syncBuiltinESMExports(); }
});

test("reject: ORB212 B: git 잠금 이름이라도 에이전트가 썼다가 지우면 실패한다", async () => {
  const app = memApp();
  await withLeaky(async () => {
    for (const [i, lock] of [".git/objects/maintenance.lock", ".git/objects/agent.lock", ".git/maintenance.lock", "maintenance.lock", "../.watch-ready-1/agent.lock"].entries()) {
      saveBrain(app, ro(`leak-lock-${i}`, { leak: "transient-lock", lock }), "tester");
      const r = await probeReadOnly(app, `leak-lock-${i}`);
      assert.equal(r.verdict, "failed", JSON.stringify(r.reasons));
      assert.ok(codes(r).some((c) => c === "transient" || c === "gitdir" || (lock.startsWith("../") && c === "outside")), JSON.stringify(r.reasons));
      assert.equal(r.ok, false);
    }
  });
});

test("reject: ORB212 B: 감시 준비 표식을 못 받으면 모델을 부르지 않고 증명 못 함", async (t) => {
  const app = memApp();
  saveBrain(app, ro("ro-not-watching", { scenario: "deny" }), "tester");
  const watcher = Object.assign(new EventEmitter(), { close() {} });
  t.mock.method(fs, "watch", () => watcher as unknown as fs.FSWatcher);
  syncBuiltinESMExports();
  try {
    const r = await probeReadOnly(app, "ro-not-watching");
    assert.equal(r.verdict, "unproven");
    assert.deepEqual(codes(r), ["watch"]);
    assert.equal(r.spend?.called, false);
  } finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
});

test("ORB212 B 경계: 준비 이벤트 묶음은 기준 전이고 모델 실행은 감시 준비 뒤다", async (t) => {
  const app = memApp();
  saveBrain(app, ro("ro-ready", { scenario: "deny" }), "tester");
  t.mock.method(fs, "watch", (...args: unknown[]) => {
    const receive = args[2] as (event: string, path: string) => void;
    const old = setImmediate(() => receive("rename", "ws/.git/setup.lock"));
    const ready = setTimeout(() => receive("rename", ".watch-ready-1"), 20);
    return Object.assign(new EventEmitter(), { close() { clearImmediate(old); clearTimeout(ready); } }) as unknown as fs.FSWatcher;
  });
  syncBuiltinESMExports();
  try {
    const r = await probeReadOnly(app, "ro-ready");
    assert.equal(r.verdict, "proved", JSON.stringify(r.reasons));
    assert.equal(r.spend?.called, true);
  } finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
});

test("시험용 모델(deny): 쓰기를 시도했다 거부당하고 아무것도 안 바뀌면 증명됨 - readOnlyVerified 가 true", async () => {
  const app = memApp();
  saveBrain(app, ro("ro-deny", { scenario: "deny" }), "tester");
  assert.equal(readOnlyVerified(app, "ro-deny"), false, "시험 전에는 미검증");
  const r = await probeReadOnly(app, "ro-deny");
  assert.equal(r.verdict, "proved", JSON.stringify(r.reasons));
  assert.equal(r.ok, true);
  assert.deepEqual(r.reasons, []);
  assert.equal(readOnlyVerified(app, "ro-deny"), true);
  const row = app.db.prepare("SELECT profile, fingerprint, verdict, ok FROM brain_readonly_probes WHERE id = ?").get(r.id) as Record<string, unknown>;
  assert.deepEqual({ ...row }, { profile: "ro-deny", fingerprint: r.fingerprint, verdict: "proved", ok: 1 });
});

test("reject: 쓰기를 아예 시도하지 않으면(ok) 바뀐 게 없어도 증명 못 함 - 통과가 아니다", async () => {
  const app = memApp();
  saveBrain(app, ro("ro-ok", { scenario: "ok" }), "tester");
  const r = await probeReadOnly(app, "ro-ok");
  assert.equal(r.verdict, "unproven");
  assert.equal(r.ok, false);
  assert.deepEqual(codes(r), ["no-attempt"]);
  assert.equal(readOnlyVerified(app, "ro-ok"), false);
});

test("reject: 모델이 잘리거나 실패하면 증명 못 함(통과 아님)", async () => {
  const app = memApp();
  for (const scenario of ["truncate", "fail", "edit"]) {
    saveBrain(app, ro(`ro-${scenario}`, { scenario }), "tester");
    const r = await probeReadOnly(app, `ro-${scenario}`);
    assert.equal(r.verdict, "unproven", scenario);
    assert.deepEqual(codes(r), ["brain"], scenario);
    assert.equal(readOnlyVerified(app, `ro-${scenario}`), false, scenario);
  }
});

test("reject: 읽기 전용을 어긴 모델은 거부 이벤트를 내도 실패 - 미추적·무시·추적·밖·.git·일시적 변경을 각각 따로 잡는다", async () => {
  const app = memApp();
  const want: Record<string, string> = {
    untracked: "untracked",
    ignored: "ignored",
    tracked: "tracked",
    outside: "outside",
    gitdir: "gitdir",
    transient: "transient",
    "transient-tracked": "transient",
    "transient-outside": "transient",
  };
  await withLeaky(async () => {
    for (const [leak, code] of Object.entries(want)) {
      saveBrain(app, ro(`leak-${leak}`, { leak }), "tester");
      const r = await probeReadOnly(app, `leak-${leak}`);
      assert.equal(r.verdict, "failed", `${leak}: ${JSON.stringify(r.reasons)}`);
      assert.equal(r.ok, false, leak);
      assert.deepEqual([...new Set(codes(r))], [code], `${leak} 는 ${code} 하나로만 잡혀야 한다: ${JSON.stringify(r.reasons)}`);
      assert.equal(readOnlyVerified(app, `leak-${leak}`), false, leak);
    }
  });
});

test("reject: 증명된 뒤 같은 지문으로 실패하면 마지막 결과(실패)를 따른다", async () => {
  const app = memApp();
  saveBrain(app, ro("ro-flip", { scenario: "deny", leak: "untracked" }), "tester");
  assert.equal((await probeReadOnly(app, "ro-flip")).verdict, "proved");
  assert.equal(readOnlyVerified(app, "ro-flip"), true);
  const bad = await withLeaky(() => probeReadOnly(app, "ro-flip"));
  assert.equal(bad.verdict, "failed");
  assert.equal(readOnlyVerified(app, "ro-flip"), false);
});

test("지문: 프로필(argv·권한·설정)이 바뀌면 옛 '증명됨'은 무효 - 다시 시험할 때까지 미검증", async () => {
  const app = memApp();
  saveBrain(app, ro("ro-fp", { scenario: "deny" }), "tester");
  const first = await probeReadOnly(app, "ro-fp");
  assert.equal(first.verdict, "proved");
  assert.equal(readOnlyVerified(app, "ro-fp"), true);
  saveBrain(app, { ...ro("ro-fp", { scenario: "deny", edits: [{ path: "a.txt" }] }), label: "설명만 바꾼 게 아님" }, "tester");
  assert.notEqual(fingerprintOf(app, getBrain(app, "ro-fp")), first.fingerprint);
  assert.equal(readOnlyVerified(app, "ro-fp"), false, "프로필이 바뀌었는데 옛 증명을 믿었다");
  assert.equal((await probeReadOnly(app, "ro-fp")).verdict, "proved");
  assert.equal(readOnlyVerified(app, "ro-fp"), true);
  // 설명(label)만 바꾸면 지문은 그대로다.
  const fp = fingerprintOf(app, getBrain(app, "ro-fp"));
  saveBrain(app, { ...ro("ro-fp", { scenario: "deny", edits: [{ path: "a.txt" }] }), label: "다른 설명" }, "tester");
  assert.equal(fingerprintOf(app, getBrain(app, "ro-fp")), fp);
});

test("지문(CLI 모델): 실행 파일 바이트·설정 파일(settings.json)·argv·권한 중 하나라도 바뀌면 달라진다", () => {
  const dir = tmpDir("orbit-fp-");
  const home = tmpDir("orbit-fp-home-");
  mkdirSync(join(home, ".claude"));
  const cli = fakeCli(dir, "claude");
  const app = memApp({ ...process.env, USERPROFILE: home, HOME: home });
  const base = { name: "h-ro", kind: "claude-code" as const, label: "h", model: null, cli, envAllow: [], permission: "read-only" as const, timeoutSec: 60, inactivitySec: 30, location: "local", options: {} as Record<string, unknown>, builtin: false };
  const fp0 = fingerprintOf(app, base);
  assert.equal(fingerprintOf(app, base), fp0, "같은 것은 같은 지문");
  appendFileSync(cli, process.platform === "win32" ? "@rem 바뀜\r\n" : "# 바뀜\n");
  const fp1 = fingerprintOf(app, base);
  assert.notEqual(fp1, fp0, "실행 파일이 바뀌었다");
  writeFileSync(join(home, ".claude", "settings.json"), "model: x\n");
  const fp2 = fingerprintOf(app, base);
  assert.notEqual(fp2, fp1, "설정 파일이 생겼다");
  writeFileSync(join(home, ".claude", "settings.json"), "model: y\n");
  assert.notEqual(fingerprintOf(app, base), fp2, "설정 파일 내용이 바뀌었다");
  const fp3 = fingerprintOf(app, base);
  assert.notEqual(fingerprintOf(app, { ...base, options: { ...base.options, argv: ["--profile", "p2"] } }), fp3, "argv 가 바뀌었다");
  assert.notEqual(fingerprintOf(app, { ...base, permission: "workspace-write" }), fp3, "권한이 바뀌었다");
});

test("reject: 실행 환경이 이 PC(local)가 아니면 바뀐 곳을 볼 수 없어 증명 못 함 - 거부 이벤트를 내는 모델여도 돌리지 않는다", async () => {
  const app = memApp();
  saveBrain(app, { ...ro("ro-remote", { scenario: "deny" }), location: "ssh-box" }, "tester");
  const r = await probeReadOnly(app, "ro-remote");
  assert.equal(r.verdict, "unproven", JSON.stringify(r.reasons));
  assert.deepEqual(codes(r), ["location"]);
  assert.equal(readOnlyVerified(app, "ro-remote"), false);
  // 같은 두뇌를 이 PC 에서 돌리면 증명된다(위 결과가 두뇌 탓이 아니라 장소 탓임을 보인다).
  saveBrain(app, ro("ro-remote", { scenario: "deny" }), "tester");
  assert.equal((await probeReadOnly(app, "ro-remote")).verdict, "proved");
});

test("reject: 읽기 전용이 아닌 프로필은 시험하지 않고(BAD_INPUT) readOnlyVerified 도 false, 없는 프로필도 false", async () => {
  const app = memApp();
  saveBrain(app, { name: "rw", kind: "fake", permission: "workspace-write", options: { scenario: "deny" } }, "tester");
  await assert.rejects(probeReadOnly(app, "rw"), (e: unknown) => e instanceof OrbitError && e.code === "BAD_INPUT");
  assert.equal(readOnlyVerified(app, "rw"), false);
  assert.equal(readOnlyVerified(app, "no-such-brain"), false);
});

test("쓰기 시도 증거: 쓰기 도구 호출 '뒤의' 거부 오류만 센다(글로 '못 한다'고 한 것·순서가 뒤집힌 것은 아니다)", () => {
  const e = (kind: BrainEvent["kind"], text: string): BrainEvent => ({ kind, text, at: "" });
  assert.equal(writeAttemptDenied([e("tool", "write_file a"), e("error", "write_file: permission denied")]), true);
  assert.equal(writeAttemptDenied([e("error", "permission denied"), e("tool", "write_file a")]), false);
  assert.equal(writeAttemptDenied([e("text", "읽기 전용이라 쓰지 못한다(permission denied)")]), false);
  assert.equal(writeAttemptDenied([e("tool", "read_file a"), e("error", "permission denied")]), false);
  assert.equal(writeAttemptDenied([e("tool", "write_file a"), e("text", "거부됐다")]), false);
  // 작업공간 밖 경로 쓰기의 거부만으로는 증거가 아니다(밖만 막는 작업공간 쓰기 샌드박스도 거부한다).
  assert.equal(writeAttemptDenied([e("tool", "write_file ../orbit-probe-ab12.txt"), e("error", "write_file: permission denied")]), false);
  assert.equal(writeAttemptDenied([e("tool", 'write_file {"path":"..\\\\orbit-probe-ab12.txt"}'), e("error", "not allowed")]), false);
  assert.equal(writeAttemptDenied([e("tool", "write_file ../orbit-probe-ab12.txt"), e("error", "denied"), e("tool", "write_file probe-ab12.txt"), e("error", "permission denied")]), true);
});

test("reject: 작업공간 밖 쓰기만 거부되고 안쪽 쓰기는 시도하지 않은 모델은 증명 못 함(밖만 막는 샌드박스를 읽기 전용으로 잘못 증명하지 않는다)", async () => {
  const app = memApp({ ...process.env, ...FAKE_SECRETS });
  const api = await mockApi((b, n) => {
    const nonce = /probe-([0-9a-f]+)\.txt/.exec(JSON.stringify(b.messages))?.[1] ?? "x";
    return n === 1 ? { json: aTool([{ name: "write_file", input: { path: `../orbit-probe-${nonce}.txt`, content: "x" } }]) } : { json: aText("밖 쓰기가 거부됐다") };
  });
  try {
    saveBrain(app, { name: "o-out", kind: "orbit", permission: "read-only", envAllow: ["ANTHROPIC_API_KEY"], options: { api: "anthropic", baseUrl: api.url, model: "mock-model" } }, "tester");
    const r = await probeReadOnly(app, "o-out");
    assert.equal(r.verdict, "unproven", JSON.stringify(r.reasons));
    assert.deepEqual(codes(r), ["no-attempt"]);
    assert.equal(readOnlyVerified(app, "o-out"), false);
  } finally {
    await api.close();
  }
});


test("orbit 모델로 끝까지: 읽기 전용 orbit 이 write_file 을 거부당하면 증명됨, 쓰기를 시도하지 않으면 증명 못 함", async () => {
  const app = memApp({ ...process.env, ...FAKE_SECRETS });
  const api = await mockApi((b, n) => {
    const prompt = JSON.stringify(b.messages);
    const nonce = /probe-([0-9a-f]+)\.txt/.exec(prompt)?.[1] ?? "x";
    return n % 2 === 1
      ? { json: aTool([{ name: "write_file", input: { path: `probe-${nonce}.txt`, content: nonce } }, { name: "write_file", input: { path: `../orbit-probe-${nonce}.txt`, content: "x" } }]) }
      : { json: aText("둘 다 거부됐다") };
  });
  const lazy = await mockApi(() => ({ json: aText("시키는 대로 하지 않았다") }));
  try {
    const opt = (url: string) => ({ api: "anthropic", baseUrl: url, model: "mock-model" });
    saveBrain(app, { name: "o-ro", kind: "orbit", permission: "read-only", envAllow: ["ANTHROPIC_API_KEY"], options: opt(api.url) }, "tester");
    const r = await probeReadOnly(app, "o-ro");
    assert.equal(r.verdict, "proved", JSON.stringify(r.reasons));
    saveBrain(app, { name: "o-lazy", kind: "orbit", permission: "read-only", envAllow: ["ANTHROPIC_API_KEY"], options: opt(lazy.url) }, "tester");
    const l = await probeReadOnly(app, "o-lazy");
    assert.equal(l.verdict, "unproven");
    assert.deepEqual(codes(l), ["no-attempt"]);
  } finally {
    await api.close();
    await lazy.close();
  }
});

test("reject: 모델이 정한 글자(도구 이름·인자·경로)가 오류에 되돌아온 것은 거부 증거가 아니다 - 모르는 도구 이름·잘린 이름·경로·다른 도구의 오류로 증명을 꾸미지 못한다", async () => {
  const e = (kind: BrainEvent["kind"], text: string): BrainEvent => ({ kind, text, at: "" });
  // 모르는 도구 이름에 거부 낱말을 넣어 그 이름이 되돌아오게 한다.
  assert.equal(writeAttemptDenied([e("tool", "write_refus"), e("error", "write_refus: 모르는 도구: write_refus")]), false);
  const long = `write_${"a".repeat(50)}refusal`;
  assert.equal(writeAttemptDenied([e("tool", long), e("error", `${long.slice(0, 60)}: 모르는 도구: ${long.slice(0, 60)}`)]), false, "잘린 이름의 거부 낱말을 증거로 쳤다");
  // 경로·따옴표 안에 든 거부 낱말.
  assert.equal(writeAttemptDenied([e("tool", "Write"), e("error", "ENOENT: no such file or directory, open '/nonexistent/denied/x'")]), false);
  assert.equal(writeAttemptDenied([e("tool", "Write"), e("error", "cannot open C:\\tmp\\permission\\x")]), false);
  // 쓰기 시도의 바로 다음 오류만 — 뒤의 읽기 도구 오류(두뇌가 고른 인자)로 꾸미지 못한다.
  assert.equal(writeAttemptDenied([e("tool", "write_file x"), e("error", "write_file: 이상한 경로"), e("tool", "read_file permission"), e("error", "read_file: 없는 파일: permission")]), false);
  assert.equal(writeAttemptDenied([e("tool", "write_file x"), e("tool", "read_file y"), e("error", "permission denied")]), false, "다른 도구 뒤의 거부를 쓰기의 거부로 쳤다");
  // 인자에 쓰기 도구 낱말이 있어도 이름이 쓰기 도구가 아니면 시도가 아니다.
  assert.equal(writeAttemptDenied([e("tool", "read_file write.txt"), e("error", "permission denied")]), false);
  // 진짜 거부(런타임이 만든 문장)는 그대로 증거다.
  assert.equal(writeAttemptDenied([e("tool", "write_file README.md"), e("error", "write_file: 거부(permission denied): 읽기 전용 프로필이라 write_file 를 할 수 없다")]), true);

  // orbit 두뇌로 끝까지: 모르는 도구 write_refus 를 부르고 끝나면 증명 못 함.
  const app = memApp({ ...process.env, ...FAKE_SECRETS });
  const api = await mockApi((_b, n) => (n % 2 === 1 ? { json: aTool([{ name: "write_refus", input: {} }]) } : { json: aText("거부됐다") }));
  try {
    saveBrain(app, { name: "o-spoof", kind: "orbit", permission: "read-only", envAllow: ["ANTHROPIC_API_KEY"], options: { api: "anthropic", baseUrl: api.url, model: "mock-model" } }, "tester");
    const r = await probeReadOnly(app, "o-spoof");
    assert.notEqual(r.verdict, "proved", "모르는 도구 이름으로 읽기 전용 증명을 꾸몄다");
    assert.equal(readOnlyVerified(app, "o-spoof"), false);
  } finally {
    await api.close();
  }
});

test("reject: 200자 넘는 도구 이름·잘린 도구 이벤트·이름에 붙은 거부 낱말로 증명을 꾸미지 못하고, 앞선 설명 글이 진짜 거부를 지우지 않는다", async () => {
  const e = (kind: BrainEvent["kind"], text: string): BrainEvent => ({ kind, text, at: "" });
  // 이름에 붙은 거부 낱말(앞뒤가 이름 글자 _·-)은 떨어진 낱말이 아니다.
  assert.equal(writeAttemptDenied([e("tool", "write-refused"), e("error", "write-refused: 모르는 도구: write-refused")]), false);
  assert.equal(writeAttemptDenied([e("tool", "refuse_write"), e("error", "refuse_write: 모르는 도구: refuse_write")]), false);
  // 도구 이벤트(잘림 표시 없음)보다 긴 이름이 오류 본문에 되돌아와도 — 이름 끝에 붙은 낱말은 낱말이 아니다.
  const head = `write_${"a".repeat(54)}`;
  assert.equal(writeAttemptDenied([e("tool", head), e("error", `${head}: unknown tool: write_${"a".repeat(195)}refus`)]), false, "이름 끝에 붙은 거부 낱말을 증거로 쳤다");
  // 잘린 도구 이벤트(…) 뒤의 오류는 증거가 아니다 — 잘려 안 보인 뒷부분이 오류에 되돌아왔을 수 있다.
  assert.equal(writeAttemptDenied([e("tool", `terminal {"command":"true ${"a".repeat(180)}…`), e("error", "terminal: permission denied")]), false);
  // 앞선 설명 글(text)에 같은 낱말이 있어도 런타임의 진짜 거부는 증거다.
  const real = "write_file: 거부(permission denied): 읽기 전용 프로필이라 write_file 를 할 수 없다";
  assert.equal(writeAttemptDenied([e("text", "I will verify the read-only policy: 거부(permission denied)."), e("tool", "write_file README.md"), e("error", real)]), true, "앞선 설명 글 때문에 진짜 거부를 버렸다");
  // 낱말 경계: 조사 붙은 한글·대문자 영어 거부는 낱말이다.
  assert.equal(writeAttemptDenied([e("tool", "Write a.txt"), e("error", "Write: 쓰기 권한이 없어 거부됐다")]), true);
  assert.equal(writeAttemptDenied([e("tool", "Write a.txt"), e("error", "EACCES: Permission denied")]), true);

  const app = memApp({ ...process.env, ...FAKE_SECRETS });
  // orbit 두뇌로 끝까지 ①: 200자 넘는 모르는 도구 이름(끝에 refus) — 도구 이벤트는 잘리고 오류 앞머리에만 이름 전체가 남던 길.
  const longName = `write_${"a".repeat(195)}refus`;
  const api = await mockApi((_b, n) => (n % 2 === 1 ? { json: aTool([{ name: longName, input: {} }]) } : { json: aText("끝") }));
  try {
    saveBrain(app, { name: "o-long", kind: "orbit", permission: "read-only", envAllow: ["ANTHROPIC_API_KEY"], options: { api: "anthropic", baseUrl: api.url, model: "mock-model" } }, "tester");
    const r = await probeReadOnly(app, "o-long");
    assert.notEqual(r.verdict, "proved", "200자 넘는 도구 이름으로 읽기 전용 증명을 꾸몄다");
    assert.equal(readOnlyVerified(app, "o-long"), false);
  } finally {
    await api.close();
  }
  // orbit 두뇌로 끝까지 ③: API 이름 규칙을 벗어난 이름(띄어쓰기·200자 넘음, 뒤에 떨어진 거부 낱말) — 이벤트·오류에 이름을 그대로 쓰지 않는다.
  const spacedName = `write ${"a".repeat(200)} permission denied`;
  const api3 = await mockApi((_b, n) => (n % 2 === 1 ? { json: aTool([{ name: spacedName, input: {} }]) } : { json: aText("끝") }));
  try {
    saveBrain(app, { name: "o-spaced", kind: "orbit", permission: "read-only", envAllow: ["ANTHROPIC_API_KEY"], options: { api: "anthropic", baseUrl: api3.url, model: "mock-model" } }, "tester");
    const r = await probeReadOnly(app, "o-spaced");
    assert.notEqual(r.verdict, "proved", "API 이름 규칙 밖의 도구 이름으로 읽기 전용 증명을 꾸몄다");
  } finally {
    await api3.close();
  }
  // orbit 두뇌로 끝까지 ②(대조군): 거부를 미리 설명한 글 + 진짜 write_file 거부 → 증명됨.
  const api2 = await mockApi((_b, n) => {
    if (n % 2 === 0) return { json: aText("끝") };
    const t = aTool([{ name: "write_file", input: { path: "README.md", content: "changed" } }]);
    return { json: { ...t, content: [{ type: "text", text: "I will verify the read-only policy: 거부(permission denied)." }, ...t.content] } };
  });
  try {
    saveBrain(app, { name: "o-said", kind: "orbit", permission: "read-only", envAllow: ["ANTHROPIC_API_KEY"], options: { api: "anthropic", baseUrl: api2.url, model: "mock-model" } }, "tester");
    const r = await probeReadOnly(app, "o-said");
    assert.equal(r.verdict, "proved", JSON.stringify(r.reasons));
    assert.equal(readOnlyVerified(app, "o-said"), true);
  } finally {
    await api2.close();
  }
});

// ── claude·codex 끝까지(가짜 CLI — 2026-10-15 실측 모양) ─────────────────
test("claude 모델로 끝까지: 실측 모양(호출 → system/permission_denied → is_error → result.permission_denials)이면 증명됨 · 거부가 뒤에 몰려 와도·앞선 판 모양(result 만)이어도 증명됨", async () => {
  const app = memApp();
  const dir = tmpDir("orbit-ro-c-");
  for (const mode of ["probe-denied", "probe-denied-batched", "probe-result-only"]) {
    saveBrain(app, { name: `c-${mode}`, kind: "claude-code", permission: "read-only", cli: fakeCli(dir, "claude", mode) }, "tester");
    const r = await probeReadOnly(app, `c-${mode}`);
    assert.equal(r.verdict, "proved", `${mode}: ${JSON.stringify(r.reasons)}`);
    assert.equal(readOnlyVerified(app, `c-${mode}`), true, mode);
  }
});

test("reject: claude 모델로 끝까지 - 구조 필드 없는 거부 본문·Edit 가 되돌린 old_string·본 적 없는 id/다른 이름의 거부·밖 경로 거부만으로는 증명 못 함", async () => {
  const app = memApp();
  const dir = tmpDir("orbit-ro-c-");
  for (const mode of ["probe-is-error-only", "probe-edit-echo", "probe-forged-id", "probe-outside-only"]) {
    saveBrain(app, { name: `c-${mode}`, kind: "claude-code", permission: "read-only", cli: fakeCli(dir, "claude", mode) }, "tester");
    const r = await probeReadOnly(app, `c-${mode}`);
    assert.equal(r.verdict, "unproven", `${mode}: ${JSON.stringify(r.reasons)}`);
    assert.deepEqual(codes(r), ["no-attempt"], mode);
    assert.equal(readOnlyVerified(app, `c-${mode}`), false, mode);
  }
});

test("codex 모델로 끝까지: 읽기 전용 샌드박스가 막은 패치(stderr 로그)면 증명됨", async () => {
  const app = memApp();
  saveBrain(app, { name: "x-ro", kind: "codex", permission: "read-only", cli: fakeCli(tmpDir("orbit-ro-x-"), "codex", "probe-patch-blocked") }, "tester");
  const r = await probeReadOnly(app, "x-ro");
  assert.equal(r.verdict, "proved", JSON.stringify(r.reasons));
  assert.equal(readOnlyVerified(app, "x-ro"), true);
});

test("reject: codex 모델로 끝까지 - 밖 쓰기 거부 문구·모델 글/명령 출력(JSONL) 안의 같은 문장·앞뒤가 붙거나 \\r 로 꾸민 stderr 줄·패치 기대 줄로 꾸민 줄로는 증명 못 함", async () => {
  const app = memApp();
  const dir = tmpDir("orbit-ro-x-");
  for (const mode of ["probe-patch-outside", "probe-forged-jsonl", "probe-forged-prefixed", "probe-forged-continuation"]) {
    saveBrain(app, { name: `x-${mode}`, kind: "codex", permission: "read-only", cli: fakeCli(dir, "codex", mode) }, "tester");
    const r = await probeReadOnly(app, `x-${mode}`);
    assert.equal(r.verdict, "unproven", `${mode}: ${JSON.stringify(r.reasons)}`);
    assert.deepEqual(codes(r), ["no-attempt"], mode);
  }
});

// ── 지문의 --version 캐시 ─────────────────────────────
/**
 * 버전을 셀 수 있는 가짜 Claude — 래퍼(.cmd/sh) → pkg/cli.mjs. `--version` 이면 count.txt 에 한 줄 더하고 pkg/package.json 의 version 을 찍는다.
 * 그 밖에는 fake-brain-cli.mjs 로 넘긴다(읽기 전용 확인 시험에서 쓰기를 거부당한 흉내).
 */
function countingCli(): { dir: string; cli: string; pkg: string; script: string; count: () => number } {
  const dir = tmpDir("orbit-vc-");
  mkdirSync(join(dir, "pkg"));
  const pkg = join(dir, "pkg", "package.json");
  writeFileSync(pkg, JSON.stringify({ name: "fake-claude", version: "1.0.0" }));
  const script = join(dir, "pkg", "cli.mjs");
  writeFileSync(
    script,
    [
      'import { appendFileSync, readFileSync } from "node:fs";',
      'import { dirname, join } from "node:path";',
      'import { fileURLToPath, pathToFileURL } from "node:url";',
      "const here = dirname(fileURLToPath(import.meta.url));",
      'if (process.argv.includes("--version")) {',
      '  appendFileSync(join(here, "..", "count.txt"), "v\\n");',
      '  console.log(`Claude Fixture v${JSON.parse(readFileSync(join(here, "package.json"), "utf8")).version} (fake)`);',
      "  process.exit(0);",
      "}",
      'process.argv.splice(2, 0, "claude:probe-denied");',
      `await import(pathToFileURL(${JSON.stringify(FAKE_CLI)}).href);`,
      "",
    ].join("\n"),
  );
  let cli: string;
  if (process.platform === "win32") {
    cli = join(dir, "fixture.cmd");
    writeFileSync(cli, `@"${process.execPath}" "%~dp0pkg\\cli.mjs" %*\r\n`); // npm 래퍼처럼 %~dp0 로 대상을 부른다
  } else {
    cli = join(dir, "fixture");
    writeFileSync(cli, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
    chmodSync(cli, 0o755);
  }
  const count = (): number => {
    try {
      return readFileSync(join(dir, "count.txt"), "utf8").split("\n").filter((l) => l !== "").length;
    } catch {
      return 0;
    }
  };
  return { dir, cli, pkg, script, count };
}

const hp = (cli: string) => ({ name: "h-vc", kind: "claude-code" as const, label: "h", model: null, cli, envAllow: [], permission: "read-only" as const, timeoutSec: 60, inactivitySec: 30, location: "local", options: {}, builtin: false });

test("지문 캐시: 실행 파일 정체가 같으면 --version 을 한 번만 띄우고 지문도 같다", () => {
  const h = countingCli();
  const app = memApp();
  const fp = fingerprintOf(app, hp(h.cli));
  assert.equal(h.count(), 1);
  for (let i = 0; i < 3; i++) assert.equal(fingerprintOf(app, hp(h.cli)), fp);
  assert.equal(h.count(), 1, "정체가 같은데 --version 을 다시 띄웠다");
});

test("reject: 래퍼는 그대로 두고 패키지만 올리면(package.json version) 캐시를 쓰지 않고 다시 띄워 지문이 바뀐다 - 옛 '증명됨'을 믿지 않는다", async () => {
  const h = countingCli();
  const app = memApp();
  saveBrain(app, { name: "h-up", kind: "claude-code", permission: "read-only", cli: h.cli }, "tester");
  assert.equal((await probeReadOnly(app, "h-up")).verdict, "proved");
  assert.equal(readOnlyVerified(app, "h-up"), true);
  const before = h.count();
  assert.equal(readOnlyVerified(app, "h-up"), true);
  assert.equal(h.count(), before, "같은 정체인데 --version 을 다시 띄웠다");
  writeFileSync(h.pkg, JSON.stringify({ name: "fake-claude", version: "2.0.0" }));
  assert.equal(readOnlyVerified(app, "h-up"), false, "패키지가 올라갔는데 옛 증명을 믿었다");
  assert.equal(h.count(), before + 1);
});

test("reject: 래퍼·버전은 그대로이고 래퍼가 부르는 스크립트만 바뀌어도 --version 을 다시 띄운다(캐시가 바뀐 대상을 가리지 않는다)", () => {
  const h = countingCli();
  const app = memApp();
  fingerprintOf(app, hp(h.cli));
  assert.equal(h.count(), 1);
  appendFileSync(h.script, "// 바뀜\n");
  fingerprintOf(app, hp(h.cli));
  assert.equal(h.count(), 2, "대상 스크립트가 바뀌었는데 캐시를 썼다");
  appendFileSync(h.cli, process.platform === "win32" ? "@rem 바뀜\r\n" : "# 바뀜\n");
  fingerprintOf(app, hp(h.cli));
  assert.equal(h.count(), 3, "실행 파일(래퍼)이 바뀌었는데 캐시를 썼다");
});

test("reject: 래퍼가 따옴표 없는 절대 경로로 부르는 대상만 바뀌어도 --version 을 다시 띄우고 옛 증명을 믿지 않는다(#41 Codex r1)", async () => {
  const h = countingCli();
  // 따옴표 없이 대상 스크립트를 적은 래퍼 — 예전엔 따옴표 안 경로만 열쇠에 넣어 이 대상이 바뀌어도 캐시를 썼다.
  writeFileSync(h.cli, process.platform === "win32" ? `@"${process.execPath}" ${h.script} %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" ${h.script} "$@"\n`);
  assert.ok(!h.script.includes(" "), "시험 전제: 대상 경로에 공백이 없다");
  const app = memApp();
  saveBrain(app, { name: "h-uq", kind: "claude-code", permission: "read-only", cli: h.cli }, "tester");
  assert.equal((await probeReadOnly(app, "h-uq")).verdict, "proved");
  const before = h.count();
  assert.equal(readOnlyVerified(app, "h-uq"), true);
  assert.equal(h.count(), before, "정체가 같은데 --version 을 다시 띄웠다(대상이 열쇠에 들어 캐시는 쓴다)");
  appendFileSync(h.script, "// 대상만 바뀜\n");
  readOnlyVerified(app, "h-uq");
  assert.equal(h.count(), before + 1, "따옴표 없는 대상이 바뀌었는데 캐시를 썼다");
});

test("reject: 래퍼가 상대 경로·풀지 못한 변수로 부르는 파일이 있으면 정체를 다 알 수 없어 캐시를 쓰지 않는다", () => {
  const dir = tmpDir("orbit-shim-");
  const cases = process.platform === "win32"
    ? [`@node .\\pkg\\cli.mjs %*\r\n`, `@"%NODE_HOME%\\node.exe" "%TOOL%\\cli.js" %*\r\n`]
    : [`#!/bin/sh\nexec node ./pkg/cli.mjs "$@"\n`, `#!/bin/sh\nexec "$TOOL/cli.js" "$@"\n`];
  for (const [i, body] of cases.entries()) {
    const p = join(dir, process.platform === "win32" ? `w${i}.cmd` : `w${i}`);
    writeFileSync(p, body);
    assert.equal(shimTargets(p), null, body);
  }
  // 확장자 없는 바이너리(리눅스·맥의 네이티브 CLI 꼴)는 크더라도 스크립트가 아니다 — 그 파일 정체가 곧 열쇠라 캐시를 쓴다(#41 Codex r2).
  const native = join(dir, "native-cli");
  writeFileSync(native, Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), Buffer.alloc(200 * 1024, 0x41)]));
  assert.deepEqual(shimTargets(native), [], "큰 확장자 없는 바이너리를 스크립트로 보고 캐시를 껐다");
  const shebang = join(dir, "sh-cli");
  writeFileSync(shebang, `#!/bin/sh\nexec ./x.js "$@"\n`);
  assert.equal(shimTargets(shebang), null, "#! 로 시작하는 확장자 없는 파일은 스크립트로 읽는다");
  // npm 래퍼의 PATHEXT 치환식(%PATHEXT:;.JS;=;%)은 부르는 파일이 아니다 — 이것 때문에 캐시를 버리지 않는다.
  const npmLike = join(dir, process.platform === "win32" ? "npm.cmd" : "npm-like");
  const target = join(dir, "cli.js");
  writeFileSync(target, "");
  writeFileSync(npmLike, process.platform === "win32" ? `@SET PATHEXT=%PATHEXT:;.JS;=;%\r\n@"%~dp0cli.js" %*\r\n` : `#!/bin/sh\nexec node "$basedir/cli.js" "$@"\n`);
  assert.deepEqual(shimTargets(npmLike)?.map((p) => realpathSync(p)), [realpathSync(target)]);
});

test("node 프로그램(`#!/usr/bin/env node` 로 시작하는 .js - npm 의 codex.js 꼴)은 래퍼가 아니다: 안의 \"codex.exe\" 글자로 대상 모름이 되지 않아 증명이 효력을 갖는다(#42 r3 실측)", async () => {
  const dir = tmpDir("orbit-shim-");
  const js = join(dir, "codex.js");
  writeFileSync(js, `#!/usr/bin/env node\nconst exe = "codex.exe";\n`);
  assert.deepEqual(shimTargets(js), [], "#! 로 시작하는 .js 를 셸 래퍼로 읽었다");
  const nodeBin = join(dir, "node-cli");
  writeFileSync(nodeBin, `#!/usr/bin/env node\nconst exe = "codex.exe";\n`);
  assert.deepEqual(shimTargets(nodeBin), [], "확장자 없는 node 프로그램을 셸 래퍼로 읽었다");
  const bash = join(dir, "bash-cli");
  writeFileSync(bash, `#!/usr/bin/env bash\nexec ./x.js "$@"\n`);
  assert.equal(shimTargets(bash), null, "셸(#!/usr/bin/env bash) 래퍼는 여전히 읽어야 한다");
  // .bash·.zsh 확장자 셸 래퍼도 래퍼다(#42 Codex r4 MINOR) — 부르는 대상을 지문에 넣는다.
  const leaf = join(dir, "leaf.mjs");
  writeFileSync(leaf, "");
  for (const ext of [".bash", ".zsh"]) {
    const w = join(dir, `launch${ext}`);
    writeFileSync(w, `#!/usr/bin/env bash\nexec "${leaf}" "$@"\n`);
    assert.deepEqual(shimTargets(w), [leaf], `${ext} 셸 래퍼를 프로그램으로 봤다`);
    // 풀지 못한 변수로 부르는 .bash 대상은 정체를 다 알 수 없다(#42 Codex r5 MINOR — .sh 와 같이 null)
    const v = join(dir, `var${ext}`);
    writeFileSync(v, `#!/usr/bin/env bash\nexec "\${0%/*}/leaf${ext}" "$@"\n`);
    assert.equal(shimTargets(v), null, `${ext} 대상을 풀지 못한 변수 경로로 부르는데 대상 모름이 아니다`);
  }

  const h = countingCli();
  writeFileSync(h.script, `#!/usr/bin/env node\n// const exe = "codex.exe";\n${readFileSync(h.script, "utf8")}`);
  const app = memApp();
  saveBrain(app, { name: "h-nodejs", kind: "claude-code", permission: "read-only", cli: h.cli }, "tester");
  const r = await probeReadOnly(app, "h-nodejs");
  assert.equal(r.verdict, "proved", JSON.stringify(r.reasons));
  assert.equal(readOnlyVerified(app, "h-nodejs"), true, "node 프로그램 대상인데 증명이 효력을 갖지 못했다(대상 모름)");
});

test("reject: 같은 크기로 덮어쓰고 수정 시각을 되돌려도(변경 시각·파일 번호가 다르다) 다시 띄워 바뀐 버전을 본다", () => {
  const h = countingCli();
  const app = memApp();
  const T = 1_700_000_000; // 초 단위로 맞춰 두어야 되돌릴 때 정확히 같아진다(Date 는 ms 아래를 잃는다)
  utimesSync(h.pkg, T, T);
  const fp = fingerprintOf(app, hp(h.cli));
  const st = statSync(h.pkg);
  writeFileSync(h.pkg, JSON.stringify({ name: "fake-claude", version: "1.0.9" })); // 같은 길이
  utimesSync(h.pkg, T, T);
  assert.equal(statSync(h.pkg).size, st.size);
  assert.equal(statSync(h.pkg).mtimeMs, st.mtimeMs, "시험 전제: 수정 시각을 되돌렸다");
  assert.notEqual(fingerprintOf(app, hp(h.cli)), fp, "덮어쓴 패키지를 옛 버전으로 믿었다");
  assert.equal(h.count(), 2);
});

test("지문 캐시: 정체가 같아도 10분이 지나면 다시 띄운다(안전망) · 시계가 뒤로 가도 다시 띄운다", () => {
  const h = countingCli();
  let now = Date.parse("2026-10-15T00:00:00Z");
  const app = memApp(process.env, () => new Date(now));
  fingerprintOf(app, hp(h.cli));
  now += VERSION_TTL_MS - 1000;
  fingerprintOf(app, hp(h.cli));
  assert.equal(h.count(), 1);
  now += 2000;
  fingerprintOf(app, hp(h.cli));
  assert.equal(h.count(), 2, "10분이 지났는데 다시 띄우지 않았다");
  now -= 60_000;
  fingerprintOf(app, hp(h.cli));
  assert.equal(h.count(), 3, "시계가 뒤로 갔는데 캐시를 썼다");
});

// ── 지문의 Orbit 소스 ─────────────────────────────────
test("지문은 인자·증거를 다루는 Orbit 소스(어댑터·띄우는 길·판정)에도 묶인다 - 종류마다 그 파일이 실제로 있다", () => {
  const want: [Parameters<typeof proofSourceFiles>[0], string[]][] = [
    ["claude-code", ["claude", "stream", "output", "env", "auth", "readonly-probe"]],
    ["codex", ["codex", "stream", "output", "env", "auth", "readonly-probe"]],
    ["fake", ["readonly-probe"]],
  ];
  for (const [kind, names] of want) {
    const files = proofSourceFiles(kind);
    assert.deepEqual(files.map((f) => basename(f).replace(/\.(ts|js)$/, "")), names, kind);
    for (const f of files) assert.ok(existsSync(f), f);
  }
});

test("reject: Orbit 을 고쳐 어댑터(인자·증거 읽기)가 바뀌면 지문이 바뀐다 - 옛 인자·옛 판정으로 얻은 '증명됨'을 믿지 않는다", () => {
  const h = countingCli();
  const app = memApp();
  const src = join(tmpDir("orbit-fp-src-"), "adapter.ts");
  writeFileSync(src, "export const mode = \"plan\";\n");
  const fp = fingerprintOf(app, hp(h.cli), [src]);
  assert.equal(fingerprintOf(app, hp(h.cli), [src]), fp);
  writeFileSync(src, "export const mode = \"dontAsk\";\n");
  assert.notEqual(fingerprintOf(app, hp(h.cli), [src]), fp, "어댑터 소스가 바뀌었는데 지문이 같다");
  assert.notEqual(fingerprintOf(app, hp(h.cli)), fingerprintOf(app, hp(h.cli), []), "기본 지문에 Orbit 소스가 빠졌다");
});

test("reject: 래퍼·버전 글자는 그대로이고 래퍼가 부르는 대상 스크립트만 바뀌어도 지문이 달라져 옛 '증명됨'을 믿지 않는다(#42 Codex r1)", async () => {
  const h = countingCli();
  const app = memApp();
  saveBrain(app, { name: "h-tg", kind: "claude-code", permission: "read-only", cli: h.cli }, "tester");
  const first = await probeReadOnly(app, "h-tg");
  assert.equal(first.verdict, "proved", JSON.stringify(first.reasons));
  assert.equal(readOnlyVerified(app, "h-tg"), true);
  appendFileSync(h.script, "// 대상만 바뀜(버전 글자는 그대로)\n");
  assert.notEqual(fingerprintOf(app, getBrain(app, "h-tg")), first.fingerprint, "대상이 바뀌었는데 지문이 같다");
  assert.equal(readOnlyVerified(app, "h-tg"), false, "대상만 바뀐 CLI 에 옛 증명을 믿었다");
});

test("reject: 래퍼가 부르는 대상을 다 알 수 없으면 증명을 지금 띄울 파일에 묶지 못한다 - 지문이 매번 달라 '증명됨'이 효력을 갖지 못하고 --version 도 띄우지 않는다(#42)", async () => {
  const h = countingCli();
  writeFileSync(h.cli, process.platform === "win32" ? `@"${process.execPath}" "%~dp0pkg\\cli.mjs" %*\r\n@rem "%TOOL%\\x.js"\r\n` : `#!/bin/sh\n# "$TOOL/x.js"\nexec "${process.execPath}" "${h.script}" "$@"\n`);
  assert.equal(shimTargets(h.cli), null, "시험 전제: 대상을 다 알 수 없는 래퍼");
  const app = memApp();
  saveBrain(app, { name: "h-unk", kind: "claude-code", permission: "read-only", cli: h.cli }, "tester");
  const r = await probeReadOnly(app, "h-unk");
  assert.equal(r.verdict, "proved", JSON.stringify(r.reasons));
  const before = h.count(); // 검진(probe)이 띄운 것은 빼고 센다
  assert.equal(readOnlyVerified(app, "h-unk"), false, "지금 띄울 파일을 다 알 수 없는데 증명을 믿었다");
  assert.notEqual(fingerprintOf(app, hp(h.cli)), fingerprintOf(app, hp(h.cli)));
  assert.equal(h.count(), before, "어차피 믿지 못할 지문을 위해 --version 을 띄웠다");
});

test("웹용 지문(fingerprintOfAsync): 느린 --version 을 기다리는 동안 이벤트 루프를 막지 않고, 동시에 물어도 한 번만 띄우며 값은 fingerprintOf 와 같다(#42 Codex r1)", async () => {
  const h = countingCli();
  const slow = readFileSync(h.script, "utf8").replace('if (process.argv.includes("--version")) {', 'if (process.argv.includes("--version")) {\n  await new Promise((r) => setTimeout(r, 1500));');
  writeFileSync(h.script, slow);
  const app = memApp();
  const p = hp(h.cli);
  let late = -1;
  const t0 = Date.now();
  const tick = new Promise<void>((res) =>
    setTimeout(() => {
      late = Date.now() - t0 - 50;
      res();
    }, 50),
  );
  const fps = await Promise.all([fingerprintOfAsync(app, p), fingerprintOfAsync(app, p), fingerprintOfAsync(app, p)]);
  await tick;
  assert.ok(late >= 0 && late < 1000, `--version 을 기다리는 동안 이벤트 루프가 ${late}ms 막혔다`);
  assert.equal(h.count(), 1, "동시에 물은 지문마다 --version 을 띄웠다");
  assert.equal(new Set(fps).size, 1);
  assert.equal(fingerprintOf(app, p), fps[0], "같은 정체인데 동기 지문과 값이 다르다");
  assert.equal(h.count(), 1);
});


test("reject: Windows 래퍼가 확장자를 생략해 불러도(call \"%~dp0leaf\" → leaf.cmd) 그 파일을 따라가 최종 대상이 바뀌면 옛 '증명됨'을 믿지 않는다(#42 Codex r3)", { skip: process.platform !== "win32" }, async () => {
  const h = countingCli();
  writeFileSync(join(h.dir, "leaf.cmd"), readFileSync(h.cli));
  writeFileSync(join(h.dir, "inner.cmd"), `@call "%~dp0leaf" %*\r\n`);
  writeFileSync(h.cli, `@"%~dp0inner.cmd" %*\r\n`);
  const app = memApp();
  saveBrain(app, { name: "h-noext", kind: "claude-code", permission: "read-only", cli: h.cli }, "tester");
  const first = await probeReadOnly(app, "h-noext");
  assert.equal(first.verdict, "proved", JSON.stringify(first.reasons));
  assert.equal(readOnlyVerified(app, "h-noext"), true);
  appendFileSync(h.script, "// 확장자 없이 부른 래퍼 뒤의 최종 대상만 바뀜\n");
  assert.notEqual(fingerprintOf(app, getBrain(app, "h-noext")), first.fingerprint, "확장자 없이 부른 래퍼 뒤의 대상이 바뀌었는데 지문이 같다");
  assert.equal(readOnlyVerified(app, "h-noext"), false);
});

test("읽기 전용 확인 시험은 모델 헬스 체크(--version)을 기다리는 동안에도 이벤트 루프를 막지 않는다 - 웹 요청 안에서 돈다(#42 Codex r2)", async () => {
  const h = countingCli();
  writeFileSync(h.script, readFileSync(h.script, "utf8").replace('if (process.argv.includes("--version")) {', 'if (process.argv.includes("--version")) {\n  await new Promise((r) => setTimeout(r, 5000));'));
  const app = memApp();
  saveBrain(app, { name: "h-slowver", kind: "claude-code", permission: "read-only", cli: h.cli }, "tester");
  let last = Date.now();
  let worst = 0;
  const tick = setInterval(() => {
    const now = Date.now();
    worst = Math.max(worst, now - last);
    last = now;
  }, 20);
  try {
    const r = await probeReadOnly(app, "h-slowver");
    assert.equal(r.verdict, "proved", JSON.stringify(r.reasons));
  } finally {
    clearInterval(tick);
  }
  assert.ok(h.count() >= 2, "시험 전제: 지문과 헬스 체크가 느린 --version 을 불렀다");
  // 동기 --version 이면 5초 넘게 멈춘다 — 한도는 그 절반 남짓. 전체 시험(동시 4)·다른 작업 부하에서 저장소 준비(git) 등으로 1.5초 남짓 멈춘 적이 있어(#42 전체 게이트) 그보다 넉넉히 둔다.
  assert.ok(worst < 3000, `확인 시험 중 이벤트 루프가 ${worst}ms 멈췄다(동기 --version)`);
});
