// ssh 실행 장소에서 두뇌를 돌리고 바뀐 것을 이 PC 의 후보 폴더로 옮긴다(위임용 — 위임 연결은 통합 때 메인이 한다).
//  ① 원격 저장소(<remoteRoot>)에 같은 base 커밋이 있는지 본다(`git cat-file -t`) — 없으면 HOLD("원격 저장소에 base 가 없다")
//  ② 원격에 run 전용 worktree(<remoteRoot>/.orbit-wt/<runId>, base 에서 detach)를 만든다(원격 저장소 훅은 끈다)
//  ③ 그 안에서 두뇌를 띄운다(runBrain — 두뇌 어댑터는 그대로, 명령만 ssh 로 감싼다)
//  ④ 원격에서 `git add -A` 뒤 `git diff --cached --binary <base>` 를 바이트 그대로 받아 후보 폴더에 `git apply --index` 로 옮긴다
//  ⑤ 원격 worktree 는 끝나면(실패해도) 지운다.
// 원격 명령은 고정 말 + 안전 글자 말(remoteWords)로만 조립하고, ssh 는 이 PC 셸 없이 띄운다. ssh 자체의 고장(종료 코드 255)은 명령 실패와 구분해 HOLD.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runBrain } from "../brains/index.ts";
import { type BrainProfile, type BrainRun, type BrainTask, mustHold } from "../brains/types.ts";
import type { App } from "../core/app.ts";
import { tryGit } from "../runner/git.ts";
import { type ArgvResult, runArgv } from "../runner/proc.ts";
import { childEnv } from "../runner/secrets.ts";
import { type ExecLocation, type SshConfig, findLocation } from "./store.ts";
import { remoteWords, remoteWorktree, sshBase } from "./wrap.ts";

const OID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const STEP_TIMEOUT_SEC = 120;
/** 원격에서 받는 변경(패치) 상한 — 넘으면 잘린 패치를 옮기지 않고 HOLD. */
export const MAX_PATCH_BYTES = 64 * 1024 * 1024;

// 위임 경로가 준비한 원격 작업공간: 이 PC 의 후보 폴더(실제 경로) → 원격 worktree. 여기 없는 폴더로는 ssh 두뇌를 띄우지 않는다.
const prepared = new Map<string, string>();
export const preparedRemoteDir = (cwd: string): string | undefined => prepared.get(resolve(cwd));

export type SshRunInput = {
  /** 실행 장소 이름(또는 id) — ssh 여야 한다. */
  location: string;
  /** 원격 worktree 이름(<remoteRoot>/.orbit-wt/<runId>). */
  runId: string;
  /** 두뇌가 출발할 커밋(40·64자 OID). */
  base: string;
  /** 이 PC 의 후보 폴더 — base 에 있고 깨끗한 git 작업 폴더. 원격의 변경이 여기에 index 까지 옮겨진다. */
  candidateDir: string;
  profile: BrainProfile;
  task: Omit<BrainTask, "cwd">;
};

export type SshRunResult = {
  outcome: "applied" | "hold";
  /** HOLD 이유(applied 면 null). */
  reason: string | null;
  /** 장소 자체의 고장(ssh 연결 실패 등)이라 명령 실패와 다르다. */
  infraFailed: boolean;
  brain: BrainRun | null;
  /** 옮긴 파일 경로(후보 폴더 기준). */
  files: string[];
  /** 원격 worktree 를 지웠는가(만들지 않았으면 true). */
  cleaned: boolean;
  notes: string[];
};

const short = (s: string): string => s.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim().slice(0, 300);

