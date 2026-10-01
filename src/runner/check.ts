// 검사 러너 — 확정한 head 커밋을 깨끗한 임시 책상(git worktree)에 꺼내 정책대로 직접 돌리고 영수증 한 장을 남긴다.
// 성공을 종료 코드 0 으로 선언하지 않는다: TAP 요약·최소 실행 수·건너뜀·가려진 실패·낯선 파일·검사 중 HEAD 이동을 함께 본다.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { judgeEvidence } from "../contract/judge.ts";
import type { Change, CheckReceipt, ReportCounts, Verdict } from "../contract/types.ts";
import { type ContextCode, buildCurrent, readContext, resolvePolicyFor } from "./context.ts";
import { git, sha256, treeOf, tryGit } from "./git.ts";
import { diffSnapshots, removeLinks, snapshotDir } from "./links.ts";
import { type PolicyCommand, headChangesPolicy } from "./policy.ts";
import { childEnv, maskSecrets, secretValues } from "./secrets.ts";
import { type Status, statusOf } from "./status.ts";
import { saveChange, saveLog, saveReceipt } from "./store.ts";
import { parseTap } from "./tap.ts";

export type RunOptions = {
  repoDir: string;
  home: string;
  env: NodeJS.ProcessEnv;
  base?: string;
  head?: string;
  now?: () => Date;
  /** 명령 하나의 stdout·stderr 각각을 이 크기까지만 모은다(기본 16MB). 넘으면 잘린 것으로 기록한다. */
  maxOutputBytes?: number;
};

export type RefusalCode = ContextCode | "NO_POLICY" | "BAD_POLICY" | "NO_BASE" | "SETUP_FAILED";

export type RunOutcome =
  | { kind: "refused"; code: RefusalCode; message: string }
  | { kind: "receipt"; receipt: CheckReceipt; verdict: Verdict; status: Status; receiptPath: string; logPath: string; notes: string[] };

type CommandResult = { started: boolean; exitCode: number | "unknown"; stdout: string; stderr: string; timedOut: boolean; truncated: boolean };

const DEFAULT_MAX_OUTPUT = 16 * 1024 * 1024;

function killTree(child: ChildProcess): void {
  const pid = child.pid;
  if (pid === undefined) return;
  if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true });
  else {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      child.kill("SIGKILL");
    }
  }
}

/**
 * 정책의 명령을 셸로 실행한다(npm 이 Windows 에서 .cmd 라서). 명령은 head 가 아니라 base·고정본 정책에서만 온다.
 * 제한 시간이 지나면 프로세스 트리를 끊는다. 정상 종료한 명령이 남긴 자식 프로세스는 정리하지 않는다 —
 * 끝난 뒤 PID 로 죽이면 재사용된 엉뚱한 프로세스를 죽일 수 있다(한계: 정리 실패는 notes 로 알린다).
 */
function runCommand(cmd: string, cwd: string, env: Record<string, string>, timeoutSec: number, maxBytes: number): Promise<CommandResult> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let truncated = false;
    let settled = false;
    const finish = (r: Omit<CommandResult, "truncated">): void => {
      if (settled) return;
      settled = true;
      resolve({ ...r, truncated });
    };
    const child = spawn(cmd, { cwd, env, shell: true, windowsHide: true, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"] });
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, timeoutSec * 1000);
    const collect = (cur: string, d: string): string => {
      if (cur.length >= maxBytes) {
        truncated = true;
        return cur;
      }
      if (cur.length + d.length > maxBytes) {
        truncated = true;
        return cur + d.slice(0, maxBytes - cur.length);
      }
      return cur + d;
    };
    child.stdout?.setEncoding("utf8").on("data", (d: string) => {
      stdout = collect(stdout, d);
    });
    child.stderr?.setEncoding("utf8").on("data", (d: string) => {
      stderr = collect(stderr, d);
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      finish({ started: false, exitCode: "unknown", stdout, stderr: `${stderr}${String(e)}`, timedOut: false });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      finish({ started: true, exitCode: timedOut || code === null ? "unknown" : code, stdout, stderr, timedOut });
    });
  });
}

const versionCache = new Map<string, string>();

