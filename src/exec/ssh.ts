// ssh 실행 장소 - 원격에서 두뇌를 돌리고 바뀐 것을 이 PC 의 작업 폴더(위임 후보)로 옮긴다. 두뇌 칸의 runBrain 이 장소 감싸개(index.ts)로 이 세션을 쓴다 -
// 그래서 두뇌 프로필의 location 이 ssh 장소면 위임(delegate)이 따로 알 것 없이 이 길로 간다(#41).
//  ① 준비(start): 작업 폴더가 커밋(base) 위의 깨끗한 git 작업 폴더인지, 원격 저장소(<remoteRoot>)에 같은 base 가 있는지(`git cat-file -t`) 보고
//     run 전용 원격 worktree(<remoteRoot>/.orbit-wt/<이름>, base 에서 detach)를 만든다(원격 저장소 훅은 끈다)
//  ② 지시 파일(stage): 두뇌가 명령줄로 받는 이 PC 파일(파일 입력 CLI 의 --query-file)을 ssh stdin 으로 원격 임시 파일에 쓴다
//     (이 run 만의 새 0700 폴더 `mkdir -m 700` 안에 `dd of=<경로>` - 셸 없이, 원격 umask 와 무관하게 다른 사용자가 못 읽게)
//  ③ 두뇌: 명령을 `ssh … -- env -C <원격 worktree> <cli> …` 로 감싼다(wrap.ts)
//  ④ 끝(finish): 두뇌가 완료면 원격에서 `git add -A` 뒤 `git diff --cached --binary <base>` 를 바이트 그대로 받아 작업 폴더에 `git apply --index` 로 옮긴다.
//     원격 worktree·임시 파일은 끝나면(실패해도) 지운다.
// 원격 명령은 고정 말 + 안전 글자 말(remoteWords)로만 조립하고, ssh 는 이 PC 셸 없이 띄운다. ssh 자체의 고장(종료 코드 255)·무응답은 명령 실패와 구분해
// "장소 고장"(다시 해 볼 만함)으로, 원격에 base 없음·패치 상한·옮기기 실패는 사람이 봐야 하는 HOLD 로 둔다. 검사는 지금처럼 이 PC 후보 폴더에서(격리 아님).
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { runBrain } from "../brains/index.ts";
import { type BrainOutcome, type BrainProfile, type BrainRun, type BrainTask, mustHold } from "../brains/types.ts";
import type { App } from "../core/app.ts";
import { OrbitError } from "../core/errors.ts";
import { tryGit as tryGitSync, tryGitAsync } from "../runner/git.ts";
import { assertActive, cleanupForApp, cleanupWork, runForApp } from "../core/drain.ts";
import { type ArgvResult, runArgv } from "../runner/proc.ts";
import { childEnv, maskedShort, outputMasker, secretValues } from "../runner/secrets.ts";
import { outputMask } from "./output.ts";
import { prepareSshPin } from "./ssh-pin.ts";
import { type ExecLocation, type SshConfig, findLocation } from "./store.ts";
import { type Command, remoteWords, remoteWorktree, sshBase, wrapCommand } from "./wrap.ts";

const OID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const STAGE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
/** 한도 - 원격 변경(패치) 상한(넘으면 잘린 패치를 옮기지 않고 HOLD), 원격 단계 하나의 시간 제한, 옮길 지시 파일 상한. 시험이 줄여 쓴다. */
export const SSH_LIMITS = { patchBytes: 64 * 1024 * 1024, stepTimeoutSec: 120, stageBytes: 8 * 1024 * 1024 };

/** 같은 폴더인가 - 실제 경로로(Windows 는 대소문자 무시). 못 읽으면 다르다. */
function sameDir(a: string, b: string): boolean {
  try {
    const x = realpathSync.native(a);
    const y = realpathSync.native(b);
    return process.platform === "win32" ? x.toLowerCase() === y.toLowerCase() : x === y;
  } catch {
    return false;
  }
}

const CUT: ReadonlySet<BrainOutcome> = new Set(["timeout", "inactivity", "cancelled", "crash"]);

/** runOnSsh 가 부탁한 작업 폴더(실제 경로) → 원격 worktree 이름. 없으면 작업 폴더 이름(위임 후보는 run id). */
const names = new Map<string, string>();
/** runOnSsh 가 기다리는 세션 보고(부탁한 폴더만 남긴다 - 위임 경로는 두뇌 결과로 충분하다). */
const reports = new Map<string, SshReport>();