export async function runOnSsh(app: App, input: SshRunInput): Promise<SshRunResult> {
  const notes: string[] = [];
  const hold = (reason: string, extra: Partial<SshRunResult> = {}): SshRunResult => ({ outcome: "hold", reason, infraFailed: false, brain: null, files: [], cleaned: true, notes, ...extra });
  const loc: ExecLocation | null = findLocation(app, input.location);
  if (loc === null || loc.kind !== "ssh") return hold(`ssh 실행 장소가 아니다: ${input.location}`);
  if (!OID.test(input.base)) return hold("base 는 커밋 OID 여야 한다");
  const cfg: SshConfig = loc.config;
  let wt: string;
  try {
    wt = remoteWorktree(cfg, input.runId);
  } catch (e) {
    return hold((e as Error).message);
  }
  // 후보 폴더는 base 그대로·깨끗해야 한다 — 옮긴 변경이 다른 것과 섞이지 않게.
  const head = tryGit(input.candidateDir, ["rev-parse", "HEAD"]);
  if (head.status !== 0 || head.stdout.trim() !== input.base) return hold("후보 폴더가 base 커밋에 있지 않다");
  const dirty = tryGit(input.candidateDir, ["status", "--porcelain", "--untracked-files=all"]);
  if (dirty.status !== 0 || dirty.stdout.trim() !== "") return hold("후보 폴더가 깨끗하지 않다");

  const env = childEnv(app.env);
  const remote = (words: string[], maxBytes = 1024 * 1024): Promise<ArgvResult> =>
    runArgv("ssh", [...sshBase(cfg), "--", ...remoteWords(words)], { cwd: tmpdir(), env, timeoutSec: STEP_TIMEOUT_SEC, maxBytes });
  const infra = (r: ArgvResult): string | null =>
    !r.started ? `ssh 를 띄우지 못했다 — ${short(r.stderr)}` : r.timedOut ? `원격이 ${STEP_TIMEOUT_SEC}초 안에 답하지 않았다` : r.exitCode === 255 ? `원격 연결 실패(장소 고장) — ${short(r.stderr)}` : null;
  const gitAt = (dir: string, ...args: string[]): string[] => ["git", "-C", dir, "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", ...args];

  // ① 원격 저장소에 base 가 있는가
  let r: ArgvResult;
  try {
    r = await remote(gitAt(cfg.remoteRoot, "cat-file", "-t", input.base));
  } catch (e) {
    return hold((e as Error).message);
  }
  const broke = infra(r);
  if (broke !== null) return hold(broke, { infraFailed: true });
  if (r.exitCode !== 0 || r.stdout.trim() !== "commit") return hold("원격 저장소에 base 가 없다 — 원격에 같은 커밋을 먼저 가져오세요(git fetch)");

  // ② run 전용 원격 worktree
  r = await remote(gitAt(cfg.remoteRoot, "worktree", "add", "--detach", "--quiet", wt, input.base));
  if (infra(r) !== null) return hold(infra(r) as string, { infraFailed: true });
  if (r.exitCode !== 0) return hold(`원격 worktree 를 만들지 못했다 — ${short(r.stderr)}`);

  const work = async (): Promise<SshRunResult> => {
    // ③ 두뇌 — 이 후보 폴더를 원격 worktree 로 잇는다(위임 경로가 준비한 곳만 ssh 두뇌가 뜬다).
    const key = resolve(input.candidateDir);
    prepared.set(key, wt);
    let brain: BrainRun;
    try {
      brain = await runBrain(app, { ...input.profile, location: loc.name }, { ...input.task, cwd: input.candidateDir });
    } finally {
      prepared.delete(key);
    }
    if (mustHold(brain)) return hold(`두뇌가 끝내지 못했다(${brain.outcome}) — ${short(brain.error ?? "")}`, { brain });

    // ④ 원격 변경 → 패치(바이트 그대로)
    let s = await remote(gitAt(wt, "add", "-A"));
    if (infra(s) !== null) return hold(infra(s) as string, { infraFailed: true, brain });
    if (s.exitCode !== 0) return hold(`원격에서 변경을 모으지 못했다 — ${short(s.stderr)}`, { brain });
    s = await remote(gitAt(wt, "diff", "--cached", "--binary", "--full-index", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "--src-prefix=a/", "--dst-prefix=b/", input.base), MAX_PATCH_BYTES);
    if (infra(s) !== null) return hold(infra(s) as string, { infraFailed: true, brain });
    if (s.exitCode !== 0) return hold(`원격 변경을 읽지 못했다 — ${short(s.stderr)}`, { brain });
    if (s.truncated) return hold(`원격 변경이 ${MAX_PATCH_BYTES}바이트를 넘는다 — 잘린 변경은 옮기지 않는다`, { brain });
    if (s.bytes.length === 0) return { outcome: "applied", reason: null, infraFailed: false, brain, files: [], cleaned: true, notes: [...notes, "변경 없음"] };

    // 후보 폴더에 index 까지 옮긴다 — git apply 는 작업공간 밖(..·절대 경로)·.git·링크 너머 경로를 거절한다.
    const tmp = mkdtempSync(join(tmpdir(), "orbit-ssh-patch-"));
    try {
      const file = join(tmp, "change.patch");
      writeFileSync(file, s.bytes);
      const ap = tryGit(input.candidateDir, ["apply", "--index", "--binary", "--whitespace=nowarn", file]);
      if (ap.status !== 0) return hold(`변경을 후보 폴더로 옮기지 못했다 — ${short(ap.stderr)}`, { brain });
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
    const names = tryGit(input.candidateDir, ["diff", "--cached", "--name-only", "-z"]);
    const files = names.stdout.split("\0").filter((x) => x !== "");
    return { outcome: "applied", reason: null, infraFailed: false, brain, files, cleaned: true, notes };
  };

  let result: SshRunResult;
  let cleaned = false;
  try {
    result = await work();
  } finally {
    // ⑤ 원격 worktree 정리(실패해도)
    const rm = await remote(gitAt(cfg.remoteRoot, "worktree", "remove", "--force", wt));
    cleaned = rm.started && rm.exitCode === 0;
    if (!cleaned) notes.push(`원격 worktree 를 지우지 못했다(${wt}) — ${short(rm.stderr)}`);
  }
  return { ...result, cleaned };
}