/** 명령의 첫 낱말에 `--version` 을 물어 도구 버전을 적는다. 못 구하면 "unknown". */
function toolVersion(cmd: string, env: Record<string, string>): string {
  const token = cmd.trim().split(/\s+/)[0] ?? "";
  if (!/^[A-Za-z0-9._-]{1,40}$/.test(token)) return "unknown";
  const hit = versionCache.get(token);
  if (hit !== undefined) return hit;
  // 임시 책상이 아닌 곳에서 묻는다 — head 가 심은 실행 파일이 걸리지 않게.
  const r = spawnSync(token, ["--version"], { cwd: tmpdir(), env, shell: process.platform === "win32", encoding: "utf8", timeout: 20_000, windowsHide: true });
  const line = r.status === 0 ? (r.stdout ?? "").split(/\r?\n/).find((l) => l.trim() !== "") : undefined;
  const v = line === undefined ? "unknown" : `${token} ${line.trim()}`;
  versionCache.set(token, v);
  return v;
}

/**
 * 임시 책상의 낯선 파일: 추가·수정된 것. 연결해 온 폴더는 뺀다.
 * 서브모듈 변경도 본다 — head 의 .gitmodules `ignore = all` 이 검사를 꺼 버리지 못하게 명령줄로 못 박는다.
 */
function strayPaths(wt: string, borrowed: readonly string[]): string[] {
  const args = ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=none", "--", "."];
  for (const b of borrowed) args.push(`:(exclude)${b}`);
  const entries = git(wt, args).split("\0").filter((e) => e !== "");
  const out: string[] = [];
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i] as string;
    out.push(e.slice(3));
    // 이름 바꿈·복사는 원래 이름이 한 칸 더 따라온다.
    if (e[0] === "R" || e[0] === "C" || e[1] === "R" || e[1] === "C") i++;
  }
  return out;
}

function newReceiptId(now: Date): string {
  const stamp = now.toISOString().replace(/[-:T.Z]/g, "").slice(0, 14);
  return `rcpt-${stamp}-${randomBytes(3).toString("hex")}`;
}