export type SshReport = {
  /** 원격 worktree 를 만들었다(두뇌까지 갈 수 있었다). */
  started: boolean;
  /** HOLD 이유(없으면 null). */
  reason: string | null;
  /** 장소 자체의 고장(ssh 연결 실패·무응답)이라 명령 실패와 다르다. */
  infraFailed: boolean;
  /** 옮긴 파일 경로(작업 폴더 기준). */
  files: string[];
  /** 원격 worktree·임시 파일을 지웠는가(만들지 않았으면 true, 만들기가 끊겨 만들어졌는지 모르면 false). */
  cleaned: boolean;
  notes: string[];
};

export type SshSession = {
  dir: string;
  start: () => Promise<{ hold: string; temporary: boolean } | null>;
  stage: (localFile: string) => Promise<string>;
  wrap: (c: Command) => Command;
  finish: (outcome: BrainOutcome) => Promise<{ stopped: boolean; problem: string | null; note: string | null }>;
};

/**
 * ssh 장소에서 한 번 두뇌를 돌릴 세션. cwd 는 이 PC 의 작업 폴더(위임 후보 worktree). exe 는 PATH 에서 찾은 ssh 실행 파일.
 * 이름이 안전하지 않으면 {hold}.
 */
export function sshSession(app: App, loc: Extract<ExecLocation, { kind: "ssh" }>, cwd: string, exe = "ssh"): SshSession | { hold: string } {
  assertActive(app);
  const cfg: SshConfig = loc.config;
  const key = resolve(cwd);
  const values = secretValues(app.env);
  const mask = outputMasker(values);
  let dir: string;
  try {
    dir = remoteWorktree(cfg, names.get(key) ?? basename(cwd));
  } catch (e) {
    return { hold: mask((e as Error).message) };
  }
  const env = childEnv(app.env);
  const diagnostic = (r: ArgvResult, prefix: string): string => maskedShort(`${prefix}${r.stderr}`, outputMask(r, values), 300);
  const report: SshReport = { started: false, reason: null, infraFailed: false, files: [], cleaned: true, notes: [] };
  const staged: string[] = []; // 원격에 만든 지시 파일 폴더(끝나면 통째로 지운다)
  let boxes = 0;
  const placed = new Set<string>();
  let base: string | null = null;
  let created = false;
  /** worktree 만들기가 장소 고장(시간 초과·연결 끊김)으로 끝났다 - 원격에서는 만들어졌을 수 있다(#60). */
  let unsure = false;
  let pin: Awaited<ReturnType<typeof prepareSshPin>> = null;

  const remote = (words: string[], o: { maxBytes?: number; input?: Buffer } = {}): Promise<ArgvResult> =>
    runArgv(exe, [...(pin?.args ?? []), ...sshBase(cfg), "--", ...remoteWords(words)], { cwd: tmpdir(), env, timeoutSec: SSH_LIMITS.stepTimeoutSec, maxBytes: o.maxBytes ?? 1024 * 1024, ...(o.input === undefined ? {} : { input: o.input }) });
  const infra = (r: ArgvResult): string | null =>
    !r.started ? diagnostic(r, "ssh 를 띄우지 못했어요 - ") : r.timedOut ? mask(`원격이 ${SSH_LIMITS.stepTimeoutSec}초 안에 답하지 않았어요. 실행 환경 고장이에요`) : r.exitCode === 255 ? diagnostic(r, "원격에 연결하지 못했어요. 실행 환경 고장이에요 - ") : null;
  const gitAt = (at: string, ...args: string[]): string[] => ["git", "-C", at, "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", ...args];
  const hold = (reason: string, temporary: boolean): { hold: string; temporary: boolean } => {
    report.reason = mask(reason);
    report.infraFailed = temporary;
    return { hold: report.reason, temporary };
  };
  const save = (): void => {
    if (names.has(key)) reports.set(key, report);
  };

  const start = async (): Promise<{ hold: string; temporary: boolean } | null> => {
    // 작업 폴더는 커밋 위·깨끗해야 한다 - 옮겨 올 변경이 다른 것과 섞이지 않게, 원격이 같은 base 에서 출발하게.
    // 이 PC 의 git 은 비동기로 - 상태 훑기·패치 옮기기 동안 데몬이 멈추지 않게(#55).
    const head = await tryGitAsync(cwd, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
    const h = head.stdout.trim();
    if (head.status !== 0 || !OID.test(h)) return hold("ssh 실행 환경은 커밋 위의 git 작업 폴더(위임 후보)에서만 모델을 돌려요 - 이 폴더는 git 작업 폴더가 아니에요", false);
    // 작업 폴더가 그 저장소의 맨 위여야 한다 - 하위 폴더면 바깥 저장소의 변경·경로가 섞인다(git apply 경로는 맨 위 기준).
    const top = await tryGitAsync(cwd, ["rev-parse", "--show-toplevel"]);
    if (top.status !== 0 || !sameDir(top.stdout.trim(), cwd)) return hold("ssh 실행 환경은 git 작업 폴더의 맨 위에서만 모델을 돌려요 - 이 폴더는 다른 저장소의 하위 폴더예요", false);
    const dirty = await tryGitAsync(cwd, ["status", "--porcelain", "--untracked-files=all"]);
    if (dirty.status !== 0 || dirty.stdout.trim() !== "") return hold("작업 폴더가 깨끗하지 않아요 - 원격으로 옮길 수 없는 변경이 섞여요", false);
    base = h;
    pin = await prepareSshPin(app, loc);
    // ① 원격 저장소에 base 가 있는가
    let r = await remote(gitAt(cfg.remoteRoot, "cat-file", "-t", h));
    const broke = infra(r);
    if (broke !== null) return hold(broke, true);
    if (r.exitCode !== 0 || r.stdout.trim() !== "commit") return hold("원격 저장소에 base 가 없어요 - 원격에 같은 커밋을 먼저 가져오세요(git fetch)", false);
    // ② run 전용 원격 worktree. 자리가 비어 있음을 먼저 확인한다 - 만들기가 장소 고장으로 끝났을 때 그 자리의 것이 이번 run 이 만든 것이라야
    // 지우러 갈 수 있다(우리가 만들지 않은 것은 쓰지도 지우지도 않는다, #60). 장소 고장으로 끝나도 원격 git 은 만들었을 수 있다(답만 못 받음).
    // 이 확인은 자리를 예약하지 않는다 - 그 사이 같은 이름을 만드는 쪽은 remoteRoot 에 쓸 수 있는(이미 그 저장소를 맘대로 하는) 쪽으로 본다.
    r = await remote(["test", "-e", dir]);
    if (infra(r) !== null) return hold(infra(r) as string, true);
    if (r.exitCode !== 1) return hold(`원격 worktree 자리가 이미 있거나 확인하지 못했어요. Orbit 이 만들지 않은 것은 쓰지도 지우지도 않아요: ${dir}`, false);
    r = await remote(gitAt(cfg.remoteRoot, "worktree", "add", "--detach", "--quiet", dir, h));
    const lost = infra(r);
    if (lost !== null) {
      unsure = true;
      return hold(lost, true);
    }
    if (r.exitCode !== 0) return hold(diagnostic(r, "원격 worktree 를 만들지 못했어요 - "), false);
    created = true;
    report.started = true;
    return null;
  };

  const stage = async (localFile: string): Promise<string> => {
    if (!created) throw new OrbitError("HOLD", "원격 작업공간을 준비하기 전에 지시 파일을 옮기려 했어요");
    const name = basename(localFile);
    if (!STAGE_NAME.test(name)) throw new OrbitError("HOLD", "지시 파일 이름이 안전하지 않아 원격으로 옮기지 않아요");
    const st = lstatSync(localFile);
    if (!st.isFile()) throw new OrbitError("HOLD", "지시 파일이 보통 파일이 아니에요");
    if (st.size > SSH_LIMITS.stageBytes) throw new OrbitError("HOLD", `지시 파일이 ${SSH_LIMITS.stageBytes}바이트를 넘어요`);
    // 지시(일감·기억 맥락)는 원격 umask 에 맡기지 않는다 - 이 run 만의 0700 폴더를 새로 만들고 그 안에 쓴다.
    // mkdir 은 -p 없이: 이미 있는 폴더·링크(다른 것이 심어 둔 자리)면 실패하고, 그 자리는 쓰지도 지우지도 않는다.
    const box = `${dir}.q${boxes++}`;
    const mk = await remote(["mkdir", "-m", "700", box]);
    const lost = infra(mk);
    if (lost !== null) {
      staged.push(box); // 만들어졌는지 모른다 - 지우러 간다
      report.infraFailed = true;
      throw new OrbitError("HOLD", lost);
    }
    if (mk.exitCode !== 0) throw new OrbitError("HOLD", diagnostic(mk, "원격에 지시 파일 폴더를 새로 만들지 못했어요. 이미 있는 폴더에는 쓰지 않아요 - "));
    staged.push(box); // 쓰다 실패해도 지우러 간다
    const there = `${box}/${name}`;
    const r = await remote(["dd", `of=${there}`], { input: readFileSync(localFile), maxBytes: 64 * 1024 });
    const broke = infra(r);
    if (broke !== null) {
      report.infraFailed = true;
      throw new OrbitError("HOLD", broke);
    }
    if (r.exitCode !== 0) throw new OrbitError("HOLD", diagnostic(r, "원격에 지시 파일을 쓰지 못했어요 - "));
    placed.add(there);
    return there;
  };

  const wrap = (c: Command): Command => {
    if (!created) throw new OrbitError("HOLD", "원격 작업공간을 준비하기 전에 모델을 띄우려 했어요");
    if (resolve(c.cwd) !== key) throw new OrbitError("HOLD", "준비한 작업공간이 아닌 폴더를 원격으로 넘기려 했어요");
    return { ...wrapCommand(loc, c, { remoteDir: dir, placed, ...(pin ? { sshPinArgs: pin.args } : {}) }), cli: exe };
  };

  /** ④ 원격 변경 → 패치(바이트 그대로) → 작업 폴더 index. 문제면 이유. */
  const collect = async (): Promise<string | null> => {
    const broken = (r: ArgvResult): string | null => {
      const why = infra(r);
      if (why !== null) report.infraFailed = true;
      return why;
    };
    let s = await remote(gitAt(dir, "add", "-A"));
    if (broken(s) !== null) return infra(s);
    if (s.exitCode !== 0) return diagnostic(s, "원격에서 변경을 모으지 못했어요 - ");
    s = await remote(gitAt(dir, "diff", "--cached", "--binary", "--full-index", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "--src-prefix=a/", "--dst-prefix=b/", base as string), { maxBytes: SSH_LIMITS.patchBytes });
    if (broken(s) !== null) return infra(s);
    if (s.exitCode !== 0) return diagnostic(s, "원격 변경을 읽지 못했어요 - ");
    if (s.truncated) return `원격 변경이 ${SSH_LIMITS.patchBytes}바이트를 넘어요 - 잘린 변경은 옮기지 않아요`;
    if (s.bytes.length === 0) {
      report.notes.push("변경 없음");
      return null;
    }
    // 작업 폴더에 index 까지 옮긴다 - git apply 는 작업공간 밖(..·절대 경로)·.git·링크 너머 경로를 거절한다.
    const tmp = await mkdtemp(join(tmpdir(), "orbit-ssh-patch-"));
    try {
      const file = join(tmp, "change.patch");
      await writeFile(file, s.bytes);
      const ap = tryGitSync(cwd, ["apply", "--index", "--binary", "--whitespace=nowarn", file]);
      const listed = cleanupWork(() => tryGitSync(cwd, ["diff", "--cached", "--name-only", "-z"]));
      if (listed.status === 0) report.files = listed.stdout.split("\0").filter((x) => x !== "");
      if (ap.status !== 0) return maskedShort(`변경을 작업 폴더로 옮기지 못했어요 - ${ap.stderr}`, mask, 300);
      if (listed.status !== 0) return maskedShort(`적용한 파일 목록을 확인하지 못했어요 - ${listed.stderr}`, mask, 300);
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
    return null;
  };

  const finish = async (outcome: BrainOutcome): Promise<{ stopped: boolean; problem: string | null; note: string | null }> => {
    let problem: string | null = null;
    const issues: string[] = [];
    const errorText = (e: unknown): string => maskedShort(e, mask, 300);
    try {
      if (created && outcome === "completed") {
        problem = await collect();
        if (problem !== null) report.reason = problem;
      }
    } finally {
      // ⑤ 원격 정리(실패해도) - 지시 파일 폴더, worktree.
      const left: string[] = [];
      for (const f of staged) {
        try {
          const rm = await remote(["rm", "-rf", f]);
          if (!(rm.started && rm.exitCode === 0)) left.push(f);
        } catch (e) { left.push(`${f} - ${errorText(e)}`); }
      }
      if (created) {
        try {
          const rm = await remote(gitAt(cfg.remoteRoot, "worktree", "remove", "--force", dir));
          if (!(rm.started && rm.exitCode === 0)) left.push(`${dir} - ${outputMask(rm, values)(rm.stderr)}`);
        } catch (e) { left.push(`${dir} - ${errorText(e)}`); }
      }
      if (left.length > 0) issues.push(maskedShort(`원격에서 지우지 못했어요: ${left.join(", ")}`, mask, 1000));
      if (!created && unsure) {
        // 만들다 끊긴 worktree - 자리는 만들기 전에 비어 있었으니 거기 생긴 것은 이번 run 의 것이다 → 지우러 간다(git 은 만드는 동안
        // initializing 으로 잠가 두므로 --force 두 번). 그래도 깨끗하다고 하지 않는다: 원격 git 이 아직 돌아 늦게 만들 수 있고(ssh 를 끊어도
        // 원격 명령은 계속 돌 수 있다), 작업 폴더 없이 잠긴 관리 항목(.git/worktrees/…)은 목록에도 안 보여 여기서 확인할 수 없다(#60).
        let removed = false;
        try {
          const rm = await remote(gitAt(cfg.remoteRoot, "worktree", "remove", "--force", "--force", dir));
          removed = rm.started && rm.exitCode === 0;
        } catch (e) { issues.push(`원격 정리 중 오류: ${errorText(e)}`); }
        issues.push(`원격 worktree 만들기가 끊겨서 원격에 남았는지 알 수 없어요${removed ? ". 있던 것은 지웠어요" : ""}. 원격 git 이 늦게 만들거나 잠긴 관리 항목이 남을 수 있어요. 원격에서 git worktree list 와 .git/worktrees 를 확인해 주세요: ${dir}`);
      }
      if (pin) try { await pin.close(); } catch { issues.push("이 PC 에 만든 서버 확인 파일을 지우지 못했어요"); }
      report.cleaned = issues.length === 0;
      report.notes.push(...issues.map(mask));
      save();
    }
    // 이 PC 의 ssh 를 끊어 끝냈으면 원격 명령이 멈췄는지 알 수 없다.
    return { stopped: !CUT.has(outcome), problem: problem === null ? null : mask(problem), note: issues.length === 0 ? null : mask(issues.join(" · ")) };
  };

  return {
    dir,
    start: () => runForApp(app, start),
    stage: (file) => runForApp(app, () => stage(file)),
    wrap: (command) => runForApp(app, () => wrap(command)),
    finish: (outcome) => cleanupForApp(app, () => finish(outcome)),
  };
}

// ── runOnSsh - 위임 밖에서(시험·도구) 후보 폴더 하나를 원격 두뇌로 고치는 한 번. runBrain 과 같은 세션을 쓴다. ──

export type SshRunInput = {
  /** 실행 장소 이름(또는 id) - ssh 여야 한다. */
  location: string;
  /** 원격 worktree 이름(<remoteRoot>/.orbit-wt/<runId>). */
  runId: string;
  /** 두뇌가 출발할 커밋(40·64자 OID). */
  base: string;
  /** 이 PC 의 후보 폴더 - base 에 있고 깨끗한 git 작업 폴더. 원격의 변경이 여기에 index 까지 옮겨진다. */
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

export async function runOnSsh(app: App, input: SshRunInput): Promise<SshRunResult> {
  return runForApp(app, () => runOnSshWork(app, input));
}

async function runOnSshWork(app: App, input: SshRunInput): Promise<SshRunResult> {
  const notes: string[] = [];
  const values = secretValues(app.env);
  const mask = outputMasker(values);
  const hold = (reason: string, extra: Partial<SshRunResult> = {}): SshRunResult => ({ outcome: "hold", reason: maskedShort(reason, mask, 1000), infraFailed: false, brain: null, files: [], cleaned: true, notes, ...extra });
  const loc: ExecLocation | null = findLocation(app, input.location);
  if (loc === null || loc.kind !== "ssh") return hold(`ssh 실행 환경이 아니에요: ${input.location}`);
  if (!OID.test(input.base)) return hold("base 는 커밋 OID 여야 해요");
  try {
    remoteWorktree(loc.config, input.runId);
  } catch (e) {
    return hold((e as Error).message);
  }
  const head = await tryGitAsync(input.candidateDir, ["rev-parse", "HEAD"]);
  if (head.status !== 0 || head.stdout.trim() !== input.base) return hold("후보 폴더가 base 커밋에 있지 않아요");
  const key = resolve(input.candidateDir);
  names.set(key, input.runId);
  reports.delete(key);
  let brain: BrainRun;
  try {
    brain = await runBrain(app, { ...input.profile, location: loc.name }, { ...input.task, cwd: input.candidateDir });
  } finally {
    names.delete(key);
  }
  const rep = reports.get(key);
  reports.delete(key);
  if (rep === undefined || !rep.started) return hold(rep?.reason ?? brain.error ?? "원격 작업공간을 준비하지 못했어요", { infraFailed: rep?.infraFailed ?? false, cleaned: rep?.cleaned ?? true, notes: [...notes, ...(rep?.notes ?? [])] });
  const extra = { brain, cleaned: rep.cleaned, notes: [...notes, ...rep.notes], infraFailed: rep.infraFailed };
  if (rep.reason !== null) return hold(rep.reason, extra);
  if (mustHold(brain)) return hold(`모델이 끝내지 못했어요(${brain.outcome}) - ${brain.error ?? ""}`, extra);
  return { outcome: "applied", reason: null, ...extra, files: rep.files };
}
