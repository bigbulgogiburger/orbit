// 관측 CLI 안내 한 곳(ORB-144) - aws·az·gcloud 의 공식 설치 문서·로그인 명령·안내 문구와 "있음/없음" 판정.
// doctor·API·화면(API 로 받음)·읽기 경로·시험 읽기가 모두 이 파일을 쓴다. 이 파일은 자식 프로세스·네트워크를 쓰지 않는다:
// CLI 는 파일을 찾기만 하고(실행·--version 금지), 로그인 상태는 직전 읽기·시험의 구조화된 실패 코드에서만 얻는다.
// 링크는 화면에 보이는 글자일 뿐 Orbit 이 접속하지 않는다 - 설치·다운로드·실행 길은 없다.
import { statSync } from "node:fs";
import type { App } from "../core/app.ts";
import { maskOrbitAuth } from "../core/auth-secrets.ts";
import { OrbitError } from "../core/errors.ts";
import { registeredSecretValues } from "../core/hooks.ts";
import { resolveExecutable } from "../runner/proc.ts";
import { maskSecrets, secretValues } from "../runner/secrets.ts";

export type GuidedCli = "aws" | "az" | "gcloud";
// keys = 금고 키 거절, permission = 인증은 됐고 IAM·역할 권한 없음 - 둘 다 로그인 명령으로는 못 고친다.
// sso = AWS SSO(IAM Identity Center) 세션·토큰 만료 - aws login 이 아니라 aws sso login 으로 고친다(Codex 델타10).
export type CliProblemCode = "cli-missing" | "login" | "sso" | "keys" | "permission";
/**
 * 한 번의 CLI 실행 결과 - 안내의 근거. ran = CLI 가 응답함(인증 통과, 뒤 단계 실패 포함). 원인을 모르는 실패(시간 초과·잘림·
 * 서명 없는 종료 코드)·찾은 파일의 시작 실패·실행 전에 멈춘 실패(입장·금고)는 결과가 없다(null) - python 모듈이 있는지도,
 * 로그인이 됐는지도 말하지 않으므로 아무 근거도 바꾸지 않는다(Codex 델타6).
 */
export type RunOutcome = "missing" | "login" | "sso" | "keys" | "permission" | "ran";
/** 원천에 남기는 실행 기록 한 건 - templateId 는 그 실행이 돌린 틀 버전(cloudwatch 는 null). */
export type CliRun = { at: string; templateId: string | null; outcome: RunOutcome };
/** 인증 결과가 드러난 실행인가 - 응답 받음·권한 부족(인증 통과)과 로그인·키 거절. CLI 없음은 인증을 말하지 않는다. */
export const authOutcome = (o: RunOutcome): boolean => o === "ran" || o === "permission" || o === "login" || o === "sso" || o === "keys";
/** 오류에 실행 결과를 붙인다 - 읽기·시험 읽기가 원천의 lastAuth·programRuns 로 남긴다(store.ts recordRun). */
export function tagRun<E>(e: E, outcome: RunOutcome): E {
  if (e !== null && typeof e === "object" && !("runOutcome" in e)) (e as { runOutcome?: RunOutcome }).runOutcome = outcome;
  return e;
}
/** 실패에서 실행 결과를 읽는다 - 붙은 결과가 먼저, 다음은 문제 코드·단계. 실행 전에 멈춘 실패와 시작 실패는 null(근거 아님). */
export function runOutcomeOf(e: unknown): RunOutcome | null {
  if (e === null || typeof e !== "object") return null;
  const x = e as { runOutcome?: RunOutcome; problem?: CliProblemCode; step?: string };
  if (x.runOutcome) return x.runOutcome;
  if (x.problem === "cli-missing") return "missing";
  if (x.problem === "login" || x.problem === "sso" || x.problem === "keys" || x.problem === "permission") return x.problem;
  if (x.step === "parse" || x.step === "errors" || x.step === "sample") return "ran";
  return null;
}

