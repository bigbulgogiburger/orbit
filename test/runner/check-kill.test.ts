// 검사 자식과 프로세스 상자(ORB-48) — Windows 전용. 검사 명령은 작업 개체(brains/winjob.ts)에 들어가 돈다.
// ① 정상 종료한 검사가 남긴 백그라운드 자식도 상자째 끝나 임시 책상이 지워진다.
// ② 검사 중에 Orbit(데몬)이 강제로 죽어도(그 프로세스 하나만 — 트리째가 아니다) 검사 명령과 손주까지 끝난다 — 예전에는 cmd.exe 만 끝나고 나머지가 남았다.
// 각 시험은 상자를 못 만들게 한 대조(옛 길)에서 자식이 남는 것도 같이 보인다 — 시험이 결함을 실제로 잡는다.
import assert from "node:assert/strict";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";
import { runCheck } from "../../src/runner/check.ts";
import { git } from "../../src/runner/git.ts";
import { approveRepo } from "../../src/runner/repos.ts";
import { childEnv } from "../../src/runner/secrets.ts";
import { cleanupAll, initRepo, policyText, projectFiles, tapText, tmp } from "./helpers.ts";

const skip = process.platform !== "win32" ? "Windows 전용" : false;

// 이 파일이 알게 된 pid 만 끝에 정리한다.
const mine = new Set<number>();
after(async () => {
  for (const p of mine) {
    try {
      process.kill(p);
    } catch {
      /* 이미 끝났다 */
    }
  }
  await until(() => [...mine].every((p) => !alive(p)), 10_000);
  cleanupAll();
});

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const later = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
async function until(f: () => boolean, ms: number): Promise<boolean> {
  for (const t = Date.now() + ms; Date.now() < t; await later(50)) if (f()) return true;
  return f();
}
const pidsIn = (file: string): number[] => {
  const ps = readFileSync(file, "utf8").trim().split(/\s+/).map(Number);
  for (const p of ps) mine.add(p);
  return ps;
};

/** 승인한 시험 저장소 — tap.mjs 는 자식을 남기는 검사 스크립트. */
function repoWith(tap: string): { dir: string; home: string } {
  const { dir } = initRepo(projectFiles(tap, policyText({ timeoutSec: 120 })));
  const home = tmp("orbit-home-");
  approveRepo({ home, repoDir: dir, now: new Date() });
  return { dir, home };
}

