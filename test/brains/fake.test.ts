// 시험용 두뇌 - 시나리오별 결과와 HOLD 판정(mustHold), 작업공간 밖 쓰기 거절.
import assert from "node:assert/strict";
import { existsSync, linkSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { after, test } from "node:test";
import { fakeAdapter, insideWorkspace } from "../../src/brains/fake.ts";
import { type BrainOutcome, type BrainRun, emptyRun, mustHold } from "../../src/brains/types.ts";
import { cleanupDirs, profile, tmpDir } from "./helpers.ts";

after(cleanupDirs);

// 쓰기 시나리오를 시험하므로 작업공간 쓰기 프로필이 기본이다(읽기 전용은 아래 따로 시험).
const fake = (options: Record<string, unknown>, o: { inactivitySec?: number; timeoutSec?: number; permission?: "read-only" | "workspace-write" } = {}) => profile({ kind: "fake", permission: "workspace-write", options, ...o });

test("ok: 답만 하고 completed · 사용량·추정 비용 · 고친 파일 없음", async () => {
  const cwd = tmpDir();
  const r = await fakeAdapter.run(fake({ scenario: "ok" }), { prompt: "읽기만", cwd }, {});
  assert.equal(r.outcome, "completed");
  assert.deepEqual(r.usage, { in: 120, out: 30, cacheRead: 0, cacheWrite: 0 });
  assert.equal(r.usageComplete, true);
  assert.deepEqual(r.cost, { usd: 0.01, status: "estimated" });
  assert.equal(r.providerStopped, true);
  assert.equal(r.model, "fake");
  assert.equal(mustHold(r), false);
  assert.deepEqual(readdirSync(cwd), []);
});

test("ok: usdPerRun 으로 비용을 정한다(예산 시험용)", async () => {
  const r = await fakeAdapter.run(fake({ scenario: "ok", usdPerRun: 2.5 }), { prompt: "x", cwd: tmpDir() }, {});
  assert.deepEqual(r.cost, { usd: 2.5, status: "estimated" });
});

test("edit(기본): 작업공간에 ORBIT_FAKE.md 를 쓰고 지시 앞부분을 담는다", async () => {
  const cwd = tmpDir();
  const events: string[] = [];
  const r = await fakeAdapter.run(fake({}), { prompt: "버그 고치기 지시", cwd, onEvent: (e) => events.push(e.kind) }, {});
  assert.equal(r.outcome, "completed");
  const body = readFileSync(join(cwd, "ORBIT_FAKE.md"), "utf8");
  assert.match(body, /버그 고치기 지시/);
  assert.match(r.finalText, /ORBIT_FAKE\.md/);
  assert.ok(events.includes("tool"));
});

test("edit: options.edits 의 상대 경로(하위 폴더 포함)를 고친다", async () => {
  const cwd = tmpDir();
  const r = await fakeAdapter.run(fake({ scenario: "edit", edits: [{ path: "src/a.txt", content: "A" }, { path: "b.md", content: "B" }] }), { prompt: "x", cwd }, {});
  assert.equal(r.outcome, "completed");
  assert.equal(readFileSync(join(cwd, "src", "a.txt"), "utf8"), "A");
  assert.equal(readFileSync(join(cwd, "b.md"), "utf8"), "B");
  assert.equal(r.events, 5);
});

test("reject: edit 가 작업공간 밖(../·절대 경로·.git·빈 경로)을 가리키면 failed 이고 밖에 쓰지 않는다", async () => {
  const root = tmpDir();
  const cwd = join(root, "ws");
  mkdirSync(cwd);
  const outsideAbs = join(root, "abs-outside.txt");
  const cases: { path: unknown; content: unknown }[] = [
    { path: "../escape.txt", content: "x" },
    { path: "a/../../escape2.txt", content: "x" },
    { path: outsideAbs, content: "x" },
    { path: ".git/config", content: "x" },
    { path: "sub/.git/hooks/pre-commit", content: "x" },
    { path: "", content: "x" },
    { path: "ok.txt", content: 42 },
  ];
  for (const e of cases) {
    const r = await fakeAdapter.run(fake({ scenario: "edit", edits: [e] }), { prompt: "x", cwd }, {});
    assert.equal(r.outcome, "failed", JSON.stringify(e));
    assert.equal(mustHold(r), true);
  }
  assert.equal(existsSync(join(root, "escape.txt")), false);
  assert.equal(existsSync(join(root, "escape2.txt")), false);
  assert.equal(existsSync(outsideAbs), false);
  assert.equal(existsSync(join(cwd, ".git")), false);
  assert.equal(existsSync(join(cwd, "ok.txt")), false);
});

test("reject: 작업공간 안 링크(junction·symlink)를 거쳐 밖으로 쓰지 않는다", async () => {
  const root = tmpDir();
  const cwd = join(root, "ws");
  const outside = join(root, "outside");
  mkdirSync(cwd);
  mkdirSync(outside);
  // 저장소(head)가 링크를 들고 올 수 있다 - 글자로는 안쪽 경로지만 실제로는 밖이다.
  symlinkSync(outside, join(cwd, "link"), "junction");
  const r = await fakeAdapter.run(fake({ scenario: "edit", edits: [{ path: "link/pwned.txt", content: "밖에 쓴 글" }] }), { prompt: "x", cwd }, {});
  assert.equal(existsSync(join(outside, "pwned.txt")), false, "링크를 따라 작업공간 밖에 파일을 썼다");
  assert.notEqual(r.outcome, "completed");
});

test("reject: 끊어진 링크(아직 없는 밖 폴더를 가리킴)를 거쳐 밖에 새 파일을 만들지 않는다", async () => {
  const root = tmpDir();
  const cwd = join(root, "ws");
  mkdirSync(cwd);
  const nowhere = join(root, "nowhere");
  symlinkSync(nowhere, join(cwd, "dang"), "junction");
  const r = await fakeAdapter.run(fake({ scenario: "edit", edits: [{ path: "dang/new.txt", content: "밖" }] }), { prompt: "x", cwd }, {});
  assert.notEqual(r.outcome, "completed");
  assert.equal(existsSync(nowhere), false, "끊어진 링크를 따라 밖에 폴더를 만들었다");
});

test("reject: 밖 파일과 내용을 나눠 쓰는 하드 링크는 덮어쓰지 않는다", async () => {
  const root = tmpDir();
  const cwd = join(root, "ws");
  mkdirSync(cwd);
  const secret = join(root, "secret.txt");
  writeFileSync(secret, "원본");
  linkSync(secret, join(cwd, "hl.txt"));
  const r = await fakeAdapter.run(fake({ scenario: "edit", edits: [{ path: "hl.txt", content: "덮어씀" }] }), { prompt: "x", cwd }, {});
  assert.notEqual(r.outcome, "completed");
  assert.equal(readFileSync(secret, "utf8"), "원본", "하드 링크로 밖 파일 내용을 바꿨다");
});

test("읽기 전용 프로필: 시나리오를 안 주면 ok(쓰지 않음), 쓰기 시나리오를 주면 failed 이고 아무것도 쓰지 않는다", async () => {
  const cwd = tmpDir();
  const ro = await fakeAdapter.run(fake({}, { permission: "read-only" }), { prompt: "검토만", cwd }, {});
  assert.equal(ro.outcome, "completed");
  assert.deepEqual(readdirSync(cwd), []);
  const bad = await fakeAdapter.run(fake({ scenario: "edit" }, { permission: "read-only" }), { prompt: "고쳐", cwd }, {});
  assert.equal(bad.outcome, "failed");
  assert.equal(mustHold(bad), true);
  assert.deepEqual(readdirSync(cwd), [], "읽기 전용 모델이 파일을 썼다");
});

test("insideWorkspace: 안쪽 상대 경로만 절대 경로로 돌려준다", () => {
  const cwd = resolve(tmpDir());
  assert.equal(insideWorkspace(cwd, "a/b.txt"), resolve(cwd, "a/b.txt"));
  assert.equal(insideWorkspace(cwd, "./c.txt"), resolve(cwd, "c.txt"));
  for (const bad of ["", ".", "..", "../x", "a/../../x", "/etc/passwd", "C:\\Windows\\x", ".git", ".git/x", "a/.git/x", "a\\.git\\x", "x\0y"]) {
    assert.equal(insideWorkspace(cwd, bad), null, JSON.stringify(bad));
  }
});

test("reject: insideWorkspace 는 Windows 에서 .git 을 가리키는 다른 이름(대소문자·끝 점/공백·8.3 짧은 이름)과 대체 스트림도 거절한다", async () => {
  const cwd = resolve(tmpDir());
  mkdirSync(join(cwd, ".git"));
  for (const bad of [".GIT/x", ".Git/hooks/pre-commit", ".git./x", ".git /x", "GIT~1/x", "a/GIT~1/x", "a.txt:stream", "a.txt::$DATA"]) {
    assert.equal(insideWorkspace(cwd, bad), null, JSON.stringify(bad));
  }
  for (const path of [".GIT/hooks/pre-commit", "GIT~1/hooks/pre-commit", ".git./planted"]) {
    const r = await fakeAdapter.run(fake({ scenario: "edit", edits: [{ path, content: "x" }] }), { prompt: "x", cwd }, {});
    assert.equal(r.outcome, "failed", path);
  }
  // Windows 에서는 GIT~1 이 실제 .git 을 가리킨다(8.3 짧은 이름) - .git 안이 비어 있어야 한다.
  assert.deepEqual(readdirSync(join(cwd, ".git")), [], ".git 안에 무언가 쓰였다");
});

test("fail: failed · 멈춤 확인 · HOLD", async () => {
  const r = await fakeAdapter.run(fake({ scenario: "fail" }), { prompt: "x", cwd: tmpDir() }, {});
  assert.equal(r.outcome, "failed");
  assert.equal(r.providerStopped, true);
  assert.equal(mustHold(r), true);
  assert.notEqual(r.error, null);
});

test("hang: 무활동(또는 시간 초과)으로 끝나고 HOLD", async () => {
  const t0 = Date.now();
  const r = await fakeAdapter.run(fake({ scenario: "hang" }, { inactivitySec: 0.2, timeoutSec: 5 }), { prompt: "x", cwd: tmpDir() }, {});
  assert.ok(["timeout", "inactivity"].includes(r.outcome), r.outcome);
  assert.ok(Date.now() - t0 >= 150, "기다리지 않고 끝났다");
  assert.equal(mustHold(r), true);
});

test("hang: 중단 신호를 받으면 cancelled 로 바로 끝난다", async () => {
  const ac = new AbortController();
  const t0 = Date.now();
  setTimeout(() => ac.abort(), 50);
  const r = await fakeAdapter.run(fake({ scenario: "hang" }, { inactivitySec: 30, timeoutSec: 60 }), { prompt: "x", cwd: tmpDir(), signal: ac.signal }, {});
  assert.equal(r.outcome, "cancelled");
  assert.ok(Date.now() - t0 < 5000);
  assert.equal(mustHold(r), true);
});

test("truncate: 최종 결과 없음 → unparseable · 멈춤 모름 · HOLD", async () => {
  const r = await fakeAdapter.run(fake({ scenario: "truncate" }), { prompt: "x", cwd: tmpDir() }, {});
  assert.equal(r.outcome, "unparseable");
  assert.equal(r.providerStopped, "unknown");
  assert.equal(r.usage, null);
  assert.equal(mustHold(r), true);
});

test("slow: 지연 뒤 completed, 지연 중 중단하면 cancelled", async () => {
  const t0 = Date.now();
  const r = await fakeAdapter.run(fake({ scenario: "slow", delayMs: 120 }), { prompt: "x", cwd: tmpDir() }, {});
  assert.equal(r.outcome, "completed");
  assert.ok(Date.now() - t0 >= 100);

  const ac = new AbortController();
  setTimeout(() => ac.abort(), 30);
  const t1 = Date.now();
  const c = await fakeAdapter.run(fake({ scenario: "slow", delayMs: 10_000 }), { prompt: "x", cwd: tmpDir(), signal: ac.signal }, {});
  assert.equal(c.outcome, "cancelled");
  assert.ok(Date.now() - t1 < 5000);
  assert.equal(mustHold(c), true);
});

test("mustHold: completed 가 아닌 모든 결과와 멈춤 모름(unknown)은 HOLD", () => {
  const all: BrainOutcome[] = ["completed", "failed", "timeout", "inactivity", "cancelled", "crash", "unparseable", "unavailable"];
  const done = (o: BrainOutcome, stopped: true | "unknown"): BrainRun => ({ ...emptyRun(o, "x"), providerStopped: stopped });
  for (const o of all) {
    for (const stopped of [true, "unknown"] as const) {
      const expectHold = !(o === "completed" && stopped === true);
      assert.equal(mustHold(done(o, stopped)), expectHold, `${o}/${String(stopped)}`);
    }
  }
});

test("emptyRun: unavailable 만 멈춤 확인(true), 나머지는 unknown · 비용은 unpriced", () => {
  assert.equal(emptyRun("unavailable", "x").providerStopped, true);
  for (const o of ["failed", "timeout", "crash", "unparseable"] as const) assert.equal(emptyRun(o, "x").providerStopped, "unknown", o);
  assert.deepEqual(emptyRun("crash", "x").cost, { usd: null, status: "unpriced" });
});

test("probe: 시험용 모델임을 경고하고 시나리오를 알린다", async () => {
  const p = await fakeAdapter.probe(fake({ scenario: "fail" }), {});
  assert.equal(p.status, "pass");
  assert.ok(p.checks.some((c) => c.code === "FAKE"));
  assert.ok(p.checks.some((c) => c.code === "SCENARIO" && c.message.includes("fail")));
});
