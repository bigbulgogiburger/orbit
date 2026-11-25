// 실행 장소 감싸기 - 띄울 명령({cli, args, cwd})을 그 장소에서 도는 명령으로 바꾼다. 결과 인자도 두뇌 칸의 안전 문자 규칙(SAFE_ARG)을 그대로 통과해야 한다.
//  · local  - 그대로.
//  · docker - `docker --context <c> run --rm -i --name <이름> --network <n> -v <cwd>:/w [-v <cwd>/.git:/w/.git:ro] [-v <지시 폴더>:/orbit-q:ro] [-e <모델 키 이름>…] -w /w <image> <cli> <args…>`.
//    엔진은 늘 `--context` 로 못 박는다(없으면 default = 이 PC 의 기본 엔진) - 사용자가 `docker context use` 로 원격 엔진을 골라 두어도 그쪽으로 새지 않게(#41).
//    검사는 늘 --network none. 두뇌는 설정의 brainNetwork(기본 none, bridge 면 두뇌에게 허락한 모델 키 이름만 -e 로 - 값은 docker CLI 자신의 환경에서).
//    .git 은 읽기 전용으로 다시 붙인다 - 이 PC 의 git 이 믿는 자리를 컨테이너가 못 바꾸게(대소문자 우회 등은 seal.ts 가 끝난 뒤 다시 본다).
//    .git 이 아예 없는 작업공간(두뇌만, #41)은 그 줄 없이 붙인다 - 없는 경로를 -v 로 붙이면 docker 가 이 PC 에 폴더를 만들어 버린다.
//  · ssh    - `ssh -o BatchMode=yes -T -o ForwardAgent=no -o ForwardX11=no -o ClearAllForwardings=yes [-p port] <user@host> -- env -C <원격 작업공간> <cli> <args…>` (두뇌만 원격).
//    `cd <dir> && …` 대신 `env -C <dir>` 를 쓴다: `&&` 는 셸 메타문자라 안전 문자 규칙을 못 넘고, Windows 에서는 이 PC 의 cmd.exe 가 먼저 읽어
//    명령을 이 PC 에서 돌려 버릴 수 있다(격리 거짓말). 원격 셸이 해석할 글자가 없으니 원격 인용도 필요 없다 - 원격 말은 remoteWords 한 곳에서만 검사한다.
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { SAFE_ARG, assertSafeArgs } from "../brains/stream.ts";
import { OrbitError } from "../core/errors.ts";
import type { CheckWrap } from "../core/hooks.ts";
import { MODEL_KEY_NAMES } from "../runner/secrets.ts";
import { type GitSeal, containerName, removeContainer, sealBroken, sealGit } from "./seal.ts";
import type { DockerConfig, ExecLocation, SshConfig } from "./store.ts";

export type Command = { cli: string; args: string[]; cwd: string };

/** 원격 셸에 그대로 가도 되는 말 - 공백·역슬래시·따옴표·`$`·`&`·`;`·`|`·`*`·`~` 같은 해석될 글자가 없다. */
const REMOTE_WORD = /^[A-Za-z0-9_@+=:,./-]{1,300}$/;
const REMOTE_CLI = /^(?:[A-Za-z0-9][A-Za-z0-9._-]{0,63}|\/[A-Za-z0-9_./-]{1,250})$/;
/** 컨테이너 안 지시 파일 폴더(읽기 전용). */
export const QUERY_MOUNT = "/orbit-q";

/**
 * 원격 명령 말 목록 - 원격 셸이 해석할 글자가 하나라도 있으면 통째로 거절한다(따옴표로 감싸 넘기지 않는다).
 * 원격 셸 인용은 이 함수 한 곳에서만 한다: 인용이 필요한 말을 아예 받지 않는다.
 */
export function remoteWords(words: readonly string[]): string[] {
  if (words.length === 0) throw new OrbitError("BAD_INPUT", "원격 명령이 비었어요");
  for (const w of words) if (!REMOTE_WORD.test(w)) throw new OrbitError("BAD_INPUT", `원격에 넘길 수 없는 글자가 든 인자: ${w.slice(0, 40)}`);
  if (!REMOTE_CLI.test(words[0] as string)) throw new OrbitError("BAD_INPUT", `원격 실행 파일은 이름 또는 / 로 시작하는 경로만: ${(words[0] as string).slice(0, 40)}`);
  return [...words];
}

