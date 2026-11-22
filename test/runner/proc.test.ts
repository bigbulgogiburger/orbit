// 셸 명령 실행(proc.ts) — 제한 시간이 지나면 파이프를 쥔 자식이 남아 있어도 반드시 돌려준다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { openJob } from "../../src/brains/winjob.ts";
import { fakeBin } from "../exec/helpers.ts";
import { runCheck } from "../../src/runner/check.ts";
import { type CommandOptions, runArgv, runCommand, UNCONFIRMED_KILL_NOTE } from "../../src/runner/proc.ts";
import { approveRepo } from "../../src/runner/repos.ts";
import { childEnv } from "../../src/runner/secrets.ts";
import { cleanupAll, FAKE_AGENT, initRepo, policyText, projectFiles, tapScript, tmp } from "./helpers.ts";

after(cleanupAll);

// 남은 자식이 작업 폴더를 20초 쥐고 있으므로 지워질 임시 폴더가 아니라 현재 폴더에서 돌린다.
const run = (mode: string, timeoutSec: number, options?: CommandOptions) =>
  runCommand(`node "${FAKE_AGENT}" ${mode}`, process.cwd(), childEnv(process.env), timeoutSec, 1_000_000, options);

test("제한 시간 + 유예가 지나면 파이프를 쥔 자식이 남아 있어도 timedOut 으로 돌려준다(그때까지의 출력은 남긴다)", async () => {
  const started = Date.now();
  // Windows 작업 개체는 파이프를 쥔 자식도 끊을 수 있다. 작업 개체를 못 만든 길에서 유예를 확인한다.
  const r = await run("orphan", 4, { openBox: async () => ({ error: "가짜 초기화 실패" }) });
  const took = Date.now() - started;
  assert.equal(r.timedOut, true);
  assert.equal(r.exitCode, "unknown");
  assert.match(r.stdout, /findings/);
  // 가짜 자식이 기동하고 출력할 시간을 4초 준다. 총 한도 11초는 20초 수명의 자식을 기다리면 넘는다.
  assert.ok(took < 11_000, `돌아오는 데 ${took}ms 걸렸다`);
});

test("FX7-job: 실제 작업 개체에서 파이프를 쥔 자식도 시간 초과 뒤 정리하고 출력을 남긴다", async (t) => {
  const lifecycle: string[] = [];
  const started = Date.now();
  const r = await run("orphan", 4, {
    openBox: async (options) => {
      const box = await openJob(options);
      assert.ok(!("error" in box), "Windows 작업 개체를 열지 못했다");
      // 실제 정리의 응답과 순서를 기록하고, 회귀로 닫기가 빠져도 시험이 상자를 닫는다.
      const close = box.close;
      t.after(async () => { await close(); });
      for (const operation of ["kill", "settle", "close"] as const) {
        const call = box[operation];
        t.mock.method(box, operation, async () => {
          const ok = await call();
          lifecycle.push(`${operation}:${ok}`);
          return ok;
        });
      }
      return box;
    },
  });
  const took = Date.now() - started;
  assert.equal(r.timedOut, true);
  assert.equal(r.exitCode, "unknown");
  assert.match(r.stdout, /findings/);
  assert.ok(took < 11_000, `돌아오는 데 ${took}ms 걸렸다`);
  if (process.platform === "win32") {
    assert.equal(r.note, undefined, "작업 개체에 넣고 정리했음을 확인해야 한다");
    assert.deepEqual(lifecycle, ["kill:true", "settle:true", "close:true"]);
  }
});

test("대조: 평범한 명령은 기다림 없이 끝나고 timedOut 이 아니다", async () => {
  const started = Date.now();
  const r = await run("clean", 30);
  assert.equal(r.timedOut, false);
  assert.equal(r.exitCode, 0);
  assert.match(r.stdout, /findings/);
  assert.ok(Date.now() - started < 10_000);
});

test("시간 초과로 트리를 끊을 때 taskkill 이 끝나기를 기다리며 이 스레드를 막지 않는다 - 느린 taskkill(가짜 3초) 동안에도 타이머가 돈다 · 그래도 돌려줄 때는 자식이 이미 끊겼다(#59)", { skip: process.platform !== "win32" }, async () => {
  const bin = fakeBin(["taskkill"], { taskkill: { delayMs: 3000 } });
  const pidFile = join(bin.dir, "child.pid");
  const saved = process.env.PATH;
  process.env.PATH = `${bin.dir};${saved ?? ""}`; // killTree 는 이 프로세스의 PATH(거른 환경)로 taskkill 을 찾는다
  let max = 0;
  let last = performance.now();
  const iv = setInterval(() => {
    const now = performance.now();
    max = Math.max(max, now - last);
    last = now;
  }, 10);
  try {
    const script = "require('fs').writeFileSync(process.argv[1], String(process.pid)); setTimeout(() => {}, 60000)";
    const r = await runArgv(process.execPath, ["-e", script, pidFile], { cwd: tmpdir(), env: childEnv(process.env), timeoutSec: 1, maxBytes: 1024 });
    assert.equal(r.timedOut, true);
    assert.ok(bin.calls().some((c) => c.tool === "taskkill"), "가짜 taskkill 을 거치지 않았다(시험이 느린 길을 재지 못함)");
    assert.ok(max < 2000, `느린 taskkill 이 끝나기를 기다리며 이 스레드가 ${Math.round(max)}ms 멈췄다`);
    // 유예(2초)가 taskkill(3초)보다 먼저 끝나도 끊기가 끝난 뒤에 돌려준다 — 살아 있는 docker 클라이언트보다 컨테이너 정리가 먼저 돌지 않게(#59 r2).
    const pid = Number(readFileSync(pidFile, "utf8"));
    const alive = (() => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    })();
    assert.equal(alive, false, "돌려줬는데 자식이 아직 살아 있다 - 끊기가 끝나기 전에 돌려줬다");
    assert.equal(r.note, undefined, "끊긴 자식인데 끝났는지 모른다고 했다(exit 알림 순서)");
  } finally {
    clearInterval(iv);
    process.env.PATH = saved;
  }
});

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** 자기 pid 를 파일에 적고 60초 사는 자식 — 끊기에 실패하면 살아 남는다. */
const LINGER = "require('fs').writeFileSync(process.argv[1], String(process.pid)); setTimeout(() => {}, 60000)";

