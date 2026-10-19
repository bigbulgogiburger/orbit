import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { constants } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import { signalGate } from "../../src/cli/daemon.ts";
import { cleanupAll, tmp } from "../runner/helpers.ts";

after(cleanupAll);
const bin = new URL("../../bin/orbit.mjs", import.meta.url);

// Windows process.kill(SIGINT)는 콘솔 Ctrl+C가 아니다. 이 대역은 신호 받는 쪽·넘김·종료 코드만 검사한다(실제 콘솔은 Herdr TTY 에서).
function launcher(platform: "win32" | "linux") {
  const exit = {};
  let code: number | undefined;
  const kills: string[] = [];
  const child = Object.assign(new EventEmitter(), { exitCode: null as number | null, signalCode: null as string | null, kill(s: string) { kills.push(s); return true; } });
  let spawned: { cmd: string; args: string[]; opts: Record<string, unknown> } | undefined;
  const p = Object.assign(new EventEmitter(), {
    versions: process.versions, platform, execPath: process.execPath, argv: [process.execPath, fileURLToPath(bin), "up"],
    stderr: { write() {} }, exit(n: number) { code = n; throw exit; },
  });
  const source = transformSync(readFileSync(bin, "utf8"), {
    format: "cjs", define: { "import.meta.url": JSON.stringify(bin.href) },
  }).code;
  runInNewContext(source, { process: p, URL, require(name: string) {
    if (name === "node:child_process") return { spawn(cmd: string, args: string[], opts: Record<string, unknown>) { spawned = { cmd, args, opts }; return child; } };
    if (name === "node:fs") return { existsSync: () => true };
    if (name === "node:url") return { fileURLToPath };
    if (name === "node:os") return { constants };
    throw new Error(name);
  } });
  const end = (event: "exit" | "error", ...a: unknown[]) => {
    try { child.emit(event, ...a); } catch (e) { if (e !== exit) throw e; }
    return code;
  };
  return { p, child, kills, spawned: () => spawned, end, code: () => code };
}

for (const signal of ["SIGINT", "SIGTERM", "SIGBREAK"]) {
  test(`실행 파일 대역(Windows): ${signal} 를 받아도 끝나지 않고 자식에게 넘기지 않는다 — 자식이 끝날 때 그 코드로`, () => {
    const l = launcher("win32");
    assert.equal(l.p.emit(signal), true, "자식을 기다리는 동안 부모가 신호에 끝날 수 있다");
    assert.equal(l.p.emit(signal), true, "두 번째 신호에서 부모가 먼저 끝날 수 있다");
    assert.deepEqual(l.kills, [], "Windows 에서 넘기면 process.kill 이 정리 중인 자식을 강제로 끝낸다");
    assert.equal(l.code(), undefined, "자식이 끝나기 전에 부모가 끝났다");
    assert.equal(l.end("exit", 7, null), 7);
  });
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  test(`실행 파일 대역(POSIX): 껍데기가 받은 ${signal} 를 자식에게 넘기고(받을 때마다), 자식이 끝나면 그 코드로`, () => {
    const l = launcher("linux");
    assert.equal(l.p.emit(signal), true);
    assert.deepEqual(l.kills, [signal], "껍데기 pid 에만 온 신호를 자식이 모른 채 껍데기만 기다린다");
    assert.equal(l.p.emit(signal), true);
    assert.deepEqual(l.kills, [signal, signal]);
    assert.equal(l.code(), undefined);
    l.child.exitCode = 0;
    l.p.emit(signal);
    assert.deepEqual(l.kills, [signal, signal], "끝난 자식에게 신호를 보냈다");
    assert.equal(l.end("exit", 7, null), 7);
  });
}

test("실행 파일 대역(POSIX): SIGBREAK 는 받는 쪽이 없다(Windows 전용) · 자식은 stdio 를 물려받고 인자를 그대로 받는다", () => {
  const l = launcher("linux");
  assert.equal(l.p.emit("SIGBREAK"), false);
  const s = l.spawned();
  assert.ok(s);
  assert.equal(s.cmd, process.execPath);
  assert.equal(s.opts.stdio, "inherit");
  assert.equal(s.opts.detached, undefined, "자식을 떼어 내면 터미널 입력·Windows 콘솔을 잃는다");
  assert.equal(s.args.at(-1), "up");
});

test("실행 파일: 자식의 0·실패·사용법 종료 코드를 그대로 보존한다", () => {
  for (const status of [0, 1, 2, 7, 64]) assert.equal(launcher("win32").end("exit", status, null), status);
});

test("실행 파일: 신호 종료는 128+신호 번호, 시작 실패(자식 없음·error)는 2로 돌려준다", () => {
  for (const signal of ["SIGINT", "SIGTERM", "SIGKILL"] as const) {
    assert.equal(launcher("linux").end("exit", null, signal), 128 + constants.signals[signal]);
  }
  assert.equal(launcher("linux").end("exit", null, null), 2);
  assert.equal(launcher("win32").end("error", new Error("ENOENT")), 2);
});

