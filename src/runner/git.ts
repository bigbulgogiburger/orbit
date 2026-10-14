// git 실행 — 셸 없이 인자 배열로만 부른다(리비전·경로가 명령으로 해석되지 않게).
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { childEnv } from "./secrets.ts";

export class GitError extends Error {
  readonly args: string[];
  readonly stderr: string;
  constructor(args: string[], stderr: string) {
    super(`git ${args.join(" ")} 실패: ${stderr.trim() || "(출력 없음)"}`);
    this.name = "GitError";
    this.args = args;
    this.stderr = stderr;
  }
}

export type GitResult = { status: number | null; stdout: string; stderr: string };
export type GitOptions = { input?: string; configs?: string[] };

/** git 을 띄운 횟수(시험이 "다시 띄우지 않았다"를 확인할 때만 읽는다). */
export const gitSpawns = { n: 0 };

const OID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const MEMO_BYTES = 8 * 1024 * 1024; // 기억 전체 상한(바이트)
const MEMO_VALUE_MAX = 256 * 1024; // 답 하나 상한(바이트) — 넘으면 기억하지 않는다
const memo = new Map<string, { v: string; bytes: number }>();
let memoBytes = 0;

/**
 * 객체 id(내용 주소)로만 묻고 커밋 그래프를 따라가지 않는 질문 — 커밋의 트리·커밋 안 경로의 blob·blob 내용 — 의 답은 바뀌지 않는다
 * (Orbit 의 git 은 replace refs 를 따르지 않는다 — 아래 GIT_NO_REPLACE_OBJECTS — 그래서 같은 id 는 늘 같은 내용이다).
 * 같은 프로세스에서 같은 질문에 git 을 다시 띄우지 않게 성공한 답만 기억한다(작은 답만, 전체 바이트 상한 안에서 오래된 것부터 버림).
 * 루트 커밋·merge-base 처럼 그래프를 따라가는 답(shallow 경계·graft 로 바뀜), ref·작업 폴더·저장소 설정(diff 출력)에 따라 바뀌는 답은 기억하지 않는다.
 */
function remembered(key: string, ask: () => string | null): string | null {
  const hit = memo.get(key);
  if (hit !== undefined) {
    memo.delete(key);
    memo.set(key, hit);
    return hit.v;
  }
  const v = ask();
  if (v !== null) {
    const bytes = Buffer.byteLength(v) + Buffer.byteLength(key);
    if (bytes <= MEMO_VALUE_MAX) {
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
const memoKey = (...parts: string[]): string => parts.join("\0");

// git 은 검사 대상 head 가 저장소 설정(core.fsmonitor 등)에 걸어 둔 프로그램을 실행할 수 있다.
// 그래서 부모 환경을 그대로 주지 않고 허용 목록 환경만 준다(GIT_DIR 류도 자연히 빠진다). fsmonitor 는 늘 끈다.
// replace refs(`git replace`)도 따르지 않는다 — 같은 커밋 id 가 저장소 안 바꿔치기 목록에 따라 다른 트리를 보이면, 판정·검사·리뷰·병합이
// 서로 다른 내용을 볼 수 있다. Orbit 은 늘 실제 객체만 본다.
export function tryGit(cwd: string, args: string[], opts: GitOptions = {}): GitResult {
  const env: NodeJS.ProcessEnv = { ...childEnv(process.env), GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", GIT_NO_REPLACE_OBJECTS: "1" };
  const full = ["-c", "core.fsmonitor=false", ...(opts.configs ?? []).flatMap((c) => ["-c", c]), ...args];
  gitSpawns.n++;
  const r = spawnSync("git", full, {
    cwd,
    env,
    encoding: "utf8",
    input: opts.input,
    maxBuffer: 256 * 1024 * 1024,
    windowsHide: true,
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? (r.error ? String(r.error) : "") };
}

export function git(cwd: string, args: string[], opts: GitOptions = {}): string {
  const r = tryGit(cwd, args, opts);
  if (r.status !== 0) throw new GitError(args, r.stderr);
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
  const lines = git(cwd, ["log", "--max-parents=0", "--format=%H %ct", head]).split("\n").filter((l) => l.trim() !== "");
  const roots = lines.map((l) => {
    const [oid = "", ct = "0"] = l.trim().split(" ");
    return { oid, ct: Number(ct) };
  });
  roots.sort((a, b) => a.ct - b.ct || (a.oid < b.oid ? -1 : a.oid > b.oid ? 1 : 0));
  const first = roots[0];
  if (first === undefined) throw new GitError(["log", "--max-parents=0"], "루트 커밋을 찾지 못했다");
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
export function patchIdOf(cwd: string, base: string, head: string): string {
  const diff = tryGit(cwd, ["diff", "--binary", "--full-index", "--no-ext-diff", "--no-textconv", base, head]);
  if (diff.status !== 0 || diff.stdout === "") return "unknown";
  const r = tryGit(cwd, ["patch-id", "--verbatim"], { input: diff.stdout });
  const id = r.status === 0 ? r.stdout.trim().split(/\s+/)[0] : undefined;
  return id !== undefined && id !== "" ? id : "unknown";
}

/** 고정 diff: base→head 의 내용 차이(이진 포함). 외부 diff·textconv 프로그램은 쓰지 않는다. 못 만들면 null. */
export function diffOf(cwd: string, base: string, head: string): string | null {
  const r = tryGit(cwd, ["diff", "--binary", "--full-index", "--no-ext-diff", "--no-textconv", base, head]);
  return r.status === 0 ? r.stdout : null;
}

/** 원격 주소에서 자격 정보(`user:token@`)를 지운다. 없으면 null. */
export function remoteUrl(cwd: string): string | null {
  const r = tryGit(cwd, ["config", "--get", "remote.origin.url"]);
  const url = r.status === 0 ? one(r.stdout) : "";
  if (url === "") return null;
  return url.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@]*@/i, "$1");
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