export const CLI_GUIDE: Readonly<Record<GuidedCli, { installUrl: string; login: (profile?: string) => string; ssoLogin?: (profile?: string) => string }>> = {
  aws: { installUrl: "https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html", login: (profile) => profile ? `aws login --profile ${profile}` : "aws login",
    // IAM Identity Center(SSO) 프로필은 aws sso login 으로 세션을 갱신한다(docs.aws.amazon.com/cli/latest/userguide/cli-configure-sso.html).
    ssoLogin: (profile) => profile ? `aws sso login --profile ${profile}` : "aws sso login" },
  az: { installUrl: "https://learn.microsoft.com/cli/azure/install-azure-cli", login: () => "az login" },
  gcloud: { installUrl: "https://cloud.google.com/sdk/docs/install", login: () => "gcloud auth login" },
};
/** 안내 링크가 쓸 수 있는 공식 문서 호스트 - 이 밖의 주소는 안내에 쓰지 않는다. */
export const OFFICIAL_DOC_HOSTS = ["docs.aws.amazon.com", "learn.microsoft.com", "cloud.google.com"] as const;

export const isGuidedCli = (cli: string): cli is GuidedCli => Object.hasOwn(CLI_GUIDE, cli);
export const AWS_PROFILE_MISSING = "못 읽음 - AWS 프로필을 찾지 못했어요";
/** 안내 링크 허용 검사 - https 이고 공식 문서 호스트일 때만. */
export function officialDocUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && u.username === "" && u.password === "" && u.port === "" && (OFFICIAL_DOC_HOSTS as readonly string[]).includes(u.hostname);
  } catch {
    return false;
  }
}

/** 고정 안내 문구 - 읽기 경로·시험 읽기·doctor·API 가 같이 쓴다. */
export const CLI_TEXT = {
  missing: (cli: GuidedCli): string => `못 읽음 - ${cli} CLI 필요: 이 PC 에서 ${cli} 를 찾지 못했어요. 공식 문서로 설치한 뒤 로그인하세요(Orbit 은 설치·실행하지 않아요)`,
  missingEntry: "CLI 실행 파일 또는 python 진입 파일을 못 찾았어요 - .cmd 대신 python.exe -I 진입점을 고정하세요",
  login: (cli?: GuidedCli): string => `${cli ? `${cli} ` : ""}CLI 로그인이 없거나 만료됐어요 - ${cli ? `${cli} ` : ""}CLI 에서 다시 로그인하세요`,
  keys: "시크릿 저장소의 클라우드 키가 거절됐거나 만료됐어요 - 시크릿 저장소 키를 확인하세요",
  sso: "AWS SSO(IAM Identity Center) 세션이 만료됐어요 - aws login 이 아니라 aws sso login 으로 다시 로그인하세요",
  // default 방식이 넘긴 이 PC 환경변수 키 - CLI 는 환경변수 키를 로그인한 프로필보다 먼저 쓰므로 aws login 으로는 못 고친다(Codex 델타8).
  envKeys: "이 PC 환경변수의 AWS 키(AWS_ACCESS_KEY_ID)가 거절됐거나 만료됐어요 - 환경변수 키가 로그인보다 먼저 쓰여서 aws login 으로는 고쳐지지 않아요. 환경변수를 확인하세요",
  profile: `${AWS_PROFILE_MISSING}. 이 PC 의 AWS 설정(~/.aws/config)과 소스의 프로필 이름을 확인해 주세요`,
  profileHidden: "프로필 이름이 비밀처럼 보여 숨겼어요. 올바른 프로필 이름으로 소스를 다시 만들어 주세요",
  permission: "읽기 권한이 없어요. 로그인과 키는 통과했지만 이 로그를 읽을 IAM·역할 권한이 없어요. logs:FilterLogEvents 같은 권한이 있는지 권한 정책을 확인해 주세요",
  unknown: "템플릿의 python 진입점을 정하면 확인해요",
  module: "python 모듈 진입점(-m)은 실행해 봐야 설치됐는지 알 수 있어요. 시험 읽기 ③ 응답에서 확인해요",
} as const;

/** 실패를 문자열이 아닌 코드로 남기는 HOLD - 읽기 경로가 던지고 index.ts 가 Source.problemCode 로 저장한다. */
export class CliProblemError extends OrbitError {
  readonly problem: CliProblemCode;
  constructor(problem: CliProblemCode, message: string) { super("HOLD", message); this.problem = problem; }
}

/**
 * AWS SSO(IAM Identity Center) 세션·토큰 만료 서명 - aws 에만 쓴다(az 의 "refresh token has expired" 같은 문구를 SSO 로 읽지 않게).
 * botocore: UnauthorizedSSOTokenError "The SSO session associated with this profile has expired ... run aws sso login",
 * TokenRetrievalError "Error when retrieving token from sso: Token has expired and refresh failed", SSOTokenLoadError "Error loading SSO Token"(Codex 델타10).
 */