/**
 * ssh 앞머리 - BatchMode 는 늘 켠다(암호·호스트 키 질문으로 멈추지 않고 실패한다). 설정에 옵션 칸이 없어 끌 수 없다.
 * 원격 두뇌가 이 PC 쪽으로 거꾸로 닿는 길도 늘 끈다(#41): 사용자의 ~/.ssh/config 에 ForwardAgent·X11·RemoteForward 가 있어도
 * 명령줄 -o 가 먼저 이긴다 - 그렇지 않으면 원격 두뇌가 이 PC 의 ssh-agent(Windows 는 SSH_AUTH_SOCK 없이도 기본 파이프)로
 * 사용자 열쇠를 써서 다른 서버에 들어가거나, 되돌린 포트로 이 PC 의 127.0.0.1 서비스(Orbit 웹 등)에 닿는다.
 */
export function sshBase(c: SshConfig): string[] {
  return [
    "-o", "BatchMode=yes", "-T",
    "-o", "ForwardAgent=no", "-o", "ForwardX11=no", "-o", "ClearAllForwardings=yes",
    ...(c.port === null ? [] : ["-p", String(c.port)]),
    c.user === null ? c.host : `${c.user}@${c.host}`,
  ];
}

/** 위임 run 의 원격 작업공간 - `<remoteRoot>/.orbit-wt/<id>`. */
export function remoteWorktree(c: SshConfig, id: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(id)) throw new OrbitError("BAD_INPUT", `원격 작업공간 이름이 안전하지 않아요: ${id.slice(0, 40)}`);
  return `${c.remoteRoot}/.orbit-wt/${id}`;
}

/** docker 엔진 앞머리 - 늘 context 를 못 박는다(설정이 없으면 default = 이 PC 의 기본 엔진. DOCKER_HOST 는 자식에게 넘기지 않으므로 default 는 이 PC 다). */
export const dockerHead = (c: Pick<DockerConfig, "context">): string[] => ["--context", c.context ?? "default"];

/** bridge 두뇌 컨테이너로 넘길 환경 이름 - 모델 제공자 키 목록뿐. 값은 docker CLI 의 환경(= 두뇌 환경, 그 두뇌의 envAllow 로 허락한 것만)에서 docker 가 읽는다. */
const BRIDGE_ENV: readonly string[] = [...MODEL_KEY_NAMES].sort();

export type DockerRunOptions = {
  name: string;
  network: "none" | "bridge";
  /** 작업공간 맨 위 .git 을 읽기 전용으로 다시 붙이는가(.git 이 없는 작업공간이면 false). */
  gitMount: boolean;
  /** 지시 파일만 든 이 PC 폴더 - 있으면 /orbit-q 로 읽기 전용. */
  queryDir?: string | null;
  envNames?: readonly string[];
};

function dockerArgs(c: DockerConfig, cwd: string, inner: string[], o: DockerRunOptions): string[] {
  if (!SAFE_ARG.test(cwd) || cwd.endsWith("\\")) throw new OrbitError("HOLD", "작업 폴더 경로에 안전하지 않은 글자가 있어 컨테이너에 넘길 수 없어요");
  const q = o.queryDir ?? null;
  if (q !== null && (!SAFE_ARG.test(q) || q.endsWith("\\"))) throw new OrbitError("HOLD", "지시 파일 폴더 경로에 안전하지 않은 글자가 있어 컨테이너에 넘길 수 없어요");
  return [
    ...dockerHead(c),
    "run", "--rm", "-i", "--name", o.name, "--network", o.network,
    "-v", `${cwd}:/w`,
    ...(o.gitMount ? ["-v", `${join(cwd, ".git")}:/w/.git:ro`] : []),
    ...(q === null ? [] : ["-v", `${q}:${QUERY_MOUNT}:ro`]),
    ...(o.envNames ?? []).flatMap((n) => ["-e", n]),
    "-w", "/w", c.image, ...inner,
  ];
}

/**
 * 컨테이너·원격으로 넘길 인자의 이 PC 경로를 고친다 - 작업 폴더와 그 안의 경로는 그쪽 작업 폴더(there) 기준으로 바꾸고,
 * 이미 그쪽으로 옮긴 경로(placed - 지시 파일, #41)는 그대로 둔다. 그 밖에 이 PC 에 있는 경로는 그쪽에 없으므로 HOLD
 * (돌려도 지시·파일을 못 읽는다 - 옮기는 길은 stageForLocation). 4단 리뷰 r1.
 */
