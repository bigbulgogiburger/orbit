// 검사 러너 - 확정한 head 커밋을 깨끗한 임시 책상(git worktree)에 꺼내 정책대로 직접 돌리고 영수증 한 장을 남긴다.
// 성공을 종료 코드 0 으로 선언하지 않는다: TAP 요약·최소 실행 수·건너뜀·가려진 실패·낯선 파일·검사 중 HEAD 이동을 함께 본다.
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, symlinkSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { judgeEvidence } from "../contract/judge.ts";
import type { App } from "../core/app.ts";
import { cleanupWork, workSignal } from "../core/drain.ts";
import { registeredSecretValues } from "../core/hooks.ts";
import type { CheckReceipt, ReportCounts, Verdict } from "../contract/types.ts";
import { changeOf } from "./change.ts";
import { type ContextCode, type ContextOptions, type ContextResult, buildCurrent, readContext, resolvePolicyFor } from "./context.ts";
import { gitAsync, sha256, tryGit as tryGitSync } from "./git.ts";
import { diffSnapshots, removeLinks, snapshotDir } from "./links.ts";
import { type CommandResult, DEFAULT_MAX_OUTPUT, runArgv, runCommand } from "./proc.ts";
import { type PolicyCommand, headChangesPolicy } from "./policy.ts";
import { childEnv, maskTruncatedOutput, outputMasker, secretValues } from "./secrets.ts";
import { type Status, statusOf } from "./status.ts";
import { saveChange, saveLog, saveReceipt } from "./store.ts";
import { parseTap } from "./tap.ts";

export type RunOptions = {
  repoDir: string;
  home: string;
  env: NodeJS.ProcessEnv;
  /** An existing application can supply additional values for output redaction. */
  app?: App;
  base?: string;
  head?: string;
  now?: () => Date;
  /** 명령 하나의 stdout·stderr 각각을 이 크기까지만 모은다(기본 16MB). 넘으면 잘린 것으로 기록한다. */
  maxOutputBytes?: number;
  /**
   * 실행 장소(ORB-33): 있으면 정책 명령을 이 PC 셸 없이 이 함수가 만든 argv 로 띄운다(예: docker 컨테이너 안 `sh -c <명령>`).
   * 정책은 그대로 base·고정본에서 읽고, TAP 해석·영수증·종료 코드 규칙도 그대로다.
   * after 가 문제를 돌려주면(장소가 책상의 .git 을 바꿨거나 컨테이너를 지웠는지 모름) 남은 명령을 돌리지 않고, 그 책상을 이 PC 의 git 으로 읽지 않는다(실패).
   * 감싼 실행에서는 연결 폴더(borrow)를 붙이지 않는다 - 장소 안에서 이 PC 폴더에 닿는 길을 만들지 않게.
   */
  wrap?: (c: { run: string; cwd: string }) => Promise<{ cli: string; args: string[]; after?: () => Promise<string | null> }>;
  /** 시험용: Windows 작업 개체 보조 프로세스 실행 파일(proc.ts runCommand). */
  jobShell?: string;
  /**
   * 돌리기 전에 부르는 쪽이 묻는 문(ORB-5) - 검사가 실제로 쓸 저장소 이름표(첫 커밋)·head 커밋·tree(이미 읽은 같은 값)를 받아, 문제를 돌려주면 아무것도 하지 않고 거절한다.
   * 따로 읽고 나중에 돌리면 그 사이 가지가 움직여 다른 커밋을 돌릴 수 있어서, 같은 읽기 결과로 묻는다.
   */
  admit?: (head: { repoRoot: string; commit: string; tree: string }) => { code: "EXTERNAL_HEAD"; message: string } | null | Promise<{ code: "EXTERNAL_HEAD"; message: string } | null>;
  /** 저장소 맥락 읽기(동기 git 여러 번). 데몬은 같은 함수를 일꾼 스레드에서 돌려 넘긴다(#55). 없으면 여기서 readContext. */
  readContext?: (o: ContextOptions) => ContextResult | Promise<ContextResult>;
  /** 비동기 준비 뒤 각 검사 명령을 띄우기 직전에 호출한다. 던지면 영수증 없이 정리하고 호출자에게 돌려준다. */
  beforeLaunch?: () => void;
};