export function ssoExpired(stderr: string): boolean {
  return /SSO session|aws sso login|retrieving token from sso|Error loading SSO Token|UnauthorizedSSOToken/i.test(stderr);
}

/** CLI stderr 의 고정 자격 실패 서명(ORB-143 에서 시험된 규칙 그대로). stderr 본문은 판정에만 쓰고 남기지 않는다. */
export function loginFailed(stderr: string): boolean {
  // aws login(2.32+) 세션 만료: "Your session has expired ... Please reauthenticate using 'aws login'"(botocore LoginRefreshRequired - Codex 델타4)
  // SSO: "Token has expired and refresh failed"(botocore tokens.py), "The SSO session associated with this profile has expired ... aws sso login"(Codex 델타8).
  return ssoExpired(stderr) || /ExpiredToken|InvalidClientTokenId|UnrecognizedClient|Unable to locate credentials|LoginRefreshRequired|session has expired|reauthenticat|token has expired|SSO session|aws sso login|az login|AADSTS|gcloud auth login|invalid_grant|credential.*(?:expired|invalid|missing)/i.test(stderr);
}

/** AWS CLI 가 그 이름의 프로필을 모른다(botocore ProfileNotFound: "The config profile (x) could not be found") - ORB-292 S52. */
export function profileMissing(stderr: string): boolean {
  return /config profile \([^)\r\n]*\) could not be found/i.test(stderr);
}

/** Compare whole secret forms on input. Ordinary profile names can share a fragment. */
export function canSaveAwsProfile(app: App, name: string): boolean {
  if (!/^[A-Za-z0-9_.@+-]{1,64}$/.test(name) || /^(?:ASIA[0-9A-Z]{16}|[A-Za-z0-9+]{40,})$/.test(name)) return false;
  const values = secretValues(app.env, registeredSecretValues(app));
  return maskSecrets(name, values) === name && maskOrbitAuth(app, name) === name;
}

/** Check each segment so a role name followed by a 12-digit account ID remains visible. */
export function publicAwsProfile(app: App, name: string): string | null {
  if (name.length > 32 || !canSaveAwsProfile(app, name)) return null;
  const opaque = name.split(/[-_.@+]/).some(part => /^[a-f0-9]{16,}$/i.test(part) ||
    (part.length >= 8 && /[a-z]/.test(part) && /[A-Z]/.test(part) && /[0-9]/.test(part)));
  return opaque ? null : name;
}

/** python 진입점의 모듈·라이브러리가 없다(예: azure.cli 미설치) - CLI 없음과 같은 안내를 준다(Codex 델타). */
export function moduleMissing(stderr: string): boolean {
  return /ModuleNotFoundError|No module named/i.test(stderr);
}
/** python -m 진입점인가 - 파일로 찾을 수 없어 설치 여부를 모른다. */
export const moduleEntry = (program: { prefix: string[] } | null): boolean => !!program && program.prefix.includes("-m");

/** 권한 부족(로그인·키는 맞고 IAM·역할 권한이 없음) - 로그인·키 교체로는 못 고친다(Codex r2). 판정에만 쓰고 stderr 는 남기지 않는다. */
export function permissionDenied(stderr: string): boolean {
  return /AccessDenied|not authorized to perform|AuthorizationFailed|PERMISSION_DENIED/i.test(stderr);
}

/** UNC·장치 경로(\\server\share, \\?\, //host, \/host) - 찾기(stat)만으로도 이 PC 밖(SMB 인증 등)으로 나갈 수 있다(Codex 델타9). */
export const networkPath = (p: string): boolean => /^[\\/]{2}/.test(p);

/** 실제 읽기와 같은 규칙으로 실행 파일을 찾기만 한다(fs 만 - 실행하지 않는다). python `-I <진입 파일>` 이면 그 파일도 있어야 한다. */
export function findCli(program: { exe: string; prefix: string[] }, env: Record<string, string>): string | null {
  // 네트워크·장치 경로는 fs 로도 건드리지 않는다 - 틀 검사가 이미 막지만 어느 길로 와도 마지막으로 막는다(Codex 델타9).
  if (networkPath(program.exe) || program.prefix.some(networkPath)) return null;
  const exe = resolveExecutable(program.exe, env);
  if (exe === null) return null;
  if (program.prefix[0] === "-I" && program.prefix.length === 2) {
    try { if (!statSync(program.prefix[1]!).isFile()) return null; } catch { return null; }
  }
  return exe;
}

