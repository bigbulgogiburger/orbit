// git 실행 - 셸 없이 인자 배열로만 부른다(리비전·경로가 명령으로 해석되지 않게).
// 무거운 읽기는 비동기(tryGitAsync)로, 쓰기는 동기 실행과 직후 기록을 한 구간으로 유지한다(#79 R3).
// 두 길은 같은 인자·환경 규칙(invocation)을 쓴다.
import { spawn, spawnSync } from "node:child_process";
import { workSignal } from "../core/drain.ts";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { childEnv } from "./secrets.ts";
import { killTree } from "./proc.ts";

export class GitError extends Error {
  readonly args: string[];
  readonly stderr: string;
  readonly timedOut: boolean;
  constructor(args: string[], stderr: string, timedOut = false) {
    super(`git ${args.join(" ")} 실패: ${stderr.trim() || "(출력 없음)"}`);
    this.name = "GitError";
    this.args = args;
    this.stderr = stderr;
    this.timedOut = timedOut;
  }
}

export type GitResult = { status: number | null; stdout: string; stderr: string; timedOut?: true };
export type GitOptions = { input?: string; configs?: string[] };
type AsyncGitOptions = GitOptions & { timeoutSec?: number };

/**
 * git 을 띄운 횟수(시험이 "다시 띄우지 않았다"를 확인할 때만 읽는다).
 * sync 를 배열로 두면 동기로 띄운 git 의 인자를 적는다 - 시험이 읽기·쓰기의 실행 방식을 확인할 때만 켠다.
 */
export const gitSpawns: { n: number; sync: string[][] | null; calls: string[][] | null } = { n: 0, sync: null, calls: null };

const OID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const MEMO_BYTES = 8 * 1024 * 1024; // 기억 전체 상한(바이트)
const MEMO_VALUE_MAX = 256 * 1024; // 답 하나 상한(바이트) - 넘으면 기억하지 않는다
const memo = new Map<string, { v: string; bytes: number }>();
let memoBytes = 0;

/**
 * 객체 id(내용 주소)로만 묻고 커밋 그래프를 따라가지 않는 질문 - 커밋의 트리·커밋 안 경로의 blob·blob 내용 - 의 답은 바뀌지 않는다
 * (Orbit 의 git 은 replace refs 를 따르지 않는다 - 아래 GIT_NO_REPLACE_OBJECTS - 그래서 같은 id 는 늘 같은 내용이다).
 * 같은 프로세스에서 같은 질문에 git 을 다시 띄우지 않게 성공한 답만 기억한다(작은 답만, 전체 바이트 상한 안에서 오래된 것부터 버림).
 * 루트 커밋·merge-base 처럼 그래프를 따라가는 답(shallow 경계·graft 로 바뀜), ref·작업 폴더·저장소 설정(diff 출력)에 따라 바뀌는 답은 기억하지 않는다.
 */
function remembered(key: string, ask: () => string | null): string | null {
  return recalled(key) ?? remember(key, ask());
}

function recalled(key: string): string | undefined {
  const hit = memo.get(key);
  if (hit !== undefined) {
    memo.delete(key);
    memo.set(key, hit);
    return hit.v;
  }
  return undefined;
}

function remember(key: string, v: string | null): string | null {
  if (v !== null) {
    const bytes = Buffer.byteLength(v) + Buffer.byteLength(key);
    if (bytes <= MEMO_VALUE_MAX) {
      const previous = memo.get(key);
      if (previous !== undefined) memoBytes -= previous.bytes;
      memo.delete(key);
      memo.set(key, { v, bytes });
      memoBytes += bytes;
      for (const [k, e] of memo) {
        if (memoBytes <= MEMO_BYTES) break;
        memo.delete(k);
        memoBytes -= e.bytes;
      }
    }
  }
  return v;
}

async function rememberedAsync(key: string, ask: () => Promise<string | null>): Promise<string | null> {
  return recalled(key) ?? remember(key, await ask());
}
const memoKey = (...parts: string[]): string => parts.join("\0");