test("POSIX 실제 신호: 부모와 대역 자식에 SIGINT를 보내도 자식 정리 뒤 같은 코드로 끝난다", { skip: process.platform === "win32" ? "Windows 콘솔 신호는 실제 Herdr TTY에서 검증" : false, timeout: 15_000 }, async () => {
  const root = tmp("orbit-launcher-");
  mkdirSync(join(root, "bin"));
  mkdirSync(join(root, "src", "cli"), { recursive: true });
  const copy = join(root, "bin", "orbit.mjs");
  copyFileSync(bin, copy);
  const marker = join(root, "ready");
  const done = join(root, "done");
  writeFileSync(join(root, "src", "cli", "run.ts"), `import{writeFileSync}from'node:fs';process.on('SIGINT',()=>setTimeout(()=>{writeFileSync(${JSON.stringify(done)},'done');process.exit(7)},100));writeFileSync(${JSON.stringify(marker)},String(process.pid));setInterval(()=>{},1000);`);
  const child = spawn(process.execPath, [copy], { stdio: "ignore" });
  const finished = new Promise<{ code: number | null; signal: string | null }>((resolve) => child.on("exit", (code, signal) => resolve({ code, signal })));
  try {
    const end = Date.now() + 10_000;
    while (!existsSync(marker)) { assert.ok(Date.now() < end); await new Promise((r) => setTimeout(r, 10)); }
    process.kill(child.pid!, "SIGINT");
    process.kill(Number(readFileSync(marker, "utf8")), "SIGINT");
    assert.deepEqual(await finished, { code: 7, signal: null });
    assert.equal(readFileSync(done, "utf8"), "done");
  } finally {
    child.kill("SIGKILL");
    if (existsSync(marker)) { try { process.kill(Number(readFileSync(marker, "utf8")), "SIGKILL"); } catch { /* 이미 종료 */ } }
    await finished;
  }
});

test("POSIX 실제 신호: 껍데기 pid 에만 SIGTERM 을 보내도(서비스 관리자·kill <pid>) 자식이 받아 정리하고 같은 코드로 끝난다(Codex r1)", { skip: process.platform === "win32" ? "Windows 는 SIGTERM 을 콘솔 신호로 보낼 수 없다(process.kill 은 강제 종료)" : false, timeout: 15_000 }, async () => {
  const root = tmp("orbit-launcher-");
  mkdirSync(join(root, "bin"));
  mkdirSync(join(root, "src", "cli"), { recursive: true });
  const copy = join(root, "bin", "orbit.mjs");
  copyFileSync(bin, copy);
  const marker = join(root, "ready");
  const done = join(root, "done");
  writeFileSync(join(root, "src", "cli", "run.ts"), `import{writeFileSync}from'node:fs';process.on('SIGTERM',()=>setTimeout(()=>{writeFileSync(${JSON.stringify(done)},'done');process.exit(7)},100));writeFileSync(${JSON.stringify(marker)},String(process.pid));setInterval(()=>{},1000);`);
  const child = spawn(process.execPath, [copy], { stdio: "ignore" });
  const finished = new Promise<{ code: number | null; signal: string | null }>((resolve) => child.on("exit", (code, signal) => resolve({ code, signal })));
  try {
    const end = Date.now() + 10_000;
    while (!existsSync(marker)) { assert.ok(Date.now() < end); await new Promise((r) => setTimeout(r, 10)); }
    process.kill(child.pid!, "SIGTERM");
    assert.deepEqual(await finished, { code: 7, signal: null });
    assert.equal(readFileSync(done, "utf8"), "done");
  } finally {
    child.kill("SIGKILL");
    if (existsSync(marker)) { try { process.kill(Number(readFileSync(marker, "utf8")), "SIGKILL"); } catch { /* 이미 종료 */ } }
    await finished;
  }
});

test("데몬 신호 판정: 첫 신호는 내리기, 2초 안에 겹쳐 온 신호(터미널 + 껍데기 넘김)는 무시, 그 뒤 신호는 강제 종료", () => {
  const gate = signalGate();
  assert.equal(gate(1_000), "stop");
  assert.equal(gate(1_000), "ignore", "같은 Ctrl+C 가 껍데기를 거쳐 한 번 더 오면 정리 중인 데몬이 강제로 끝난다");
  assert.equal(gate(2_999), "ignore");
  assert.equal(gate(3_000), "force", "사람이 다시 누르면 강제로 끌 수 있어야 한다");
  assert.equal(gate(9_000), "force");
  const short = signalGate(10);
  assert.equal(short(0), "stop");
  assert.equal(short(10), "force");
});