export type CliStatus = {
  cli: GuidedCli; state: "found" | "missing" | "unknown"; path: string | null;
  installUrl: string; loginCommand: string | null; loginNeeded: boolean; keysRejected: boolean; message: string;
  profileMissing?: boolean;
};

/** 원천 하나의 CLI 안내 - aws·az·gcloud 밖이면 null(표시 안 함). 자식·네트워크 없이 fs 찾기만. */
export function cliStatus(input: {
  cli: string; program: { exe: string; prefix: string[] } | null; profile: string | null;
  auth: "default" | "profile" | "keys"; lastProblem: CliProblemCode | null;
  /** 이 실행 파일(같은 틀 버전)의 가장 최근 실행이 "없음"이었나 / 실제로 돌아 인증 단계까지 갔나 - python -m 진입점 판정용 */
  programMissing?: boolean; programRan?: boolean;
}, env: Record<string, string>): CliStatus | null {
  if (!isGuidedCli(input.cli)) return null;
  const cli = input.cli;
  const guide = CLI_GUIDE[cli];
  const path = input.program ? findCli(input.program, env) : resolveExecutable(cli, env);
  // Windows az·gcloud 는 .cmd 래퍼라 틀(python 진입점) 없이는 판정할 수 없다 - 거짓 "없음" 대신 모름.
  // 파일로 찾을 수 있으면 지금 찾은 결과가 이긴다(옛 "없음" 기록이 설치 뒤를 덮지 않는다 - Codex 델타).
  // python -m 진입점은 python 만 찾을 수 있다 - 같은 버전의 최근 실행이 모듈 없음이면 없음, 돌아서 인증까지 갔으면 있음, 그 밖에는 모름(거짓 "있음" 금지).
  const state = path === null ? (input.program === null && process.platform === "win32" && cli !== "aws" ? "unknown" : "missing")
    : moduleEntry(input.program) ? (input.programMissing === true ? "missing" : input.programRan === true ? "found" : "unknown")
    : "found";
  const authProblem = input.lastProblem === "login" || input.lastProblem === "sso" || input.lastProblem === "keys" ? input.lastProblem : null;
  const profile = input.auth === "profile" && input.profile ? input.profile : undefined;
  // SSO 세션 만료면 aws sso login(같은 프로필) - aws login 으로는 갱신되지 않는다(Codex 델타10).
  const loginCommand = input.auth === "keys" ? null : authProblem === "sso" && guide.ssoLogin ? guide.ssoLogin(profile) : guide.login(profile);
  // 로그인 필요는 실행 파일 판정과 따로 - 모름이어도 숨기지 않는다(Codex 델타).
  const loginNeeded = input.auth !== "keys" && (authProblem === "login" || authProblem === "sso");
  // 키 거절은 금고 키든 default 방식이 넘긴 이 PC 환경변수 키든 보인다 - 로그인으로는 못 고친다(Codex 델타9).
  const keysRejected = authProblem === "keys";
  const message = state === "missing" ? `${cli} 를 이 PC 에서 찾지 못했어요 - 공식 문서로 설치한 뒤 로그인하세요(Orbit 은 설치·실행하지 않아요)`
    : loginNeeded ? (authProblem === "sso" ? "마지막 읽기·시험이 SSO 세션 만료예요 - SSO 로그인 명령으로 다시 로그인하세요" : "마지막 읽기·시험이 로그인 실패예요 - 로그인 명령으로 다시 로그인하세요")
    : keysRejected ? (input.auth === "keys" ? CLI_TEXT.keys : CLI_TEXT.envKeys)
    : state === "unknown" ? (moduleEntry(input.program) ? CLI_TEXT.module : CLI_TEXT.unknown)
    : `${cli} 찾음 - 실행해 보지는 않았어요`;
  return { cli, state, path, installUrl: guide.installUrl, loginCommand, loginNeeded, keysRejected, message };
}

/** 화면 도움말용 표 - 링크·명령은 이 값만 쓴다(하드코딩 금지). */
export function cliGuides(): Record<GuidedCli, { installUrl: string; loginCommand: string; ssoLoginCommand?: string }> {
  return { aws: { installUrl: CLI_GUIDE.aws.installUrl, loginCommand: CLI_GUIDE.aws.login(), ssoLoginCommand: CLI_GUIDE.aws.ssoLogin!() },
    az: { installUrl: CLI_GUIDE.az.installUrl, loginCommand: CLI_GUIDE.az.login() },
    gcloud: { installUrl: CLI_GUIDE.gcloud.installUrl, loginCommand: CLI_GUIDE.gcloud.login() } };
}