export function placeArgs(args: readonly string[], cwd: string, there: string, where: string, placed: ReadonlySet<string> = new Set()): string[] {
  const root = resolve(cwd);
  return args.map((a) => {
    if (placed.has(a) || !isAbsolute(a)) return a;
    const abs = resolve(a);
    const rel = relative(root, abs);
    if (rel === "") return there;
    if (!rel.startsWith("..") && !isAbsolute(rel)) return `${there}/${rel.split(sep).join("/")}`;
    if (existsSync(abs)) throw new OrbitError("HOLD", `${where} 에 없는 이 PC 경로를 모델 인자로 넘길 수 없어요(${basename(abs)}) - 이 모델은 이 실행 환경에서 돌 수 없어요`);
    return a;
  });
}

export type WrapOptions = {
  /** ssh: 원격 작업공간(없으면 `<remoteRoot>/.orbit-wt/<작업 폴더 이름>`). */
  remoteDir?: string;
  /** docker: 컨테이너 이름(지울 때 부른다). */
  name?: string;
  /** docker: 작업공간 .git 을 읽기 전용으로 다시 붙이는가(기본 true). */
  gitMount?: boolean;
  /** docker: 지시 파일만 든 이 PC 폴더(/orbit-q 로). */
  queryDir?: string | null;
  /** 이미 그 장소로 옮긴 인자(그대로 둔다). */
  placed?: ReadonlySet<string>;
  /** 확인된 서버에서 복사한 SSH 장소의 세션 고정 옵션. */
  sshPinArgs?: readonly string[];
};

/**
 * 두뇌가 띄우는 명령을 실행 장소용으로 바꾼다. 들어온 명령·나가는 명령 모두 안전 문자 검사를 거친다(실패하면 던진다 → 두뇌 HOLD).
 * docker 두뇌의 네트워크는 설정의 brainNetwork 다(bridge 면 모델 키 이름만 -e 로). 검사는 이 함수가 아니라 dockerCheckWrap(늘 none).
 * 바뀐 명령의 cwd 는 이 PC 의 임시 폴더다 - docker·ssh 는 작업 폴더를 인자로 받으므로, 작업 폴더(저장소)에서 실행 파일을 찾지 않게.
 */
export function wrapCommand(loc: ExecLocation, c: Command, o: WrapOptions = {}): Command {
  assertSafeArgs(c.cli, c.args);
  if (loc.kind === "local") return { cli: c.cli, args: [...c.args], cwd: c.cwd };
  let out: Command;
  if (loc.kind === "docker") {
    const bridge = loc.config.brainNetwork === "bridge";
    const inner = [c.cli, ...placeArgs(c.args, c.cwd, "/w", "컨테이너", o.placed)];
    out = { cli: "docker", args: dockerArgs(loc.config, c.cwd, inner, { name: o.name ?? containerName(), network: bridge ? "bridge" : "none", gitMount: o.gitMount ?? true, queryDir: o.queryDir, envNames: bridge ? BRIDGE_ENV : [] }), cwd: tmpdir() };
  } else {
    const dir = o.remoteDir ?? remoteWorktree(loc.config, basename(c.cwd));
    out = { cli: "ssh", args: [...(o.sshPinArgs ?? []), ...sshBase(loc.config), "--", ...remoteWords(["env", "-C", dir, c.cli, ...placeArgs(c.args, c.cwd, dir, "원격", o.placed)])], cwd: tmpdir() };
  }
  assertSafeArgs(out.cli, out.args);
  return out;
}

/**
 * 엔진 주소가 이 PC 인가 - unix 소켓, 그리고 이 PC 의 Windows 이름 있는 파이프(`npipe:////./pipe/…` = `\\.\pipe\…`)만.
 * `npipe:////<다른 호스트>/pipe/…` 는 SMB 너머 다른 PC 의 엔진이다(이 PC 경로를 -v 로 붙일 수 없다). tcp·ssh 등도 원격.
 */
