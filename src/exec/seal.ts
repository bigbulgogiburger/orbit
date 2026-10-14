// 컨테이너(docker) 실행의 울타리 — 작업 폴더는 컨테이너와 이 PC 가 같이 쓴다. 이 PC 의 git 이 믿는 자리(.git)를 컨테이너가 바꾸면,
// 검사·위임이 끝난 뒤 이 PC 의 git 이 그 폴더를 읽을 때 컨테이너가 심은 설정(filter·textconv 등)을 이 PC 에서 실행한다 = 컨테이너 탈출(격리 거짓말).
//  · 넘기기 전: 작업 폴더 맨 위 .git 은 "gitdir: <작업 폴더 밖>" 한 줄짜리 파일이어야 한다(Orbit 이 만든 임시 책상·후보 worktree).
//    .git 폴더(본 저장소)나 폴더 안을 가리키는 .git 은 거절한다 — 대소문자를 가리지 않는 파일 시스템(Windows·macOS)에서는 /w/.GIT 처럼
//    다른 이름으로 같은 자리에 쓸 수 있어, 읽기 전용으로 붙이는 것(wrap.ts)만으로는 못 막는다.
//  · 끝난 뒤(컨테이너를 지운 뒤): .git 이 그대로인지, 서브모듈 자리(gitlink)에 .git 이 새로 생기지 않았는지 본다
//    (git status 는 채워진 서브모듈 안으로 들어가 그 .git 의 설정으로 git 을 또 띄운다). 바뀌었으면 그 폴더를 이 PC 의 git 으로 읽지 않는다.
//  · 컨테이너에는 이름을 붙이고 끝나면 지운다(docker rm -f) — 시간 초과로 docker 명령만 끊으면 컨테이너는 계속 돌며 폴더에 쓴다.
import { randomBytes } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { OrbitError } from "../core/errors.ts";
import { tryGit } from "../runner/git.ts";
import { runArgv } from "../runner/proc.ts";

export type GitSeal = { cwd: string; gitfile: string; gitlinks: string[] };

const hold = (why: string): OrbitError => new OrbitError("HOLD", why);

/** 컨테이너에 넘기기 전에 작업 폴더의 .git 을 확인하고 기억한다. 넘기면 안 되는 폴더면 HOLD 를 던진다. */
export function sealGit(cwd: string): GitSeal {
  const dot = join(cwd, ".git");
  let st;
  try {
    st = lstatSync(dot);
  } catch {
    throw hold("작업 폴더 맨 위에 .git 이 없어 컨테이너에 넘기지 않는다(컨테이너가 만든 .git 을 이 PC 의 git 이 믿게 된다)");
  }
  if (!st.isFile()) throw hold("작업 폴더의 .git 이 파일(worktree)이 아니라 컨테이너에 넘기지 않는다 — 저장소 설정을 컨테이너가 바꿀 수 있다");
  const gitfile = readFileSync(dot, "utf8");
  const m = /^gitdir: ([^\r\n]+)\r?\n?$/.exec(gitfile);
  if (m === null) throw hold("작업 폴더의 .git 을 읽지 못했다(gitdir 한 줄이 아니다)");
  const rel = relative(resolve(cwd), resolve(cwd, m[1] as string));
  const outside = rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel);
  if (!outside) throw hold("작업 폴더의 .git 이 폴더 안을 가리킨다 — 컨테이너가 저장소 설정을 바꿀 수 있다");
  const ls = tryGit(cwd, ["ls-files", "-s", "-z"]);
  if (ls.status !== 0) throw hold("작업 폴더의 git 목록을 읽지 못했다");
  const gitlinks = ls.stdout
    .split("\0")
    .filter((e) => e.startsWith("160000 "))
    .map((e) => e.slice(e.indexOf("\t") + 1));
  return { cwd, gitfile, gitlinks };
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

/** 컨테이너가 끝난 뒤 — .git 이 그대로이고 서브모듈 자리에 .git 이 없으면 null, 아니면 이유. */
export function sealBroken(s: GitSeal): string | null {
  const dot = join(s.cwd, ".git");
  try {
    if (!lstatSync(dot).isFile() || readFileSync(dot, "utf8") !== s.gitfile) return "작업 폴더의 .git 이 바뀌었다";
  } catch {
    return "작업 폴더의 .git 이 사라졌다";
  }
  for (const g of s.gitlinks) if (present(join(s.cwd, g, ".git"))) return `서브모듈 자리에 .git 이 생겼다: ${g.slice(0, 80)}`;
  return null;
}

/** 컨테이너 이름(지울 때 부른다). */
export const containerName = (): string => `orbit-${randomBytes(8).toString("hex")}`;

/** 그 이름의 컨테이너를 지운다(돌고 있으면 멈추고). 지웠거나 이미 없으면 true, 확인하지 못하면 false. */
export async function removeContainer(cli: string, name: string, env: Record<string, string>): Promise<boolean> {
  const r = await runArgv(cli, ["rm", "-f", name], { cwd: tmpdir(), env, timeoutSec: 30, maxBytes: 64 * 1024 });
  return r.started && !r.timedOut && (r.exitCode === 0 || /no such container/i.test(r.stderr));
}