test("reject: taskkill 이 끊지 못하면(실패로 끝남) runArgv 는 자식이 끝났는지 모른다는 note 를 붙인다(#59 r3)", { skip: process.platform !== "win32" }, async () => {
  const bin = fakeBin(["taskkill"], { taskkill: { noKill: true } });
  const pidFile = join(bin.dir, "child.pid");
  const saved = process.env.PATH;
  process.env.PATH = `${bin.dir};${saved ?? ""}`;
  try {
    const r = await runArgv(process.execPath, ["-e", LINGER, pidFile], { cwd: tmpdir(), env: childEnv(process.env), timeoutSec: 1, maxBytes: 1024 });
    assert.equal(r.timedOut, true);
    assert.ok(bin.calls().some((c) => c.tool === "taskkill"), "가짜 taskkill 을 거치지 않았다");
    assert.ok(isAlive(Number(readFileSync(pidFile, "utf8"))), "시험 전제: 끊기에 실패했으니 자식이 살아 있어야 한다");
    assert.equal(r.note, UNCONFIRMED_KILL_NOTE);
  } finally {
    process.env.PATH = saved;
    try {
      process.kill(Number(readFileSync(pidFile, "utf8")));
    } catch {
      /* 이미 끝남 */
    }
  }
});

test("reject: 감싼 검사(실행 환경)에서 시간 초과로 끊은 클라이언트가 끝났는지 모르면, 정리(after)가 문제없다고 해도 실행 환경 문제로 실패·책상을 읽지 않는다(#59 r3) · 대조: 끊기면 그런 note 가 없다", { skip: process.platform !== "win32" }, async () => {
  const { dir } = initRepo(projectFiles(tapScript({ pass: 1 }), policyText({ timeoutSec: 1 })));
  const home = tmp("orbit-home-");
  approveRepo({ home, repoDir: dir, now: new Date() });
  const pidFile = join(tmp("orbit-pid-"), "client.pid");
  let cleaned = 0;
  const wrap = async () => ({
    cli: process.execPath,
    args: ["-e", LINGER, pidFile],
    after: async () => {
      cleaned++;
      return null;
    },
  });
  const placeNote = (notes: readonly string[]): boolean => notes.some((n) => n.startsWith("실행 환경 문제") && n.includes("확인하지 못했어요"));

  const control = await runCheck({ repoDir: dir, home, env: { ...process.env }, wrap });
  assert.ok(control.kind === "receipt");
  assert.equal(placeNote(control.notes), false, `대조 실패: 진짜 taskkill 로 끊겼는데 실행 환경 문제로 보았다 ${JSON.stringify(control.notes)}`);
  assert.equal(control.receipt.result, "failed");

  const bin = fakeBin(["taskkill"], { taskkill: { noKill: true } });
  const saved = process.env.PATH;
  process.env.PATH = `${bin.dir};${saved ?? ""}`;
  try {
    const o = await runCheck({ repoDir: dir, home, env: { ...process.env }, wrap });
    assert.ok(o.kind === "receipt");
    assert.ok(placeNote(o.notes), `끊지 못한 클라이언트가 살아 있는데 정리를 믿었다 ${JSON.stringify(o.notes)}`);
    assert.deepEqual([o.receipt.result, o.verdict.verdict, o.receipt.runner.identityVerified], ["failed", "HOLD", false]);
    assert.equal(cleaned, 2, "끊기를 확인하지 못해도 정리(after)는 시도해야 한다");
  } finally {
    process.env.PATH = saved;
    try {
      process.kill(Number(readFileSync(pidFile, "utf8")));
    } catch {
      /* 이미 끝남 */
    }
  }
});

test("taskkill 을 동기로 부르는 종료 길이 없다 - 러너(proc.ts)·모델(stream.ts)의 killTree", () => {
  for (const [file, head] of [
    ["../../src/runner/proc.ts", "function killTree("],
    ["../../src/brains/stream.ts", "export function killTree("],
  ] as const) {
    const src = readFileSync(new URL(file, import.meta.url), "utf8").replace(/\r\n/g, "\n");
    const at = src.indexOf(head);
    assert.ok(at >= 0, `${file}: killTree 를 찾지 못했다`);
    const body = src.slice(at, src.indexOf("\n}\n", at));
    assert.match(body, /taskkill/, `${file}: killTree 가 taskkill 을 쓰지 않는다(시험이 엉뚱한 곳을 본다)`);
    assert.doesNotMatch(body, /\b\w*Sync\s*\(/, `${file}: killTree 가 동기 호출로 기다린다`);
  }
});