export type RefusalCode = ContextCode | "NO_POLICY" | "BAD_POLICY" | "NO_BASE" | "SETUP_FAILED" | "EXTERNAL_HEAD";

export type RunOutcome =
  | { kind: "refused"; code: RefusalCode; message: string }
  | { kind: "receipt"; receipt: CheckReceipt; verdict: Verdict; status: Status; receiptPath: string; logPath: string; notes: string[] };

const versionCache = new Map<string, string>();

/** 명령의 첫 낱말에 `--version` 을 물어 도구 버전을 적는다. 못 구하면 "unknown". 이벤트 루프를 막지 않는다(#55 - Windows 셸로 묻는 npm 은 수백 ms). */
async function toolVersion(cmd: string, env: Record<string, string>): Promise<string> {
  const signal = workSignal();
  signal?.throwIfAborted();
  const token = cmd.trim().split(/\s+/)[0] ?? "";
  if (!/^[A-Za-z0-9._-]{1,40}$/.test(token)) return "unknown";
  const hit = versionCache.get(token);
  if (hit !== undefined) return hit;
  // 임시 책상이 아닌 곳에서 묻는다 - head 가 심은 실행 파일이 걸리지 않게.
  const out = await new Promise<string | null>((res) => {
    execFile(token, ["--version"], { cwd: tmpdir(), env, signal, shell: process.platform === "win32", encoding: "utf8", timeout: 20_000, windowsHide: true }, (err, stdout) => res(err === null ? stdout : null));
  });
  const line = out === null ? undefined : out.split(/\r?\n/).find((l) => l.trim() !== "");
  const v = line === undefined ? "unknown" : `${token} ${line.trim()}`;
  versionCache.set(token, v);
  return v;
}

/**
 * 임시 책상의 낯선 파일: 추가·수정된 것. 연결해 온 폴더는 뺀다.
 * 서브모듈 변경도 본다 - head 의 .gitmodules `ignore = all` 이 검사를 꺼 버리지 못하게 명령줄로 못 박는다.
 */
