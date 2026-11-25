// orbit CLI 공통 부품 - 종료 코드·입출력 모양·옵션 파서. main.ts 와 명령 묶음 파일들이 같이 쓴다.
import { josa } from "../core/josa.ts";

export const EXIT = { ok: 0, notPass: 1, refused: 2, usage: 64 } as const;

/** interactive: 사람이 터미널(stdin·stdout 모두 TTY)에서 직접 치고 있는가. 파이프·에이전트가 돌린 명령이면 false. */
export type Io = { out: (s: string) => void; err: (s: string) => void; cwd: string; env: NodeJS.ProcessEnv; now?: () => Date; interactive?: boolean };

/**
 * 사람이 터미널에서 직접 친 명령인가 - TTY 이고, Orbit 이 띄운 두뇌·검사의 자식(ORBIT_BRAIN·ORBIT_CHECK 표식)이 아닐 때만.
 * 자식은 가상 터미널(PTY)로 돌면 TTY 처럼 보여도 사람이 아니다. 신원 확인됨 접수·병합·ESTOP 풀기·사람 트리거는 이것으로만 정한다.
 */
export function humanAtTerminal(io: Io): boolean {
  return io.interactive === true && io.env.ORBIT_BRAIN === undefined && io.env.ORBIT_CHECK === undefined;
}

export class UsageError extends Error {}

export function missingArgument(label: string): UsageError {
  return new UsageError(`${label}${josa(label, "을", "를")} 알려 주세요`);
}

export type Parsed = { pos: string[]; flags: Record<string, string | true> };
export type Spec = { values: readonly string[]; bools: readonly string[]; maxPos: number; hideInput?: boolean };

export function parseArgs(args: readonly string[], spec: Spec): Parsed {
  const out: Parsed = { pos: [], flags: {} };
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (!a.startsWith("--")) {
      out.pos.push(a);
      continue;
    }
    const eq = a.indexOf("=");
    const name = eq === -1 ? a.slice(2) : a.slice(2, eq);
    // 같은 옵션을 두 번 주면 어느 쪽이 맞는지 알 수 없다 - 조용히 덮어쓰지 않고 거절한다(예: --base 두 번으로 정책 기준을 바꾸는 길 차단).
    if ((spec.bools.includes(name) || spec.values.includes(name)) && Object.hasOwn(out.flags, name)) throw new UsageError(`--${name} 를 두 번 줬다`);
    if (spec.bools.includes(name)) {
      if (eq !== -1) throw new UsageError(`--${name} 에는 값이 없다`);
      out.flags[name] = true;
    } else if (spec.values.includes(name)) {
      const v = eq !== -1 ? a.slice(eq + 1) : args[++i];
      if (v === undefined || v === "") throw new UsageError(`--${name} 값이 없다`);
      // 다음 옵션을 값으로 먹지 않는다. 값이 -- 로 시작해야 하면 --${name}=값 꼴로 쓴다.
      if (eq === -1 && v.startsWith("--")) throw new UsageError(spec.hideInput ? `--${name} 값을 적어 주세요` : `--${name} 값이 없어요. 값 자리에 다음 옵션 ${v} 이 왔어요`);
      out.flags[name] = v;
    } else throw new UsageError(spec.hideInput ? `${i + 1}번째 인자의 옵션을 확인해 주세요` : `모르는 옵션: ${a}`);
  }
  if (out.pos.length > spec.maxPos) throw new UsageError(spec.hideInput ? `위치 인자는 ${spec.maxPos}개까지 적을 수 있어요` : `필요 없는 인자: ${out.pos.slice(spec.maxPos).join(" ")}`);
  return out;
}

export const str = (v: string | true | undefined): string | undefined => (typeof v === "string" ? v : undefined);
export const short = (s: string): string => s.slice(0, 12);
// AI 가 쓴 글에 든 제어 문자·이스케이프 시퀀스가 터미널을 흔들지 못하게 한 줄로 만든다.
export const oneLine = (s: string, max = 300): string => s.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim().slice(0, max);

/** 저장 데이터와 JSON은 그대로 두고 저장소 거절에 다음 명령을 붙여요. */
export function repoRefusalText(message: string, repoDir: string): string {
  const refusal = /^거절됨\((NOT_A_REPO|NOT_APPROVED)\): ([\s\S]*)$/.exec(message);
  if (refusal === null) return message;
  if (refusal[1] === "NOT_A_REPO") {
    return `${refusal[2]} (NOT_A_REPO)\n다음: git 저장소 폴더에서 orbit repo add . 후 다시 실행해 주세요. 다른 폴더에서는 --repo <경로>를 붙여 주세요`;
  }
  const reason = refusal[2]!.includes("철회") ? "저장소 승인이 철회됐어요" : "승인한 저장소가 아니에요";
  return `${reason}: ${repoDir} (NOT_APPROVED)\n다음: 이 저장소를 믿고 실행하려면 ${repoAddCommand(repoDir)}`;
}

/**
 * Windows 에서 PowerShell·Git Bash·cmd 가 모두 같은 경로로 읽는 큰따옴표 꼴의 허용 목록 - 드라이브 문자 절대 경로에 글자·숫자·결합 문자·공백·`_ . ( ) \ -` 만.
 * 큰따옴표 안에서도 셸마다 뜻이 있는 글자($ 백틱 " % ! 와 PowerShell 이 따옴표로 읽는 둥근 따옴표)와 조심할 글자(' ^ & ; = 등)는 목록 밖이다.
 * `/` 로 시작하면 Git Bash 가 네이티브 프로그램에 넘길 때 경로를 바꾼다. `\\`(UNC 포함)는 bash 큰따옴표 안에서 `\` 하나가 되고, 끝의 `\` 는 닫는 따옴표를 먹는다(bash·Windows 인자 규칙).
 */
const WIN_DQ_SAFE = /^[A-Za-z]:\\[\p{L}\p{N}\p{M} _.()\\-]*$/u;

/** 승인 안내에 붙일 명령(안내 글일 뿐 실행하지 않는다). 세 셸에서 같게 읽히는 꼴이 아니면 PowerShell 꼴을 쓰고 그렇다고 밝힌다. */
export function repoAddCommand(repoDir: string, platform: NodeJS.Platform = process.platform): string {
  if (platform !== "win32") return `orbit repo add '${repoDir.replaceAll("'", "'\\''")}'`;
  if (WIN_DQ_SAFE.test(repoDir) && !repoDir.includes("\\\\") && !repoDir.endsWith("\\")) return `orbit repo add "${repoDir}"`;
  return `PowerShell에서 orbit repo add '${repoDir.replaceAll("'", "''")}'`;
}