// git 은 검사 대상 head 가 저장소 설정(core.fsmonitor 등)에 걸어 둔 프로그램을 실행할 수 있다.
// 그래서 부모 환경을 그대로 주지 않고 허용 목록 환경만 준다(GIT_DIR 류도 자연히 빠진다). fsmonitor 는 늘 끈다.
// replace refs(`git replace`)도 따르지 않는다 - 같은 커밋 id 가 저장소 안 바꿔치기 목록에 따라 다른 트리를 보이면, 판정·검사·리뷰·병합이
// 서로 다른 내용을 볼 수 있다. Orbit 은 늘 실제 객체만 본다.
/** git 에 넘길 인자·환경 - 동기·비동기 두 길이 함께 쓴다(한쪽만 규칙이 바뀌지 않게). */
export function invocation(args: string[], opts: GitOptions = {}): { full: string[]; env: NodeJS.ProcessEnv } {
  const env: NodeJS.ProcessEnv = { ...childEnv(process.env), GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", GIT_NO_REPLACE_OBJECTS: "1" };
  const full = ["-c", "core.fsmonitor=false", ...(opts.configs ?? []).flatMap((c) => ["-c", c]), ...args];
  return { full, env };
}

const MAX_GIT_OUTPUT = 256 * 1024 * 1024;
const stops = new WeakMap<AbortSignal, { pending: number; unknown: boolean }>();
function stopState(signal: AbortSignal): { pending: number; unknown: boolean } {
  let state = stops.get(signal);
  if (state === undefined) { state = { pending: 0, unknown: false }; stops.set(signal, state); }
  return state;
}
/** 취소한 Git 트리의 종료를 확인하지 못했으면 worker가 성공적인 종료 응답을 보내지 못하게 한다. */
export const gitStopConfirmed = (signal: AbortSignal): boolean => { const s = stops.get(signal); return s === undefined || (s.pending === 0 && !s.unknown); };

export function tryGit(cwd: string, args: string[], opts: GitOptions = {}): GitResult {
  workSignal()?.throwIfAborted();
  const { full, env } = invocation(args, opts);
  gitSpawns.n++;
  gitSpawns.sync?.push(args);
  gitSpawns.calls?.push(args);
  const r = spawnSync("git", full, {
    cwd,
    env,
    encoding: "utf8",
    input: opts.input,
    maxBuffer: MAX_GIT_OUTPUT,
    windowsHide: true,
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? (r.error ? gitSpawnError(r.error, cwd) : "") };
}

/**
 * 띄우지 못했을 때의 글 - OS 오류 원문("spawnSync git ENOENT") 대신 사람이 읽는 문장으로.
 * 없는 폴더에서 띄워도 ENOENT 라서(#246), 작업 폴더가 있을 때만 "git 을 못 찾았다"로 본다.
 */
function gitSpawnError(e: Error, cwd: string): string {
  if ((e as NodeJS.ErrnoException).code !== "ENOENT") return String(e);
  return existsSync(cwd) ? "git 실행 파일을 찾지 못했어요" : `작업 폴더가 없어요: ${cwd}`;
}

export function git(cwd: string, args: string[], opts: GitOptions = {}): string {
  const r = tryGit(cwd, args, opts);
  if (r.status !== 0) throw new GitError(args, r.stderr);
  return r.stdout;
}

/**
 * 읽기 전용. tryGit 과 같은 인자·환경으로 띄우되 이벤트 루프를 막지 않는다. 취소·출력 상한 때 트리를 끊는다.
 * 쓰기는 tryGit으로 실행하고 직후 기록까지 같은 동기 구간에서 끝낸다.
 * git 은 늘 바로 띄운다(#176) - 읽기마다 작업 개체·실행기 프로세스를 두면 카드·출처·게이트가 두 배 가까이 느려졌다.
 * 그래서 Windows 에서는 취소한 트리를 끊되 전체 종료를 증명하지 못하므로 모름(GIT_STOP_UNCONFIRMED)으로 끝낸다.
 * 띄우지 못하면(ENOENT 등) status null 과 그 오류 글.
 */
export function tryGitAsync(cwd: string, args: string[], opts: AsyncGitOptions = {}): Promise<GitResult> {
  const signal = workSignal(); // GUARD:orb79-r3-read-cancel
  signal?.throwIfAborted();
  const { full, env } = invocation(args, opts);
  return new Promise((done) => {
    gitSpawns.n++;
    gitSpawns.calls?.push(args);
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const finish = (r: GitResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      done(r);
    };
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let bytes = 0;
    let over = false;
    let spawnError: Error | null = null;
    let stopping = false, closed = false;
    let closedDone: (() => void) | undefined;
    const close = new Promise<void>(r => { closedDone = r; });
    const waitClose = async (ms: number): Promise<void> => {
      let timer: NodeJS.Timeout | undefined;
      try { await Promise.race([close, new Promise<void>(r => { timer = setTimeout(r, ms); })]); }
      finally { clearTimeout(timer); }
    };
    let child: ReturnType<typeof spawn>;
    const stopTree = async (): Promise<boolean> => {
      // 부모 close와 무관하게 항상 트리 끊기를 시도한다. 성공 코드는 전체 종료의 증명이 아니다.
      try { await killTree(child); } catch { /* 아래의 전체 트리 확인만 믿는다 */ }
      await waitClose(1000);
      // Windows 의 taskkill /T 는 부모 연결로 찾은 자손만 끊는다. 작업 개체가 없으니 전체 종료는 증명하지 못한다(#176).
      if (process.platform === "win32") return false; // GUARD:orb176-win-unknown
      const until = Date.now() + 1000;
      while (child.pid !== undefined) {
        try { process.kill(-child.pid, 0); }
        catch (e) { return closed && (e as NodeJS.ErrnoException).code === "ESRCH"; }
        if (Date.now() >= until) break;
        await new Promise(r => setTimeout(r, 20));
      }
      return false;
    };
    const stop = async (reason: string, timedOut = false): Promise<void> => {
      if (settled || stopping) return;
      stopping = true;
      const state = signal === undefined ? undefined : stopState(signal);
      if (state !== undefined) state.pending++;
      const confirmed = await stopTree(); // GUARD:orb79-r2-whole-tree
      if (state !== undefined) { state.pending--; state.unknown ||= !confirmed; }
      if (!confirmed) { child.stdin?.destroy(); child.stdout?.destroy(); child.stderr?.destroy(); child.unref(); }
      finish({ status: null, stdout: "", stderr: !confirmed ? "GIT_STOP_UNCONFIRMED: Git 프로세스 트리 종료를 확인하지 못했어요" : reason, ...(timedOut ? { timedOut: true } : {}) });
    };
    const abort = (): void => { void stop("Git 실행이 취소됐어요"); };
    try {
      // Node의 signal 옵션은 루트만 먼저 끊는다. 트리를 찾을 수 있을 때 직접 끊고 close까지 기다린다.
      // 실행기·작업 개체를 거치지 않는다(#176) - 읽기마다 node·PowerShell 을 더 띄우는 비용이 git 실행 시간과 맞먹었다.
      child = spawn("git", full, { cwd, env, windowsHide: true, detached: process.platform !== "win32", stdio: [opts.input === undefined ? "ignore" : "pipe", "pipe", "pipe"] }); // GUARD:orb176-direct-spawn
    } catch (e) {
      finish({ status: null, stdout: "", stderr: String(e) });
      return;
    }
    const take =
      (into: Buffer[]) =>
      (d: Buffer): void => {
        if (over) return;
        bytes += d.length;
        if (bytes > MAX_GIT_OUTPUT) {
          over = true;
          void stop(`git 출력이 ${MAX_GIT_OUTPUT}바이트를 넘어 멈췄어요`);
          return;
        }
        into.push(d);
      };
    child.stdout?.on("data", take(out));
    child.stderr?.on("data", take(err));
    child.on("error", (e) => {
      spawnError = e;
      if (child.pid === undefined) finish({ status: null, stdout: "", stderr: gitSpawnError(e, cwd) });
    });
    child.on("close", (code) => {
      closed = true;
      closedDone?.();
      if (stopping) return;
      // 자연 종료에는 취소 확인을 붙이지 않는다 - 어느 플랫폼이든 종료 코드대로 반환한다.
      const stderr = Buffer.concat(err).toString("utf8");
      if (over) finish({ status: null, stdout: "", stderr: `git 출력이 ${MAX_GIT_OUTPUT}바이트를 넘었어요` });
      else finish({ status: code, stdout: Buffer.concat(out).toString("utf8"), stderr: stderr !== "" || spawnError === null ? stderr : gitSpawnError(spawnError, cwd) }); // GUARD:orb79-r3-normal-exit
    });
    if (opts.timeoutSec !== undefined) timer = setTimeout(() => void stop("Git 실행 시간이 끝났어요", true), opts.timeoutSec * 1000);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    if (opts.input !== undefined) {
      child.stdin?.on("error", () => {
        /* git 이 입력을 다 읽기 전에 끝나면 EPIPE - 결과는 종료 코드로 본다 */
      });
      child.stdin?.end(opts.input);
    }
  });
}

export async function gitAsync(cwd: string, args: string[], opts: AsyncGitOptions = {}): Promise<string> {
  const r = await tryGitAsync(cwd, args, opts);
  if (r.status !== 0) throw new GitError(args, r.stderr, r.timedOut);
  return r.stdout;
}

const one = (s: string): string => s.trim();

export function toplevel(cwd: string): string {
  return resolve(one(git(cwd, ["rev-parse", "--show-toplevel"])));
}

/** 같은 저장소의 worktree 들이 함께 쓰는 .git 폴더. */
export function commonDir(cwd: string): string {
  return resolve(cwd, one(git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"])));
}

/** 리비전을 커밋 OID 로. 옵션처럼 보이는 값·없는 값은 null. */
export function resolveCommit(cwd: string, rev: string): string | null {
  if (rev === "" || rev.startsWith("-")) return null;
  const r = tryGit(cwd, ["rev-parse", "--verify", "--quiet", `${rev}^{commit}`]);
  return r.status === 0 ? one(r.stdout) : null;
}

export function treeOf(cwd: string, commit: string): string {
  const ask = (): string => one(git(cwd, ["rev-parse", `${commit}^{tree}`]));
  return OID.test(commit) ? (remembered(memoKey("tree", cwd, commit), ask) as string) : ask();
}

/** head 이력의 루트 커밋. 루트가 여럿이면 가장 오래된 것(시각이 같으면 OID 가 작은 것). */
export function rootCommit(cwd: string, head: string): string {
  return rootFromLog(git(cwd, ["log", "--max-parents=0", "--format=%H %ct", head]));
}

function rootFromLog(log: string): string {
  const lines = log.split("\n").filter((l) => l.trim() !== "");
  const roots = lines.map((l) => {
    const [oid = "", ct = "0"] = l.trim().split(" ");
    return { oid, ct: Number(ct) };
  });
  roots.sort((a, b) => a.ct - b.ct || (a.oid < b.oid ? -1 : a.oid > b.oid ? 1 : 0));
  const first = roots[0];
  if (first === undefined) throw new GitError(["log", "--max-parents=0"], "루트 커밋을 찾지 못했어요");
  return first.oid;
}

export function blobOid(cwd: string, commit: string, path: string): string | null {
  const ask = (): string | null => {
    const r = tryGit(cwd, ["rev-parse", "--verify", "--quiet", `${commit}:${path}`]);
    return r.status === 0 ? one(r.stdout) : null;
  };
  return OID.test(commit) ? remembered(memoKey("blob", cwd, commit, path), ask) : ask(); // 없음(null)은 기억하지 않는다
}

export function blobText(cwd: string, oid: string): string {
  const ask = (): string => git(cwd, ["cat-file", "blob", oid]);
  return OID.test(oid) ? (remembered(memoKey("cat", cwd, oid), ask) as string) : ask();
}

/** base..head diff 의 patch-id. 공백 차이를 지우지 않는다(`--verbatim`). 비어 있으면 "unknown". 외부 diff·textconv 프로그램은 쓰지 않는다. */
export function patchIdOf(cwd: string, base: string, head: string, diff: string | null = diffOf(cwd, base, head)): string {
  if (diff === null || diff === "") return "unknown";
  const r = tryGit(cwd, ["patch-id", "--verbatim"], { input: diff });
  const id = r.status === 0 ? r.stdout.trim().split(/\s+/)[0] : undefined;
  return id !== undefined && id !== "" ? id : "unknown";
}

const DIFF_ARGS = ["diff", "--binary", "--full-index", "--no-ext-diff", "--no-textconv"];

/** 고정 diff: base→head 의 내용 차이(이진 포함). 외부 diff·textconv 프로그램은 쓰지 않는다. 못 만들면 null. */
export function diffOf(cwd: string, base: string, head: string): string | null {
  const r = tryGit(cwd, [...DIFF_ARGS, base, head]);
  return r.status === 0 ? r.stdout : null;
}

/** diffOf 와 같은 diff 를 이벤트 루프를 막지 않고(#55). */
export async function diffOfAsync(cwd: string, base: string, head: string): Promise<string | null> {
  const r = await tryGitAsync(cwd, [...DIFF_ARGS, base, head]);
  return r.status === 0 ? r.stdout : null;
}

/** 원격 주소에서 자격 정보(`user:token@`)를 지운다. 없으면 null. */
export function remoteUrl(cwd: string): string | null {
  const r = tryGit(cwd, ["config", "--get", "remote.origin.url"]);
  const url = r.status === 0 ? one(r.stdout) : "";
  if (url === "") return null;
  return url.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@]*@/i, "$1");
}

/**
 * 프로젝트가 지켜볼 가지 후보(#243) - 저장소의 지금 가지(HEAD 가 가리키는 가지, 그 가지에 커밋이 있을 때),
 * 없으면 main → master 순으로 있는 것. 셋 다 없으면 null(부르는 쪽이 기본값을 그대로 둔다).
 */
export function watchBranchOf(cwd: string): string | null {
  // --short 는 같은 이름 태그가 있으면 "heads/<가지>" 로 줄여 준다 - 전체 ref 를 받아 refs/heads/ 만 뗀다.
  const sym = tryGit(cwd, ["symbolic-ref", "--quiet", "HEAD"]);
  const ref = sym.status === 0 ? one(sym.stdout) : "";
  const head = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : "";
  for (const b of [head, "main", "master"]) if (b !== "" && resolveCommit(cwd, `refs/heads/${b}`) !== null) return b;
  return null;
}

/** 기본 base: origin/HEAD → main → master 순서로 찾아 head 와의 merge-base. 못 찾으면 null. */
export function defaultBase(cwd: string, head: string): string | null {
  const refs: string[] = [];
  const sym = tryGit(cwd, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]);
  if (sym.status === 0 && one(sym.stdout) !== "") refs.push(one(sym.stdout));
  refs.push("refs/heads/main", "refs/heads/master", "refs/remotes/origin/main", "refs/remotes/origin/master");
  for (const ref of refs) {
    const oid = resolveCommit(cwd, ref);
    if (oid === null) continue;
    const mb = tryGit(cwd, ["merge-base", oid, head]);
    if (mb.status === 0 && one(mb.stdout) !== "") return one(mb.stdout);
  }
  return null;
}

export const sha256 = (data: string | Buffer): string => createHash("sha256").update(data).digest("hex");

export const REPO_IDENTITY_TIMEOUT_SEC = 15;

/** 질문마다 동기판과 같은 명령·인자를 쓴다. rev-parse 질문들을 묶지 않는다. */
export async function toplevelAsync(cwd: string, timeoutSec?: number): Promise<string> {
  return resolve(one(await gitAsync(cwd, ["rev-parse", "--show-toplevel"], { timeoutSec }))); // GUARD:orb79-one-question
}

export async function commonDirAsync(cwd: string): Promise<string> {
  return resolve(cwd, one(await gitAsync(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"])));
}

export async function resolveCommitAsync(cwd: string, rev: string): Promise<string | null> {
  if (rev === "" || rev.startsWith("-")) return null;
  const r = await tryGitAsync(cwd, ["rev-parse", "--verify", "--quiet", `${rev}^{commit}`]);
  return r.status === 0 ? one(r.stdout) : null;
}

export async function treeOfAsync(cwd: string, commit: string): Promise<string> {
  const ask = async (): Promise<string> => one(await gitAsync(cwd, ["rev-parse", `${commit}^{tree}`]));
  return OID.test(commit) ? (await rememberedAsync(memoKey("tree", cwd, commit), ask) as string) : ask();
}

export async function rootCommitAsync(cwd: string, head: string, timeoutSec?: number): Promise<string> {
  return rootFromLog(await gitAsync(cwd, ["log", "--max-parents=0", "--format=%H %ct", head], { timeoutSec }));
}

export async function blobOidAsync(cwd: string, commit: string, path: string): Promise<string | null> {
  const ask = async (): Promise<string | null> => {
    const r = await tryGitAsync(cwd, ["rev-parse", "--verify", "--quiet", `${commit}:${path}`]);
    return r.status === 0 ? one(r.stdout) : null;
  };
  return OID.test(commit) ? rememberedAsync(memoKey("blob", cwd, commit, path), ask) : ask();
}

export async function blobTextAsync(cwd: string, oid: string): Promise<string> {
  const ask = (): Promise<string> => gitAsync(cwd, ["cat-file", "blob", oid]);
  return OID.test(oid) ? (await rememberedAsync(memoKey("cat", cwd, oid), ask) as string) : ask();
}

export async function patchIdOfAsync(cwd: string, base: string, head: string, diff?: string | null): Promise<string> {
  const bytes = diff === undefined ? await diffOfAsync(cwd, base, head) : diff;
  if (bytes === null || bytes === "") return "unknown";
  const r = await tryGitAsync(cwd, ["patch-id", "--verbatim"], { input: bytes });
  const id = r.status === 0 ? r.stdout.trim().split(/\s+/)[0] : undefined;
  return id !== undefined && id !== "" ? id : "unknown";
}

export async function defaultBaseAsync(cwd: string, head: string): Promise<string | null> {
  const refs: string[] = [];
  const sym = await tryGitAsync(cwd, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]);
  if (sym.status === 0 && one(sym.stdout) !== "") refs.push(one(sym.stdout));
  refs.push("refs/heads/main", "refs/heads/master", "refs/remotes/origin/main", "refs/remotes/origin/master");
  for (const ref of refs) {
    const oid = await resolveCommitAsync(cwd, ref); // GUARD:orb79-base-order
    if (oid === null) continue;
    const mb = await tryGitAsync(cwd, ["merge-base", oid, head]);
    if (mb.status === 0 && one(mb.stdout) !== "") return one(mb.stdout);
  }
  return null;
}