async function strayPaths(wt: string, borrowed: readonly string[]): Promise<string[]> {
  const args = ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=none", "--", "."];
  for (const b of borrowed) args.push(`:(exclude)${b}`);
  const entries = (await gitAsync(wt, args)).split("\0").filter((e) => e !== "");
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
  workSignal()?.throwIfAborted();
  const secrets = secretValues(opts.env, registeredSecretValues(opts.app));
  const mask = outputMasker(secrets);
  const now = opts.now ?? (() => new Date());
  const maxBytes = opts.maxOutputBytes ?? DEFAULT_MAX_OUTPUT;
  const read = await (opts.readContext ?? readContext)({ repoDir: opts.repoDir, home: opts.home, base: opts.base, head: opts.head });
  if (!read.ok) return { kind: "refused", code: read.code, message: mask(read.message) };
  const ctx = read.ctx;
  const gate = await opts.admit?.({ repoRoot: ctx.repo.rootCommit, commit: ctx.headCommit, tree: ctx.headTree }) ?? null; // GUARD:orb79-external-await
  if (gate !== null) return { kind: "refused", code: gate.code, message: mask(gate.message) };

  const resolved = (await resolvePolicyFor(ctx, opts.home));
  if (!resolved.ok) return { kind: "refused", code: resolved.code, message: mask(resolved.message) };
  const { file: policy, contract } = resolved.value;

  const notes: string[] = [];
  if (ctx.baseNote !== null) notes.push(ctx.baseNote);
  if (contract.source === "protected-base" && (await headChangesPolicy(ctx.top, ctx.baseCommit, ctx.headCommit))) {
    notes.push("head 가 정책 파일을 바꿨어요. 적용한 정책은 base 의 것이에요(head 의 변경은 무시)");
  }

  // 영수증이 가리킬 변경 기록(정식 관리는 뒤 이슈 - 여기서는 최소 기록).
  const change = (await changeOf(ctx));
  const changeId = change.id;

  const work = mkdtempSync(join(tmpdir(), "orbit-check-"));
  const wt = join(work, "w");
  const noHooks = join(work, "no-hooks");
  mkdirSync(noHooks);
  const linked: string[] = [];
  let added = false;
  try {
    // 훅을 끄고 꺼낸다 - 깨끗한 책상을 만드는 데 내 저장소의 훅이 끼지 않게.
    const add = tryGitSync(ctx.top, ["worktree", "add", "--detach", "--quiet", wt, ctx.headCommit], { configs: [`core.hooksPath=${noHooks}`] });
    if (add.status !== 0) return { kind: "refused", code: "SETUP_FAILED", message: `임시 책상을 못 만들었어요: ${mask(add.stderr.trim())}` };
    added = true;
    const identityBefore = (await gitAsync(wt, ["rev-parse", "HEAD^{tree}"])).trim() === ctx.headTree;

    // 연결해 온 폴더는 검사 도중 수정될 수 있다(막을 수 없다) - 전후 지문을 비교해 바뀌면 낯선 파일로 기록한다.
    const before = new Map<string, Map<string, string>>();
    if (opts.wrap !== undefined && policy.borrow.length > 0) notes.push(`실행 환경 안에서는 연결 폴더를 붙이지 않았어요(${policy.borrow.join(", ")}) - 실행 환경이 이 PC 폴더에 닿지 않게`);
    for (const name of opts.wrap === undefined ? policy.borrow : []) {
      const src = join(ctx.top, name);
      const dest = join(wt, name);
      if (existsSync(src) && !existsSync(dest)) {
        before.set(name, await snapshotDir(src));
        symlinkSync(src, dest, "junction");
        linked.push(name);
      } else notes.push(`연결 못 함: ${name}(${existsSync(src) ? "임시 책상에 같은 이름이 이미 있어요" : "내 폴더에 없어요"})`);
    }

    const env = childEnv(opts.env);
    const results: { cmd: PolicyCommand; r: CommandResult; version: string }[] = [];
    let placeProblem: string | null = null;
    for (const cmd of policy.commands) {
      workSignal()?.throwIfAborted();
      if (opts.wrap === undefined) {
        const r = await runCommand(cmd.run, wt, env, policy.timeoutSec, maxBytes, { jobShell: opts.jobShell, beforeLaunch: opts.beforeLaunch });
        if (r.note !== undefined && !notes.includes(r.note)) notes.push(r.note);
        results.push({ cmd, r, version: await toolVersion(cmd.run, env) });
        continue;
      }
      // 실행 장소 안에서 돈다 - 이 PC 의 도구 버전은 그 안의 도구가 아니므로 적지 않는다(unknown).
      const w = await opts.wrap({ run: cmd.run, cwd: wt });
      let r: CommandResult;
      let afterProblem: string | null = null;
      try {
        opts.beforeLaunch?.();
        r = await runArgv(w.cli, w.args, { cwd: tmpdir(), env, timeoutSec: policy.timeoutSec, maxBytes });
      } finally {
        // 실행 직전 중단·예외도 이미 준비한 장소의 정리를 건너뛰지 않는다.
        try { afterProblem = w.after === undefined ? null : await cleanupWork(() => w.after!()); }
        catch (e) { afterProblem = `실행 환경 정리 중 오류: ${mask(String((e as Error).message ?? e))}`; }
      }
      if (r.started && r.exitCode === 125) notes.push(`실행 환경 고장일 수 있어요(${w.cli} 종료 코드 125 - 명령이 돌기 전에 실행 환경이 실패): ${cmd.name}`);
      results.push({ cmd, r, version: "unknown" });
      // 정리(after)는 늘 시도하되, 시간 초과로 끊은 장소 클라이언트가 끝났는지 모르면 정리 결과를 믿지 않는다 -
      // 살아 있는 클라이언트가 정리 뒤에 늦게 만든 것(컨테이너 등)이 남을 수 있다(#59 r3).
      placeProblem = afterProblem ?? (r.timedOut && r.note !== undefined ? `${r.note} - docker 같은 실행 환경 클라이언트가 아직 살아 있을 수 있어요. 그러면 정리한 뒤에 늦게 만든 컨테이너가 남을 수 있어요` : null);
      if (placeProblem !== null) {
        notes.push(`실행 환경 문제 - 남은 명령을 돌리지 않고 책상을 이 PC 의 git 으로 읽지 않았어요: ${placeProblem}`);
        break;
      }
    }
    if (opts.wrap !== undefined) notes.push("이 PC 셸 없이 실행 환경 안에서 검사했어요");

    // 검사가 끝난 뒤 책상 상태: HEAD 가 그대로인가(검사 중 reset·커밋 차단), 낯선 파일, 연결한 폴더의 변경.
    const stray: string[] = [];
    let identityVerified = identityBefore;
    if (placeProblem !== null) {
      // 장소가 책상의 .git 을 바꿨을 수 있다 - 이 PC 의 git 으로 읽으면 장소가 심은 설정을 이 PC 에서 실행하게 된다.
      identityVerified = false;
      stray.push(`(실행 환경 문제로 책상을 읽지 않음: ${placeProblem})`);
    } else {
      try {
        const headNow = (await gitAsync(wt, ["rev-parse", "HEAD"])).trim();
        const treeNow = (await gitAsync(wt, ["rev-parse", "HEAD^{tree}"])).trim();
        if (headNow !== ctx.headCommit || treeNow !== ctx.headTree) {
          identityVerified = false;
          stray.push(`(검사 중 HEAD 가 바뀜: ${headNow.slice(0, 12)})`);
        }
        stray.push(...(await strayPaths(wt, linked)));
      } catch (e) {
        identityVerified = false;
        stray.push(`(검사 뒤 상태를 읽지 못함: ${(e as Error).message.slice(0, 80)})`);
      }
    }
    for (const [name, snap] of before) {
      try {
        const changed = diffSnapshots(snap, await snapshotDir(join(ctx.top, name)));
        stray.push(...changed.map((c) => `${name}/${c} (연결한 폴더가 검사 중 바뀜)`));
      } catch (e) {
        stray.push(`${name} (연결한 폴더 변경을 확인하지 못함: ${(e as Error).message.slice(0, 80)})`);
      }
    }
    const strayMasked = stray.map(mask);

    const tapRun = results.find((x) => x.cmd.report === "tap");
    // 요약 해석은 원본 출력으로 한다 - 가림이 숫자(`# tests 3600`)를 바꿔 정상 검사를 거짓 미검증으로 만들지 않게. 저장·해시는 가린 텍스트(원본에서 파생한 문장 `tap.reason` 도 저장 전에 가린다).
    const tapText = tapRun === undefined ? "" : mask(tapRun.r.truncated ? maskTruncatedOutput(tapRun.r.stdout, secrets) : tapRun.r.stdout);
    const tap =
      tapRun === undefined || !tapRun.r.started
        ? ({ parsed: false, reason: "TAP 명령이 실행되지 못했어요" } as const)
        : tapRun.r.truncated
          ? ({ parsed: false, reason: `TAP 출력이 ${maxBytes}바이트를 넘어 잘려서 뒤쪽 요약을 믿을 수 없어요` } as const)
          : parseTap(tapRun.r.stdout);
    const counts: ReportCounts | null = tap.parsed ? tap.counts : null;
    for (const x of results) if (x.r.truncated && x !== tapRun) notes.push(`출력이 잘렸어요: ${x.cmd.name}`);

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

    // 기본값은 "failed" - 모든 증거가 명시적으로 갖춰졌을 때만 "passed" 가 된다.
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
      commands: executed.map((x) => ({ cmd: mask(x.cmd.run), toolVersion: mask(x.version), exitCode: x.r.exitCode })),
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
      `검사 기록 ${id}`,
      `저장소 ${ctx.repo.localName} 루트 ${ctx.repo.rootCommit}`,
      `head ${ctx.headCommit} tree ${ctx.headTree}`,
      `정책 ${contract.source} ${contract.fingerprint}`,
      ...(opts.wrap === undefined ? [] : ["실행 환경: 감싼 실행. 이 PC 셸 없이 돌아서 도구 버전은 그 안의 것이라 적지 않았어요"]),
      ...(tap.parsed ? [] : [`TAP 해석 실패: ${mask(tap.reason)}`]),
      ...(strayMasked.length > 0 ? [`낯선 파일: ${strayMasked.join(", ")}`] : []),
      "",
    ];
    for (const x of results) {
      logLines.push(
        `$ ${mask(x.cmd.run)}`,
        `종료 코드: ${x.r.exitCode}${x.r.timedOut ? " (시간 초과)" : ""}${x.r.truncated ? " (출력이 잘림)" : ""}`,
        "--- stdout ---",
        x.r.truncated ? maskTruncatedOutput(x.r.stdout, secrets) : mask(x.r.stdout),
        "--- stderr ---",
        x.r.truncated ? maskTruncatedOutput(x.r.stderr, secrets) : mask(x.r.stderr),
        "",
      );
    }

    // 영수증은 마지막에 확정한다 - 로그를 못 쓰면 통과 영수증이 남지 않게.
    saveChange(ctx.store, change);
    const logPath = saveLog(ctx.store, id, mask(`${logLines.join("\n")}\n`));
    const receiptPath = saveReceipt(ctx.store, receipt);
    const current = buildCurrent(ctx, contract.fingerprint);
    return { kind: "receipt", receipt, verdict: judgeEvidence(receipt, current), status: statusOf([receipt], current), receiptPath, logPath, notes };
  } finally {
    await cleanup(ctx.top, work, wt, noHooks, added, notes);
    for (let i = 0; i < notes.length; i++) notes[i] = mask(notes[i] as string);
  }
}