export async function runCheck(opts: RunOptions): Promise<RunOutcome> {
  const now = opts.now ?? (() => new Date());
  const maxBytes = opts.maxOutputBytes ?? DEFAULT_MAX_OUTPUT;
  const read = readContext({ repoDir: opts.repoDir, home: opts.home, base: opts.base, head: opts.head });
  if (!read.ok) return { kind: "refused", code: read.code, message: read.message };
  const ctx = read.ctx;

  const resolved = resolvePolicyFor(ctx, opts.home);
  if (!resolved.ok) return { kind: "refused", code: resolved.code, message: resolved.message };
  const { file: policy, contract } = resolved.value;

  const notes: string[] = [];
  if (ctx.baseNote !== null) notes.push(ctx.baseNote);
  if (contract.source === "protected-base" && headChangesPolicy(ctx.top, ctx.baseCommit, ctx.headCommit)) {
    notes.push("head 가 정책 파일을 바꿨다. 적용한 정책은 base 의 것이다(head 의 변경은 무시)");
  }

  // 영수증이 가리킬 변경 기록(정식 관리는 뒤 이슈 — 여기서는 최소 기록).
  const changeId = `chg-${sha256(`${ctx.repo.rootCommit}\n${ctx.baseCommit}\n${ctx.headTree}`).slice(0, 16)}`;
  const baseTree = treeOf(ctx.top, ctx.baseCommit);
  const change: Change = {
    schemaVersion: 0,
    id: changeId,
    repo: ctx.repo,
    kind: "local-review-request",
    base: { commit: ctx.baseCommit, tree: baseTree },
    head: { tree: ctx.headTree, commits: [ctx.headCommit] },
    patchId: ctx.patchId,
    adapter: null,
  };

  const work = mkdtempSync(join(tmpdir(), "orbit-check-"));
  const wt = join(work, "w");
  const noHooks = join(work, "no-hooks");
  mkdirSync(noHooks);
  const linked: string[] = [];
  let added = false;
  try {
    // 훅을 끄고 꺼낸다 — 깨끗한 책상을 만드는 데 내 저장소의 훅이 끼지 않게.
    const add = tryGit(ctx.top, ["worktree", "add", "--detach", "--quiet", wt, ctx.headCommit], { configs: [`core.hooksPath=${noHooks}`] });
    if (add.status !== 0) return { kind: "refused", code: "SETUP_FAILED", message: `임시 책상을 못 만들었다: ${add.stderr.trim()}` };
    added = true;
    const identityBefore = treeOf(wt, "HEAD") === ctx.headTree;

    // 연결해 온 폴더는 검사 도중 수정될 수 있다(막을 수 없다) — 전후 지문을 비교해 바뀌면 낯선 파일로 기록한다.
    const before = new Map<string, Map<string, string>>();
    for (const name of policy.borrow) {
      const src = join(ctx.top, name);
      const dest = join(wt, name);
      if (existsSync(src) && !existsSync(dest)) {
        before.set(name, snapshotDir(src));
        symlinkSync(src, dest, "junction");
        linked.push(name);
      } else notes.push(`연결 못 함: ${name}(${existsSync(src) ? "임시 책상에 같은 이름이 이미 있다" : "내 폴더에 없다"})`);
    }

    const env = childEnv(opts.env);
    const secrets = secretValues(opts.env);
    const mask = (s: string): string => maskSecrets(s, secrets);
    const results: { cmd: PolicyCommand; r: CommandResult; version: string }[] = [];
    for (const cmd of policy.commands) {
      const r = await runCommand(cmd.run, wt, env, policy.timeoutSec, maxBytes);
      results.push({ cmd, r, version: toolVersion(cmd.run, env) });
    }

    // 검사가 끝난 뒤 책상 상태: HEAD 가 그대로인가(검사 중 reset·커밋 차단), 낯선 파일, 연결한 폴더의 변경.
    const stray: string[] = [];
    let identityVerified = identityBefore;
    try {
      const headNow = git(wt, ["rev-parse", "HEAD"]).trim();
      const treeNow = git(wt, ["rev-parse", "HEAD^{tree}"]).trim();
      if (headNow !== ctx.headCommit || treeNow !== ctx.headTree) {
        identityVerified = false;
        stray.push(`(검사 중 HEAD 가 바뀜: ${headNow.slice(0, 12)})`);
      }
      stray.push(...strayPaths(wt, linked));
    } catch (e) {
      identityVerified = false;
      stray.push(`(검사 뒤 상태를 읽지 못함: ${(e as Error).message.slice(0, 80)})`);
    }
    for (const [name, snap] of before) {
      try {
        const changed = diffSnapshots(snap, snapshotDir(join(ctx.top, name)));
        stray.push(...changed.map((c) => `${name}/${c} (연결한 폴더가 검사 중 바뀜)`));
      } catch (e) {
        stray.push(`${name} (연결한 폴더 변경을 확인하지 못함: ${(e as Error).message.slice(0, 80)})`);
      }
    }
    const strayMasked = stray.map(mask);

    const tapRun = results.find((x) => x.cmd.report === "tap");
    // 요약 해석은 원본 출력으로 한다 — 가림이 숫자(`# tests 3600`)를 바꿔 정상 검사를 거짓 미검증으로 만들지 않게. 저장·해시는 가린 텍스트(원본에서 파생한 문장 `tap.reason` 도 저장 전에 가린다).
    const tapText = tapRun === undefined ? "" : mask(tapRun.r.stdout);
    const tap =
      tapRun === undefined || !tapRun.r.started
        ? ({ parsed: false, reason: "TAP 명령이 실행되지 못했다" } as const)
        : tapRun.r.truncated
          ? ({ parsed: false, reason: `TAP 출력이 ${maxBytes}바이트를 넘어 잘렸다(뒤쪽 요약을 믿을 수 없다)` } as const)
          : parseTap(tapRun.r.stdout);
    const counts: ReportCounts | null = tap.parsed ? tap.counts : null;
    for (const x of results) if (x.r.truncated && x !== tapRun) notes.push(`출력이 잘렸다: ${x.cmd.name}`);

    // 종료 코드 0 인데 실패 테스트가 있으면 실패를 가린 것이다(E2).
    const masked: number | "unknown" = counts === null ? "unknown" : tapRun?.r.exitCode === 0 ? counts.failed : 0;

    const executed = results.filter((x) => x.r.started);
    const anyBadExit = executed.some((x) => x.r.exitCode !== 0);
    const failedEvidence = anyBadExit || (counts !== null && counts.failed > 0) || (typeof masked === "number" && masked > 0) || stray.length > 0;
    const insufficient =
      !identityVerified ||
      counts === null ||
      counts.run - counts.skipped < policy.minRun ||
      counts.skipped > policy.maxSkipped;

    // 기본값은 "failed" — 모든 증거가 명시적으로 갖춰졌을 때만 "passed" 가 된다.
    let result: CheckReceipt["result"] = "failed";
    if (executed.length === 0) result = "not-run";
    else if (!failedEvidence && insufficient) result = "unknown";
    else if (!failedEvidence && !insufficient) result = "passed";

    const at = now();
    const id = newReceiptId(at);
    const receipt: CheckReceipt = {
      schemaVersion: 0,
      id,
      changeId,
      provenance: "self-reported",
      subject: { repo: ctx.repo, commit: ctx.headCommit, tree: ctx.headTree },
      policy: contract,
      scope: [...policy.commands.map((c) => c.name), ...linked.map((n) => `borrow:${n}`)],
      commands: executed.map((x) => ({ cmd: mask(x.cmd.run), toolVersion: x.version, exitCode: x.r.exitCode })),
      report: {
        format: "tap",
        parsed: tap.parsed,
        sha256: tapRun !== undefined && tapRun.r.started ? sha256(tapText) : null,
        counts: counts ?? "unknown",
      },
      maskedFailures: masked,
      worktree: { clean: strayMasked.length === 0, strayPaths: strayMasked },
      runner: { identityVerified },
      result,
      at: at.toISOString(),
      adapter: null,
    };

    const logLines = [
      `영수증 ${id}`,
      `저장소 ${ctx.repo.localName} 루트 ${ctx.repo.rootCommit}`,
      `head ${ctx.headCommit} tree ${ctx.headTree}`,
      `정책 ${contract.source} ${contract.fingerprint}`,
      ...(tap.parsed ? [] : [`TAP 해석 실패: ${mask(tap.reason)}`]),
      ...(strayMasked.length > 0 ? [`낯선 파일: ${strayMasked.join(", ")}`] : []),
      "",
    ];
    for (const x of results) {
      logLines.push(
        `$ ${mask(x.cmd.run)}`,
        `종료 코드: ${x.r.exitCode}${x.r.timedOut ? " (시간 초과)" : ""}${x.r.truncated ? " (출력이 잘림)" : ""}`,
        "--- stdout ---",
        mask(x.r.stdout),
        "--- stderr ---",
        mask(x.r.stderr),
        "",
      );
    }

    // 영수증은 마지막에 확정한다 — 로그를 못 쓰면 통과 영수증이 남지 않게.
    saveChange(ctx.store, change);
    const logPath = saveLog(ctx.store, id, `${logLines.join("\n")}\n`);
    const receiptPath = saveReceipt(ctx.store, receipt);
    const current = buildCurrent(ctx, contract.fingerprint);
    return { kind: "receipt", receipt, verdict: judgeEvidence(receipt, current), status: statusOf([receipt], current), receiptPath, logPath, notes };
  } finally {
    cleanup(ctx.top, work, wt, noHooks, added, notes);
  }
}