export function localEngine(host: string): boolean {
  const h = host.trim();
  if (/^unix:\/\//i.test(h)) return true;
  const pipe = /^npipe:\/\/(.*)$/i.exec(h);
  return pipe !== null && /^[\\/]{2}\.[\\/]pipe[\\/]/i.test(pipe[1] as string);
}

const oneLine = (s: string, mask = (text: string): string => text): string => mask((mask(s).split(/\r?\n/).find((l) => l.trim() !== "") ?? "").replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim()).slice(0, 200);

/** context inspect 결과 → 문제(없으면 null). */
export function engineProblem(context: string, r: { ok: boolean; stdout: string; stderr: string }, mask = (text: string): string => text): string | null {
  if (!r.ok) return oneLine(`docker context ${context} 를 읽지 못했어요 - ${r.stderr || "출력 없음"}`, mask);
  const host = oneLine(r.stdout);
  if (host === "") return mask(`docker context ${context} 의 엔진 주소를 읽지 못했어요`);
  if (!localEngine(host)) return oneLine(`원격 docker 엔진이에요(${mask(r.stdout).trim().split("://")[0] ?? "?"}://…). 원격 엔진에는 이 PC 작업공간을 -v 로 붙일 수 없어서 돌리지 않아요`, mask);
  return null;
}

export const contextInspectArgs = (context: string): string[] => ["context", "inspect", context, "--format", "{{.Endpoints.docker.Host}}"];

/** 이 PC 의 docker context 목록(엔진 메타데이터만 읽는 로컬 명령 - 데몬에 닿지 않는다). */
export const contextListArgs: readonly string[] = ["context", "ls", "--format", "json"];
const CONTEXT_NAME = /^[A-Za-z0-9][A-Za-z0-9_.+-]{0,62}$/;

/**
 * `docker context ls --format json` 출력 → 제안할 수 있는 이 PC 엔진 context 이름(ORB-249). 지금 쓰는 것(Current)을 앞에.
 * default 는 빼고(이미 그걸로 실패했다), 엔진 주소가 이 PC(unix 소켓·이 PC 이름 있는 파이프)인 것만 - tcp·ssh 원격은 제안하지 않는다.
 * docker 판마다 한 줄에 하나(28.x) 또는 배열 하나(옛 판)로 내므로 둘 다 읽는다. 못 읽는 줄은 버린다(제안 없음 = 지금과 같음).
 */
export function localContexts(stdout: string): string[] {
  const rows: unknown[] = [];
  const whole = stdout.trim();
  const push = (v: unknown): void => { if (Array.isArray(v)) rows.push(...v); else rows.push(v); };
  try {
    push(JSON.parse(whole));
  } catch {
    for (const line of whole.split(/\r?\n/)) {
      try { push(JSON.parse(line)); } catch { /* 못 읽는 줄은 버린다 */ }
    }
  }
  const found: { name: string; current: boolean }[] = [];
  for (const r of rows) {
    if (typeof r !== "object" || r === null) continue;
    const o = r as Record<string, unknown>;
    const name = o.Name, host = o.DockerEndpoint;
    if (typeof name !== "string" || typeof host !== "string") continue;
    if (name === "default" || !CONTEXT_NAME.test(name) || !localEngine(host)) continue;
    if (found.some((f) => f.name === name)) continue;
    found.push({ name, current: o.Current === true });
  }
  return [...found.filter((f) => f.current), ...found.filter((f) => !f.current)].map((f) => f.name);
}

/**
 * docker 장소의 검사 감싸개 - 정책 명령을 이 PC 셸 없이 `docker … run … <image> sh -c <명령>` 의 한 인자로 넘긴다(컨테이너 안 셸만 해석한다).
 * 검사는 늘 --network none(두뇌 네트워크 설정과 무관). 명령 말고 나머지 인자(이미지·임시 책상 경로)는 안전 문자 규칙을 통과해야 한다.
 * 처음 부를 때(아직 컨테이너가 돌기 전) 책상의 .git 을 확인·기억하고(seal.ts), 명령마다 끝나면(after) 그 컨테이너를 지운 뒤 .git 이 그대로인지 본다 -
 * 문제가 있으면 이유를 돌려주고, 검사 러너는 그 책상을 이 PC 의 git 으로 읽지 않는다.
 */
export function dockerCheckWrap(loc: Extract<ExecLocation, { kind: "docker" }>, env: Record<string, string>, cli = "docker", mask = (text: string): string => text): CheckWrap {
  const seals = new Map<string, GitSeal>();
  const head = dockerHead(loc.config);
  return async ({ run, cwd }) => {
    if (run.includes("\0")) throw new OrbitError("HOLD", "정책 명령에 NUL 글자가 있어요");
    let seal = seals.get(cwd);
    if (seal === undefined) {
      seal = await sealGit(cwd);
      seals.set(cwd, seal);
    }
    const name = containerName();
    const args = dockerArgs(loc.config, cwd, ["sh", "-c", run], { name, network: "none", gitMount: true });
    assertSafeArgs(cli, args.slice(0, -1));
    const s = seal;
    const after = async (): Promise<string | null> => {
      if (!(await removeContainer(cli, name, env, head))) return mask("컨테이너를 지웠는지 확인하지 못했어요. 끝난 뒤에도 돌면서 작업 폴더에 쓸 수 있어요");
      const problem = sealBroken(s);
      return problem === null ? null : mask(problem);
    };
    return { cli, args, after };
  };
}