/**
 * 임시 책상 정리. 모든 연결을 먼저 끊고(이름을 바꾼 것 포함), 하나라도 못 끊었으면 아무것도 재귀 삭제하지 않고 남겨 둔다.
 * 정리 실패는 예외로 터뜨리지 않고 notes 에 경로와 함께 남긴다(이미 만든 영수증을 가리지 않게).
 */
async function cleanup(top: string, work: string, wt: string, noHooks: string, added: boolean, notes: string[]): Promise<void> {
  let safe = true;
  if (existsSync(wt)) {
    try {
      const links = await removeLinks(wt);
      safe = links.failed.length === 0;
      if (!safe) notes.push(`정리 못 함: 연결을 끊지 못해 임시 폴더를 지우지 않고 남겼어요(${work}) - ${links.failed.map((f) => f.path).join(", ")}`);
    } catch (e) { safe = false; notes.push(`정리 못 함: 연결을 확인하지 못해 임시 폴더를 남겼어요(${work}) - ${(e as Error).message}`); }
  }
  if (safe && added) {
    try { cleanupWork(() => tryGitSync(top, ["worktree", "remove", "--force", wt], { configs: [`core.hooksPath=${noHooks}`] })); }
    catch (e) { notes.push(`정리 못 함: ${(e as Error).message}`); }
  }
  try {
    if (safe && existsSync(wt)) await rm(wt, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch (e) {
    notes.push(`정리 못 함: 임시 폴더를 지우지 못했어요(${wt}) - 남은 프로세스가 쓰는 중일 수 있어요: ${(e as Error).message}`);
  }
  try { cleanupWork(() => tryGitSync(top, ["worktree", "prune"])); }
  catch (e) { notes.push(`정리 못 함: ${(e as Error).message}`); }
  try {
    if (safe && !existsSync(wt)) await rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch (e) {
    notes.push(`정리 못 함: ${work} - ${(e as Error).message}`);
  }
}