/**
 * 임시 책상 정리. 모든 연결을 먼저 끊고(이름을 바꾼 것 포함), 하나라도 못 끊었으면 아무것도 재귀 삭제하지 않고 남겨 둔다.
 * 정리 실패는 예외로 터뜨리지 않고 notes 에 경로와 함께 남긴다(이미 만든 영수증을 가리지 않게).
 */
function cleanup(top: string, work: string, wt: string, noHooks: string, added: boolean, notes: string[]): void {
  if (existsSync(wt)) {
    const links = removeLinks(wt);
    if (links.failed.length > 0) {
      notes.push(`정리 못 함: 연결을 끊지 못해 임시 폴더를 지우지 않고 남겼다(${work}) — ${links.failed.map((f) => f.path).join(", ")}`);
      return;
    }
  }
  if (added) tryGit(top, ["worktree", "remove", "--force", wt], { configs: [`core.hooksPath=${noHooks}`] });
  try {
    if (existsSync(wt)) rmSync(wt, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch (e) {
    notes.push(`정리 못 함: 임시 폴더를 지우지 못했다(${wt}) — 남은 프로세스가 쓰는 중일 수 있다: ${(e as Error).message}`);
  }
  tryGit(top, ["worktree", "prune"]);
  try {
    if (!existsSync(wt)) rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch (e) {
    notes.push(`정리 못 함: ${work} — ${(e as Error).message}`);
  }
}
