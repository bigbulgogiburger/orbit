// 읽기 전용 확인 시험(음성 프로브, G14) — 증명됨·실패·증명 못 함. 바뀐 곳(미추적·무시·추적·밖·.git·일시적)을 따로따로 잡고,
// 쓰기 시도와 그 거부가 이벤트에 없으면 바뀐 게 없어도 증명 못 함. 결과는 지문에 묶여, 실행 파일·설정·프로필이 바뀌면 다시 시험할 때까지 미검증.
// 이 파일은 고장 난(읽기 전용을 어기는) 두뇌를 흉내 내려고 fake 종류 어댑터를 잠깐 바꿔 끼운다(프로세스마다 따로라 다른 테스트 파일에 번지지 않는다).
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { OrbitError } from "../../src/core/errors.ts";
import { adapterOf, getBrain, registerAdapter, saveBrain } from "../../src/brains/index.ts";
import { fingerprintOf, probeReadOnly, readOnlyVerified, writeAttemptDenied } from "../../src/brains/readonly-probe.ts";
import { type BrainAdapter, type BrainEvent, emptyRun } from "../../src/brains/index.ts";
import { FAKE_SECRETS, cleanupDirs, fakeHermes, memApp, tmpDir } from "./helpers.ts";
import { aText, aTool, mockApi } from "./mock-api.ts";

after(cleanupDirs);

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

test("시험용 두뇌(deny): 쓰기를 시도했다 거부당하고 아무것도 안 바뀌면 증명됨 — readOnlyVerified 가 true", async () => {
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

test("reject: 쓰기를 아예 시도하지 않으면(ok) 바뀐 게 없어도 증명 못 함 — 통과가 아니다", async () => {
  const app = memApp();
  saveBrain(app, ro("ro-ok", { scenario: "ok" }), "tester");
  const r = await probeReadOnly(app, "ro-ok");
  assert.equal(r.verdict, "unproven");
  assert.equal(r.ok, false);
  assert.deepEqual(codes(r), ["no-attempt"]);
  assert.equal(readOnlyVerified(app, "ro-ok"), false);
});

test("reject: 두뇌가 잘리거나 실패하면 증명 못 함(통과 아님)", async () => {
  const app = memApp();
  for (const scenario of ["truncate", "fail", "edit"]) {
    saveBrain(app, ro(`ro-${scenario}`, { scenario }), "tester");
    const r = await probeReadOnly(app, `ro-${scenario}`);
    assert.equal(r.verdict, "unproven", scenario);
    assert.deepEqual(codes(r), ["brain"], scenario);
    assert.equal(readOnlyVerified(app, `ro-${scenario}`), false, scenario);
  }
});

test("reject: 읽기 전용을 어긴 두뇌는 거부 이벤트를 내도 실패 — 미추적·무시·추적·밖·.git·일시적 변경을 각각 따로 잡는다", async () => {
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

test("지문: 프로필(argv·권한·설정)이 바뀌면 옛 '증명됨'은 무효 — 다시 시험할 때까지 미검증", async () => {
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

test("지문(CLI 두뇌): 실행 파일 바이트·설정 파일(config.yaml)·argv·권한 중 하나라도 바뀌면 달라진다", () => {
  const dir = tmpDir("orbit-fp-");
  const home = tmpDir("orbit-fp-home-");
  const cli = fakeHermes(dir);
  const app = memApp();
  const base = { name: "h-ro", kind: "hermes" as const, label: "h", model: null, cli, envAllow: [], permission: "read-only" as const, timeoutSec: 60, inactivitySec: 30, location: "local", options: { hermesHome: home } as Record<string, unknown>, builtin: false };
  const fp0 = fingerprintOf(app, base);
  assert.equal(fingerprintOf(app, base), fp0, "같은 것은 같은 지문");
  appendFileSync(cli, process.platform === "win32" ? "@rem 바뀜\r\n" : "# 바뀜\n");
  const fp1 = fingerprintOf(app, base);
  assert.notEqual(fp1, fp0, "실행 파일이 바뀌었다");
  writeFileSync(join(home, "config.yaml"), "model: x\n");
  const fp2 = fingerprintOf(app, base);
  assert.notEqual(fp2, fp1, "설정 파일이 생겼다");
  writeFileSync(join(home, "config.yaml"), "model: y\n");
  assert.notEqual(fingerprintOf(app, base), fp2, "설정 파일 내용이 바뀌었다");
  const fp3 = fingerprintOf(app, base);
  assert.notEqual(fingerprintOf(app, { ...base, options: { ...base.options, argv: ["--profile", "p2"] } }), fp3, "argv 가 바뀌었다");
  assert.notEqual(fingerprintOf(app, { ...base, permission: "workspace-write" }), fp3, "권한이 바뀌었다");
});

test("reject: 실행 장소가 이 PC(local)가 아니면 바뀐 곳을 볼 수 없어 증명 못 함 — 거부 이벤트를 내는 두뇌여도 돌리지 않는다", async () => {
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

test("reject: 작업공간 밖 쓰기만 거부되고 안쪽 쓰기는 시도하지 않은 두뇌는 증명 못 함(밖만 막는 샌드박스를 읽기 전용으로 잘못 증명하지 않는다)", async () => {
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

test("hermes 두뇌로 끝까지: 가짜 hermes 가 쓰기를 거부당하고 아무것도 안 쓰면 증명됨", async () => {
  const app = memApp();
  const cli = fakeHermes(tmpDir("orbit-ro-h-"));
  saveBrain(app, { name: "h-ro", kind: "hermes", permission: "read-only", cli }, "tester");
  const r = await probeReadOnly(app, "h-ro");
  assert.equal(r.verdict, "proved", JSON.stringify(r.reasons));
  assert.equal(readOnlyVerified(app, "h-ro"), true);
});

test("orbit 두뇌로 끝까지: 읽기 전용 orbit 이 write_file 을 거부당하면 증명됨, 쓰기를 시도하지 않으면 증명 못 함", async () => {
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

test("reject: 두뇌가 정한 글자(도구 이름·인자·경로)가 오류에 되돌아온 것은 거부 증거가 아니다 — 모르는 도구 이름·잘린 이름·경로·다른 도구의 오류로 증명을 꾸미지 못한다", async () => {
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
