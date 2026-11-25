// 컨테이너(docker) 실행의 울타리 - 작업 폴더는 컨테이너와 이 PC 가 같이 쓴다. 이 PC 의 git 이 믿는 자리(.git)를 컨테이너가 바꾸면,
// 검사·위임이 끝난 뒤 이 PC 의 git 이 그 폴더를 읽을 때 컨테이너가 심은 설정(filter·textconv 등)을 이 PC 에서 실행한다 = 컨테이너 탈출(격리 거짓말).
//  · 넘기기 전: 작업 폴더 맨 위 .git 은 "gitdir: <작업 폴더 밖>" 한 줄짜리 파일이어야 한다(Orbit 이 만든 임시 책상·후보 worktree).
//    .git 폴더(본 저장소)나 폴더 안을 가리키는 .git 은 거절한다 - 대소문자를 가리지 않는 파일 시스템(Windows·macOS)에서는 /w/.GIT 처럼
//    다른 이름으로 같은 자리에 쓸 수 있어, 읽기 전용으로 붙이는 것(wrap.ts)만으로는 못 막는다.
//  · 끝난 뒤(컨테이너를 지운 뒤): .git 이 그대로인지, 서브모듈 자리(gitlink)에 .git 이 새로 생기지 않았는지 본다
//    (git status 는 채워진 서브모듈 안으로 들어가 그 .git 의 설정으로 git 을 또 띄운다). 바뀌었으면 그 폴더를 이 PC 의 git 으로 읽지 않는다.
//  · 컨테이너에는 이름을 붙이고 끝나면 지운다(docker rm -f) - 시간 초과로 docker 명령만 끊으면 컨테이너는 계속 돌며 폴더에 쓴다.
//  · .git 이 아예 없는 작업공간(리뷰·스킬 요약의 빈 임시 폴더, #41)은 두뇌에게만 넘길 수 있다(allowNoGit) - 봉인할 것이 없으니 작업공간만 붙이고,
//    끝난 뒤 맨 위에 .git 이 새로 생겼으면(대소문자 다른 이름 포함) 결과를 믿지 않는다. 검사 책상은 늘 worktree 라 .git 이 없으면 여전히 HOLD.
import { randomBytes } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { OrbitError } from "../core/errors.ts";
import { tryGitAsync } from "../runner/git.ts";
import { runArgv } from "../runner/proc.ts";

/** gitfile 이 null 이면 넘길 때 .git 이 아예 없던 작업공간이다(끝난 뒤에도 없어야 한다). */
export type GitSeal = { cwd: string; gitfile: string | null; gitlinks: string[] };

const hold = (why: string): OrbitError => new OrbitError("HOLD", why);

/**
 * 컨테이너에 넘기기 전에 작업 폴더의 .git 을 확인하고 기억한다. 넘기면 안 되는 폴더면 HOLD 를 던진다.
 * allowNoGit 이면 .git 이 아예 없는(ENOENT) 폴더도 받는다 - 봉인할 것이 없다. 있는데 읽을 수 없거나 모양이 이상하면 그래도 HOLD.
 */
