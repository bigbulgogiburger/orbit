// 실행 장소 감싸기 — 띄울 명령({cli, args, cwd})을 그 장소에서 도는 명령으로 바꾼다. 결과 인자도 두뇌 칸의 안전 문자 규칙(SAFE_ARG)을 그대로 통과해야 한다.
//  · local  — 그대로.
//  · docker — `docker run --rm -i --name <이름> --network none -v <cwd>:/w -v <cwd>/.git:/w/.git:ro -w /w <image> <cli> <args…>` (두뇌·검사 둘 다 컨테이너 안).
//    .git 은 읽기 전용으로 다시 붙인다 — 이 PC 의 git 이 믿는 자리를 컨테이너가 못 바꾸게(대소문자 우회 등은 seal.ts 가 끝난 뒤 다시 본다).
//  · ssh    — `ssh -o BatchMode=yes -T [-p port] <user@host> -- env -C <원격 작업공간> <cli> <args…>` (두뇌만 원격).
//    `cd <dir> && …` 대신 `env -C <dir>` 를 쓴다: `&&` 는 셸 메타문자라 안전 문자 규칙을 못 넘고, Windows 에서는 이 PC 의 cmd.exe 가 먼저 읽어
//    명령을 이 PC 에서 돌려 버릴 수 있다(격리 거짓말). 원격 셸이 해석할 글자가 없으니 원격 인용도 필요 없다 — 원격 말은 remoteWords 한 곳에서만 검사한다.
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { SAFE_ARG, assertSafeArgs } from "../brains/stream.ts";
import { OrbitError } from "../core/errors.ts";
import type { CheckWrap } from "../core/hooks.ts";
import { type GitSeal, containerName, removeContainer, sealBroken, sealGit } from "./seal.ts";
import type { DockerConfig, ExecLocation, SshConfig } from "./store.ts";

export type Command = { cli: string; args: string[]; cwd: string };

/** 원격 셸에 그대로 가도 되는 말 — 공백·역슬래시·따옴표·`$`·`&`·`;`·`|`·`*`·`~` 같은 해석될 글자가 없다. */
const REMOTE_WORD = /^[A-Za-z0-9_@+=:,./-]{1,300}$/;
const REMOTE_CLI = /^(?:[A-Za-z0-9][A-Za-z0-9._-]{0,63}|\/[A-Za-z0-9_./-]{1,250})$/;

/**
 * 원격 명령 말 목록 — 원격 셸이 해석할 글자가 하나라도 있으면 통째로 거절한다(따옴표로 감싸 넘기지 않는다).
 * 원격 셸 인용은 이 함수 한 곳에서만 한다: 인용이 필요한 말을 아예 받지 않는다.
 */
export function remoteWords(words: readonly string[]): string[] {
  if (words.length === 0) throw new OrbitError("BAD_INPUT", "원격 명령이 비었다");
  for (const w of words) if (!REMOTE_WORD.test(w)) throw new OrbitError("BAD_INPUT", `원격에 넘길 수 없는 글자가 든 인자: ${w.slice(0, 40)}`);
  if (!REMOTE_CLI.test(words[0] as string)) throw new OrbitError("BAD_INPUT", `원격 실행 파일은 이름 또는 / 로 시작하는 경로만: ${(words[0] as string).slice(0, 40)}`);
  return [...words];
}

/** ssh 앞머리 — BatchMode 는 늘 켠다(암호·호스트 키 질문으로 멈추지 않고 실패한다). 설정에 옵션 칸이 없어 끌 수 없다. */
export function sshBase(c: SshConfig): string[] {
  return ["-o", "BatchMode=yes", "-T", ...(c.port === null ? [] : ["-p", String(c.port)]), c.user === null ? c.host : `${c.user}@${c.host}`];
}

/** 위임 run 의 원격 작업공간 — `<remoteRoot>/.orbit-wt/<id>`. */
export function remoteWorktree(c: SshConfig, id: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(id)) throw new OrbitError("BAD_INPUT", `원격 작업공간 이름이 안전하지 않다: ${id.slice(0, 40)}`);
  return `${c.remoteRoot}/.orbit-wt/${id}`;
}

function dockerArgs(c: DockerConfig, cwd: string, inner: string[], name: string): string[] {
  if (!SAFE_ARG.test(cwd) || cwd.endsWith("\\")) throw new OrbitError("HOLD", "작업 폴더 경로에 안전하지 않은 글자가 있어 컨테이너에 넘길 수 없다");
  return ["run", "--rm", "-i", "--name", name, "--network", c.network, "-v", `${cwd}:/w`, "-v", `${join(cwd, ".git")}:/w/.git:ro`, "-w", "/w", c.image, ...inner];
}