test("상자: 정상 종료한 검사가 남긴 detached 자식도 상자째 끝나고 임시 책상이 지워진다 - 대조(상자 없음)에서는 남는다", { skip }, async () => {
  for (const boxed of [true, false]) {
    const pidDir = tmp("orbit-kill-");
    const pidFile = join(pidDir, "left.pid");
    const tap = [
      'import { spawn } from "node:child_process";',
      'import { existsSync } from "node:fs";',
      `const c = spawn(process.execPath, ["-e", ${JSON.stringify(`require("fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setTimeout(() => {}, 30000)`)}], { detached: true, stdio: "ignore" });`,
      "c.unref();",
      `while (!existsSync(${JSON.stringify(pidFile)})) await new Promise((r) => setTimeout(r, 20));`,
      `console.log(${JSON.stringify(tapText({ pass: 1 }))});`,
      "process.exit(0);",
      "",
    ].join("\n");
    const s = repoWith(tap);
    const o = await runCheck({ repoDir: s.dir, home: s.home, env: { ...process.env }, ...(boxed ? {} : { jobShell: join(s.home, "no-such-powershell.exe") }) });
    assert.equal(o.kind, "receipt", o.kind === "refused" ? o.message : "");
    if (o.kind !== "receipt") return;
    assert.equal(o.receipt.result, "passed");
    const [left] = pidsIn(pidFile);
    if (boxed) {
      assert.ok(await until(() => !alive(left as number), 10_000), "검사가 끝났는데 남긴 자식이 살아 있다");
      assert.deepEqual(
        o.notes.filter((n) => n.includes("정리 못 함") || n.includes("작업 개체")),
        [],
        "상자가 있으면 정리 실패·상자 알림이 없어야 한다",
      );
      const wts = git(s.dir, ["worktree", "list", "--porcelain"]).split("\n").filter((l) => l.startsWith("worktree "));
      assert.equal(wts.length, 1, "임시 책상이 남았다");
    } else {
      assert.equal(alive(left as number), true, "대조: 상자가 없으면 남긴 자식이 그대로 산다(시험 전제)");
      assert.ok(o.notes.some((n) => n.includes("작업 개체를 만들지 못했어요")), JSON.stringify(o.notes));
    }
  }
});

test("데몬이 강제로 죽으면(그 프로세스만) 검사 명령과 손주(detached 포함)까지 끝난다 - 대조(상자 없음)에서는 남는다", { skip }, async () => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const checkUrl = new URL("../../src/runner/check.ts", import.meta.url).href;
  for (const boxed of [true, false]) {
    const pidDir = tmp("orbit-kill-");
    const kids = join(pidDir, "kids.txt");
    // 검사 명령: 보통 자식 하나와 detached 손주 하나를 띄우고 pid 를 적은 뒤 60초 기다린다(검사가 도는 중에 데몬을 죽인다).
    const tap = [
      'import { spawn } from "node:child_process";',
      'import { writeFileSync } from "node:fs";',
      'const a = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });',
      'const b = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { detached: true, stdio: "ignore" });',
      "b.unref();",
      `writeFileSync(${JSON.stringify(kids)}, [process.pid, a.pid, b.pid].join(" "));`,
      "setTimeout(() => {}, 60000);",
      "",
    ].join("\n");
    const s = repoWith(tap);
    // 데몬 대역: runCheck 를 부르는 node 하나(orbit up --detach 처럼 detached 로 띄운다).
    const stand = join(pidDir, "daemon.mjs");
    writeFileSync(
      stand,
      [
        "const { runCheck } = await import(process.argv[2]);",
        "const [, , , repoDir, home, jobShell] = process.argv;",
        "await runCheck({ repoDir, home, env: { ...process.env }, ...(jobShell ? { jobShell } : {}) });",
        "",
      ].join("\n"),
    );
    // 데몬 대역이 죽으면 검사 정리가 돌지 않는다 — 임시 검사 폴더(orbit-check-*)가 이 시험 폴더에 생기게 해서 끝에 같이 지운다.
    const own = join(pidDir, "tmp");
    mkdirSync(own);
    const d: ChildProcess = spawn(process.execPath, ["--import", "tsx", stand, checkUrl, s.dir, s.home, boxed ? "" : join(s.home, "no-such-powershell.exe")], {
      cwd: root,
      env: { ...process.env, TEMP: own, TMP: own },
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    assert.ok(d.pid !== undefined);
    mine.add(d.pid);
    assert.ok(await until(() => existsSync(kids) && readFileSync(kids, "utf8").trim().split(" ").length === 3, 90_000), "검사 명령이 시작되지 않았다");
    const ps = pidsIn(kids);
    assert.ok(ps.every(alive), "시험 전제: 검사 명령·자식·손주가 살아 있다");
    process.kill(d.pid); // 데몬 강제 종료 — 그 프로세스 하나만(orbit down 의 강제 종료 길과 같다)
    if (boxed) assert.ok(await until(() => ps.every((p) => !alive(p)), 15_000), `데몬이 죽었는데 검사 프로세스가 남았다: ${ps.filter(alive).join(",")}`);
    else {
      await later(3000);
      assert.ok(ps.some(alive), "대조: 상자가 없으면 검사 프로세스가 남는다(시험 전제)");
      for (const p of ps) {
        try {
          process.kill(p); // 대조가 남긴 것은 지금 끝낸다(임시 폴더를 쥐고 있으면 지우지 못한다)
        } catch {
          /* 이미 끝났다 */
        }
      }
      await until(() => ps.every((p) => !alive(p)), 10_000);
    }
    assert.ok(readdirSync(own).some((n) => n.startsWith("orbit-check-")), "시험 전제: 임시 검사 폴더가 이 시험 폴더에 생겼다(끝에 같이 지운다)");
  }
});

/** 이 프로세스가 띄운 작업 개체 보조(powershell) pid. */
function helperPids(): number[] {
  const q = `Get-CimInstance Win32_Process -Filter "ParentProcessId=${process.pid} and Name='powershell.exe'" | ForEach-Object { $_.ProcessId }`;
  const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", q], { encoding: "utf8", windowsHide: true, timeout: 30_000, env: childEnv(process.env) });
  return r.stdout.split(/\s+/).filter(Boolean).map(Number);
}

test("검사 도중 상자를 쥔 보조가 죽으면(명령은 종료 코드 0 으로 끊긴다) 그 검사는 통과가 아니다 - 끝까지 돌았다면 실패했을 typecheck", { skip }, async () => {
  const pidDir = tmp("orbit-kill-");
  const mark = join(pidDir, "up.txt");
  // typecheck: 보고 없이 종료 코드만 보는 명령 — 15초 뒤 종료 코드 2(실패)로 끝날 것을 도중에 끊는다. test: TAP 통과.
  const files = projectFiles(`console.log(${JSON.stringify(tapText({ pass: 1 }))});\n`, policyText({ timeoutSec: 120, commands: [{ name: "typecheck", run: "node slow.mjs", report: "none" }, { name: "test", run: "node tap.mjs", report: "tap" }] }), {
    "slow.mjs": `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(mark)}, "1");\nsetTimeout(() => process.exit(2), 15000);\n`,
  });
  const { dir } = initRepo(files);
  const home = tmp("orbit-home-");
  approveRepo({ home, repoDir: dir, now: new Date() });
  const p = runCheck({ repoDir: dir, home, env: { ...process.env } });
  assert.ok(await until(() => existsSync(mark), 60_000), "typecheck 명령이 시작되지 않았다");
  const hs = helperPids();
  assert.ok(hs.length > 0, "시험 전제: 작업 개체 보조가 떠 있다");
  for (const h of hs) spawnSync("taskkill", ["/pid", String(h), "/F"], { windowsHide: true, env: childEnv(process.env) });
  const o = await p;
  assert.equal(o.kind, "receipt", o.kind === "refused" ? o.message : "");
  if (o.kind !== "receipt") return;
  assert.notEqual(o.receipt.result, "passed", `끊긴 typecheck 가 통과로 남았다: ${JSON.stringify(o.receipt.commands)}`);
  assert.equal(o.receipt.commands[0]?.exitCode, "unknown");
  assert.ok(o.notes.some((n) => n.includes("비었음을 확인하지 못했어요")), JSON.stringify(o.notes));
});