export async function sealGit(cwd: string, o: { allowNoGit?: boolean } = {}): Promise<GitSeal> {
  const dot = join(cwd, ".git");
  let st;
  try {
    st = lstatSync(dot);
  } catch (e) {
    // .git 이 없어도 작업 폴더 자체는 이 PC 에 있는 진짜 폴더여야 한다 - 없는 경로를 -v 로 붙이면 docker 가 이 PC 에 폴더를 만든다(링크 너머도 받지 않는다).
    if (o.allowNoGit === true && (e as NodeJS.ErrnoException).code === "ENOENT") {
      if (!isRealDir(cwd)) throw hold("작업 폴더가 이 PC 에 있는 폴더가 아니라 컨테이너에 넘기지 않아요");
      return { cwd, gitfile: null, gitlinks: [] };
    }
    throw hold("작업 폴더 맨 위에 .git 이 없어 컨테이너에 넘기지 않아요. 넘기면 컨테이너가 만든 .git 을 이 PC 의 git 이 믿게 돼요");
  }
  if (!st.isFile()) throw hold("작업 폴더의 .git 이 파일(worktree)이 아니라 컨테이너에 넘기지 않아요 - 저장소 설정을 컨테이너가 바꿀 수 있어요");
  const gitfile = readFileSync(dot, "utf8");
  const m = /^gitdir: ([^\r\n]+)\r?\n?$/.exec(gitfile);
  if (m === null) throw hold("작업 폴더의 .git 을 읽지 못했어요(gitdir 한 줄이 아니에요)");
  const rel = relative(resolve(cwd), resolve(cwd, m[1] as string));
  const outside = rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel);
  if (!outside) throw hold("작업 폴더의 .git 이 폴더 안을 가리켜요 - 컨테이너가 저장소 설정을 바꿀 수 있어요");
  // 저장소 전체 목록이라 비동기로 - 데몬이 멈추지 않게(#55).
  const ls = await tryGitAsync(cwd, ["ls-files", "-s", "-z"]);
  if (ls.status !== 0) throw hold("작업 폴더의 git 목록을 읽지 못했어요");
  const gitlinks = ls.stdout
    .split("\0")
    .filter((e) => e.startsWith("160000 "))
    .map((e) => e.slice(e.indexOf("\t") + 1));
  return { cwd, gitfile, gitlinks };
}

/** 링크가 아닌 진짜 폴더인가(못 읽으면 아니다). */
function isRealDir(p: string): boolean {
  try {
    return lstatSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** 있으면 true. 없음(ENOENT)·폴더가 파일로 바뀜(ENOTDIR)만 없음이고, 그 밖의 오류는 있다고 본다(모르면 믿지 않는다). */
function present(p: string): boolean {
  try {
    lstatSync(p);
    return true;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return code !== "ENOENT" && code !== "ENOTDIR";
  }
}

/** 컨테이너가 끝난 뒤 - .git 이 그대로이고 서브모듈 자리에 .git 이 없으면 null, 아니면 이유. */
export function sealBroken(s: GitSeal): string | null {
  const dot = join(s.cwd, ".git");
  // 넘길 때 .git 이 없던 폴더 - 끝난 뒤에도 없어야 한다(컨테이너가 심은 .git 을 이 PC 의 git 이 믿지 않게).
  if (s.gitfile === null) return present(dot) ? "작업 폴더에 .git 이 새로 생겼어요. 컨테이너가 만들었어요" : null;
  try {
    if (!lstatSync(dot).isFile() || readFileSync(dot, "utf8") !== s.gitfile) return "작업 폴더의 .git 이 바뀌었어요";
  } catch {
    return "작업 폴더의 .git 이 사라졌어요";
  }
  for (const g of s.gitlinks) if (present(join(s.cwd, g, ".git"))) return `서브모듈 자리에 .git 이 생겼어요: ${g.slice(0, 80)}`;
  return null;
}

/** 컨테이너 이름(지울 때 부른다). */
export const containerName = (): string => `orbit-${randomBytes(8).toString("hex")}`;

/** 그 이름의 컨테이너를 지운다(돌고 있으면 멈추고). 지웠거나 이미 없으면 true, 확인하지 못하면 false. head 는 띄운 것과 같은 엔진 앞머리(--context …). */
export async function removeContainer(cli: string, name: string, env: Record<string, string>, head: readonly string[] = []): Promise<boolean> {
  const r = await runArgv(cli, [...head, "rm", "-f", name], { cwd: tmpdir(), env, timeoutSec: 30, maxBytes: 64 * 1024 });
  return r.started && !r.timedOut && (r.exitCode === 0 || /no such container/i.test(r.stderr));
}