/**
 * 컨테이너·원격으로 넘길 인자의 이 PC 경로를 고친다 — 작업 폴더와 그 안의 경로는 그쪽 작업 폴더(there) 기준으로 바꾸고,
 * 그 밖에 이 PC 에 있는 경로는 그쪽에 없으므로 HOLD(돌려도 지시·파일을 못 읽는다 — 예: hermes 의 작업공간 밖 지시 파일). 4단 리뷰 r1.
 */
export function placeArgs(args: readonly string[], cwd: string, there: string, where: string): string[] {
  const root = resolve(cwd);
  return args.map((a) => {
    if (!isAbsolute(a)) return a;
    const abs = resolve(a);
    const rel = relative(root, abs);
    if (rel === "") return there;
    if (!rel.startsWith("..") && !isAbsolute(rel)) return `${there}/${rel.split(sep).join("/")}`;
    if (existsSync(abs)) throw new OrbitError("HOLD", `${where} 에 없는 이 PC 경로를 두뇌 인자로 넘길 수 없다(${basename(abs)}) — 이 두뇌는 이 실행 장소에서 돌 수 없다`);
    return a;
  });
}

/**
 * 두뇌가 띄우는 명령을 실행 장소용으로 바꾼다. 들어온 명령·나가는 명령 모두 안전 문자 검사를 거친다(실패하면 던진다 → 두뇌 HOLD).
 * ssh 는 o.remoteDir(위임 경로가 준비한 원격 작업공간)이 없으면 `<remoteRoot>/.orbit-wt/<작업 폴더 이름>` 을 쓴다.
 * 바뀐 명령의 cwd 는 이 PC 의 임시 폴더다 — docker·ssh 는 작업 폴더를 인자로 받으므로, 작업 폴더(저장소)에서 실행 파일을 찾지 않게.
 */
export function wrapCommand(loc: ExecLocation, c: Command, o: { remoteDir?: string; name?: string } = {}): Command {
  assertSafeArgs(c.cli, c.args);
  if (loc.kind === "local") return { cli: c.cli, args: [...c.args], cwd: c.cwd };
  let out: Command;
  if (loc.kind === "docker") out = { cli: "docker", args: dockerArgs(loc.config, c.cwd, [c.cli, ...placeArgs(c.args, c.cwd, "/w", "컨테이너")], o.name ?? containerName()), cwd: tmpdir() };
  else {
    const dir = o.remoteDir ?? remoteWorktree(loc.config, basename(c.cwd));
    out = { cli: "ssh", args: [...sshBase(loc.config), "--", ...remoteWords(["env", "-C", dir, c.cli, ...placeArgs(c.args, c.cwd, dir, "원격")])], cwd: tmpdir() };
  }
  assertSafeArgs(out.cli, out.args);
  return out;
}

/**
 * docker 장소의 검사 감싸개 — 정책 명령을 이 PC 셸 없이 `docker run … <image> sh -c <명령>` 의 한 인자로 넘긴다(컨테이너 안 셸만 해석한다).
 * 명령 말고 나머지 인자(이미지·임시 책상 경로)는 안전 문자 규칙을 통과해야 한다.
 * 처음 부를 때(아직 컨테이너가 돌기 전) 책상의 .git 을 확인·기억하고(seal.ts), 명령마다 끝나면(after) 그 컨테이너를 지운 뒤 .git 이 그대로인지 본다 —
 * 문제가 있으면 이유를 돌려주고, 검사 러너는 그 책상을 이 PC 의 git 으로 읽지 않는다.
 */
export function dockerCheckWrap(loc: Extract<ExecLocation, { kind: "docker" }>, env: Record<string, string>, cli = "docker"): CheckWrap {
  const seals = new Map<string, GitSeal>();
  return ({ run, cwd }) => {
    if (run.includes("\0")) throw new OrbitError("HOLD", "정책 명령에 NUL 글자가 있다");
    let seal = seals.get(cwd);
    if (seal === undefined) {
      seal = sealGit(cwd);
      seals.set(cwd, seal);
    }
    const name = containerName();
    const args = dockerArgs(loc.config, cwd, ["sh", "-c", run], name);
    assertSafeArgs(cli, args.slice(0, -1));
    const s = seal;
    const after = async (): Promise<string | null> => {
      if (!(await removeContainer(cli, name, env))) return "컨테이너를 지웠는지 확인하지 못했다(끝난 뒤에도 돌며 책상에 쓸 수 있다)";
      return sealBroken(s);
    };
    return { cli, args, after };
  };
}
