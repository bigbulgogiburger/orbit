import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import type { App } from "../core/app.ts";
import { audit } from "../core/audit.ts";
import { OrbitError } from "../core/errors.ts";
import { type ArgvResult, resolveExecutable, runArgv } from "../runner/proc.ts";
import { SECRET_ASSIGNMENT_KEY as KEY, childEnv, outputMasker } from "../runner/secrets.ts";
import { bad, integer, readWords, remote, sourceLabel, word } from "./commands.ts";
import { askpass, privateDirectory, protectKey, removePrivate } from "./credentials.ts";
import { getSource, owner, saveSource, sshHostIdentity } from "./store.ts";
import type { CredentialSnapshot } from "./secrets.ts";
import { boundedLines, logPrefix, maskJournal, MAX_LOG_BYTES } from "./group.ts";
import type { Source } from "./types.ts";
import type { Template } from "./types.ts";
import { checkKeyFile } from "./key-file.ts";
// 소켓을 여는 코드는 egress 표(test/build/egress.test.ts)에 있는 probe.ts 에만 둔다(#482).
import { refuseClosedPort } from "./probe.ts";
import { CLOUD_CLI, fillSlots, hasProfile, KEY_ENV, parseOutput, parseOutputPage, requireTemplate, templateHash, type SlotValues } from "./template.ts";
import { appliedTemplate } from "./template-card.ts";
import { AWS_PROFILE_MISSING, CLI_TEXT, CliProblemError, type CliProblemCode, isGuidedCli, loginFailed, moduleMissing, permissionDenied, profileMissing, publicAwsProfile, runOutcomeOf, ssoExpired, tagRun } from "./cli-guide.ts";

export type Tool = (cli: string, args: string[], o: { cwd: string; env: Record<string, string>; timeoutSec: number; maxBytes: number }) => Promise<ArgvResult>;
const tools = new WeakMap<App, Tool>();
export const injectTool = (app: App, tool: Tool): void => { tools.set(app, tool); };
const MAX_READ = 256 * 1024;
const invoke = (app: App, cli: string, args: string[], env: Record<string, string>, cwd = app.home, timeoutSec = 20): Promise<ArgvResult> => (tools.get(app) ?? runArgv)(cli, args, { cwd, env, timeoutSec, maxBytes: MAX_READ });
// 따옴표 값(닫는 따옴표가 없으면 줄 끝까지) · 줄 안 공백 · 구분자(= : => (Ruby), 값이 [ 로 시작하는 목록(Go 의 헤더 map)이면 [ 는 열쇠 쪽).
const DQ = '"(?:\\\\(?:[^\\r\\n]|(?=\\r?$))|[^"\\\\\\r\\n])*(?:"|(?=\\r?$))';
const SQ = '\'(?:\\\\(?:[^\\r\\n]|(?=\\r?$))|[^\'\\\\\\r\\n])*(?:\'|(?=\\r?$))';
const WS = "[^\\S\\r\\n]*";
const SEP = `${WS}(?:=>|[=:])${WS}(?:\\[${WS})?`;
// 값은 구분자(앞뒤 공백 포함)로 이은 조각들의 한 덩어리다 - token="a": password=" b" 처럼 대입이 이어져도 끝까지 가린다.
// 조각은 맨 낱자 줄(따옴표·구분자 글자는 빼서 갈래가 겹치지 않는다 - 되짚기 폭주 없음) 또는 따옴표 값. 따옴표 값은 값 맨 앞이나
// 구분자 바로 뒤에서만 연다. 그 밖의 따옴표(낱자 뒤 - 머리를 감싼 닫는 따옴표일 수 있음)나, 닫힌 따옴표 값 바로 뒤에 붙은 글자,
// 비밀 열쇠와 구분자로 끝나는 따옴표 값(token=" 처럼 실은 다음 값을 여는 따옴표)은 따옴표 짝을 가를 수 없으니 줄 끝까지 가린다.
// 가를 수 없는 꼴은 더 가리는 쪽으로 간다. 새는 쪽은 없다.
const QUOTED = `(?:${DQ}|${SQ})(?:(?<!${KEY}["']?${SEP}["'])(?=[\\s,;}\\]=:]|$)|[^\\r\\n]*)`;
const PIECE = `(?:${QUOTED}|(?:[^\\s,;}\\]"'=:\\[]|\\[)+(?:["'][^\\r\\n]*)?)`;
const VALUE = `(?:${PIECE}(?:${SEP}${PIECE}?)*|(?:${SEP}${PIECE}?)+)`;
const SECRET_ASSIGNMENT = new RegExp([
  `((["']?)${KEY}`,
  `\\2${SEP})`,
  // "Authorization: Bearer <값>" 처럼 인증 방식 낱말(Bearer·Basic·DPoP·ApiKey… 아무 방식) 뒤의 값까지 한 덩어리
  // (낱말만 가리면 값이 남고, 출력 가림과 경계가 어긋나 읽기가 막힌다). 아무 낱말이나 방식으로 보는 건 authorization 열쇠 바로 뒤에서만(다른 열쇠 뒤에서는 아래 흔한 낱말만).
  `(?:(?<=authorization["']?${SEP})[a-z][a-z0-9._~+-]*[^\\S\\r\\n]+${VALUE}|`,
  // 다른 비밀 열쇠 뒤에도 흔한 인증 방식 낱말이면 값까지 한 덩어리 - token=Bearer <값> 이 출력 가림과 어긋나 못 읽음이 되거나 짧은 값이 남지 않게(ORB-182).
  `(?:bearer|basic|dpop|token)[^\\S\\r\\n]+${VALUE}|`, // GUARD:orb182-scheme
  `${VALUE})`,
].join(""), "gim");
export function safeLog(raw: string, secrets: string[], onMasked?: (text: string) => void): string {
  const mask = outputMasker(secrets);
  const edits: { value: string; replacement: string; start: number; end: number }[] = [];
  const plain = raw
    // A block ends at the first END or the next BEGIN, whichever comes first; anything but the matching END is unreadable.
    .replace(/-----BEGIN ([A-Z ]*PRIVATE KEY)-----[\s\S]*?(?=-----END |-----BEGIN |$)(?:-----END ([^\r\n]*?)-----)?/g, (block, kind: string, end: string | undefined, start: number) => {
      if (end !== kind) throw new OrbitError("HOLD", "개인 키 블록의 끝을 확인하지 못했어요 → 못 읽음");
      edits.push({ value: block, replacement: "[가림: 개인 키]", start, end: start + block.length });
      return " ".repeat(block.length);
    });
  for (const m of plain.matchAll(SECRET_ASSIGNMENT)) edits.push({ value: m[0],
    replacement: `${mask(m[1]!)}[가림]`, start: m.index, end: m.index + m[0].length });
  for (const m of raw.matchAll(/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g)) {
    if (!edits.some(e => e.start <= m.index && e.end >= m.index + m[0].length)) {
      edits.push({ value: m[0], replacement: "[가림: AWS 키]", start: m.index, end: m.index + m[0].length });
    }
  }
  // Recognize grammar in the original, but mask complete credentials before
  // applying those edits. A credential can itself contain assignment syntax.
  // Longest value first: a shorter value can also sit inside a longer edit, and replacing it first broke the longer one.
  let text = mask(raw);
  const byValue = new Map(edits.map(e => [mask(e.value), e.replacement]));
  for (const [value, replacement] of [...byValue].sort((a, b) => b[0].length - a[0].length)) {
    if (value === "***" || text.trim() === "***") continue;
    if (!text.includes(value)) throw new OrbitError("HOLD", "비밀 가림 경계가 겹쳐 안전하게 읽지 못했어요");
    text = text.replaceAll(value, () => replacement);
  }
  onMasked?.(text);
  return text
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ""); // OBSERVE_REDACTION
}
/** 사람이 넣은 ssh 실행 파일을 띄우지 못함(ORB-292 H-17) - 설치 문제('ssh CLI 필요')가 아니라 연결 설정의 경로 문제다. */
export const SSH_PATH_MISSING = "못 읽음 - 넣은 SSH 실행 파일 경로를 찾지 못했어요. 연결 설정의 'SSH 실행 파일' 경로를 확인하거나, 비워 두면 이 PC 의 ssh 를 써요";
export class SshClientFailure extends OrbitError {
  readonly classified: boolean;
  constructor(message: string, next: "connection" | "host-changed", classified: boolean) {
    super("HOLD", message, { next });
    this.classified = classified;
  }
}
function checked(r: ArgvResult, cli: string, remoteRead = false, customPath?: string | null): ArgvResult {
  if (!r.started && isGuidedCli(cli)) throw new CliProblemError("cli-missing", CLI_TEXT.missing(cli)); // GUARD:cli-missing
  if (!r.started && customPath) throw new OrbitError("HOLD", SSH_PATH_MISSING, { next: "settings" });
  if (!r.started) throw new OrbitError("HOLD", `못 읽음 - ${cli} CLI 필요`);
  if (cli === "ssh" && r.exitCode === 255 && !r.timedOut && !r.truncated && !r.note &&
      /^(?:[@ \t]*WARNING: UNPROTECTED PRIVATE KEY FILE!?(?:[ \t]+@+)?|(?:Load key(?: "[^\r\n]*")?: )?bad permissions)\r?$/im.test(r.stderr)) {
    throw new OrbitError("HOLD", "못 읽음 - 다른 계정도 키 파일을 읽을 수 있어서 SSH가 거절했어요. 이 PC의 내 계정만 키 파일을 읽을 수 있게 권한을 바꿔 주세요.", { next: "settings", reason: "key-permissions" });
  }
  if (/sudo:.*(?:password is required|a password is required|no tty|terminal is required)/i.test(r.stderr)) throw new OrbitError("HOLD", "못 읽음 - sudo 비밀번호가 필요한 서버(NOPASSWD 만 지원)", { next: "settings" });
  const failure = sshFailure(r, cli);
  if (failure) {
    const next = failure.next ?? "connection";
    if (remoteRead && cli === "ssh") {
      const error = new SshClientFailure(failure.message, next, true);
      throw failure.authRejected ? tagRun(error, "login") : error;
    }
    throw new OrbitError("HOLD", failure.message, { next });
  }
  if (r.exitCode !== 0 || r.timedOut || r.truncated || r.note) {
    const message = `못 읽음 - 연결·권한·명령·출력 상한을 확인하세요${failTag(r)}`;
    if (remoteRead && cli === "ssh" && r.exitCode === 255 && !r.timedOut && !r.truncated && !r.note)
      throw new SshClientFailure(message, "connection", false);
    throw new OrbitError("HOLD", message, { ...(remoteRead ? serverAnswer(r) : {}), ...nextOf(r, cli), ...(r.timedOut ? { reason: "timeout" } : {}) }); // OBSERVE_FAIL_CLOSED
  }
  return r;
}
/** Copy only fixed guidance. Remote command exits and incomplete captures are not client diagnostics. */
function sshFailure(r: ArgvResult, cli: string): { message: string; next?: "host-changed"; authRejected?: true } | undefined {
  if (r.timedOut || r.truncated || r.note) return;
  const ssh = cli === "ssh" && r.exitCode === 255;
  // ssh-keyscan runs no remote command and normally exits 1 when it finds no key.
  const scan = cli === "ssh-keyscan" && (r.exitCode === 1 || r.exitCode === 255);
  if (!ssh && !scan) return;
  const { stderr } = r;
  if (ssh && /^(?:(?:@+[ \t]+)?(?:WARNING: )?REMOTE HOST IDENTIFICATION HAS CHANGED!?(?:[ \t]+@+)?|Host key verification failed\.?)\r?$/m.test(stderr))
    return {
      message: "못 읽음 - 서버 지문이 확인한 값과 달라요. 서버를 다시 설치했거나 열쇠를 바꿨는지 서버 관리자에게 확인하세요. 맞으면 지문을 다시 받아 대조해 주세요.",
      next: "host-changed",
    };
  if (ssh && /^(?:[^\s@]+@\S+: )?Permission denied \([^\r\n()]*\)\.?\r?$/m.test(stderr))
    return { message: "못 읽음 - 서버가 이 인증을 받지 않았어요. 사용자 이름과 서버에 등록한 공개 열쇠 또는 비밀번호를 확인해 주세요.", authRejected: true };
  if (/^(?:ssh: )?Could not resolve hostname \S+: /m.test(stderr) || (scan && /^getaddrinfo \S+: /m.test(stderr)))
    return { message: "못 읽음 - 서버 주소를 찾지 못했어요. 서버 주소나 SSH 별칭이 맞는지 확인해 주세요." };
  const network = /^(?:ssh: connect to host \S+ port \d+: |connect \(\S+\): )?(Connection timed out|Operation timed out|Connection refused)\r?$/m.exec(stderr);
  if (network?.[1] === "Connection refused")
    return { message: "못 읽음 - 서버가 연결을 거절했어요. SSH가 켜져 있고 포트가 맞는지 확인해 주세요." };
  const handshakeTimedOut = ssh && /^(?:Connection timed out during banner exchange|Connection to \S+ port \d+ timed out)\r?$/m.test(stderr);
  if (network || handshakeTimedOut)
    return { message: "못 읽음 - 서버에 닿지 않아요. 주소와 포트를 확인해 주세요. 방화벽이나 클라우드 보안 그룹이 이 PC의 접속을 허용하는지도 확인해 주세요." };
}
/**
 * 서버가 원격 명령을 끝까지 돌리고 종료 코드로 거절·실패를 알렸는지(ORB-162) - 그때만 serverExit 를 붙인다.
 * 255 는 ssh 자체(연결·인증·지문) 실패라 서버의 답이 아니다. 시간·출력 상한·끝 모름·종료 코드 모름도 아니다.
 */
function serverAnswer(r: ArgvResult): { serverExit?: number } {
  return !r.timedOut && !r.truncated && !r.note && typeof r.exitCode === "number" && r.exitCode !== 255 ? { serverExit: r.exitCode } : {}; // GUARD:orb162-server-answer
}
/**
 * ssh 클라이언트 자신의 안내 줄(ORB-270) - OpenSSH 10 의 양자 내성 키 교환 경고 3줄은 앱 로그가 아니다.
 * LogLevel=ERROR 로 끄고, 그래도 오는 판(설정·다른 빌드)을 위해 정해진 세 줄만 지운다. 원격 명령의 stderr 는 그대로.
 */
const SSH_NOTICE = /^\*\* (?:WARNING: connection is not using a post-quantum key exchange algorithm\.|This session may be vulnerable to "store now, decrypt later" attacks\.|The server may need to be upgraded\..*)$/;
export function withoutSshNotices(stderr: string): string {
  const lines = stderr.split(/\r?\n/);
  const kept = lines.filter((line) => !SSH_NOTICE.test(line));
  return kept.length === lines.length ? stderr : kept.join("\n").replace(/^\n+|\n+$/g, "");
}
/** 못 읽음의 원인 꼬리표(ORB-159) - stderr 원문은 넣지 않고 종류·종료 코드만 붙인다. */
/**
 * 고정 읽기 실패의 다음 길(ORB-367) - 시간 상한·끝을 확인 못 함은 다시 하면 풀릴 수 있고, 종료 255·모름은 연결·인증 어느 쪽인지 모른다(ssh 자신의 실패).
 * 서버가 명령을 돌리고 거절했거나(그 밖의 종료 코드) 출력 상한에 걸렸으면 사람이 설정(서비스 이름·권한·줄 수)을 고쳐야 한다.
 * connection·settings 는 SSH(ssh·ssh-keyscan) 실패에만 - 화면이 고칠 수 있는 연결 설정은 SSH 소스뿐이다. aws 등 다른 CLI 의 0 아닌 종료·출력 상한은
 * 다음 길을 붙이지 않는다(화면은 이유 글 그대로 + 다시 읽기). 다시 하면 풀릴 수 있는 retry 는 CLI 와 상관없다(review2 O1-1).
 */
function failNext(r: ArgvResult): "retry" | "connection" | "settings" {
  if (r.timedOut || r.note) return "retry";
  if (r.truncated) return "settings";
  return r.exitCode === 255 || r.exitCode === "unknown" ? "connection" : "settings";
}
function nextOf(r: ArgvResult, cli: string): { next?: "retry" | "connection" | "settings" } {
  const next = failNext(r);
  return next === "retry" || cli === "ssh" || cli === "ssh-keyscan" ? { next } : {}; // GUARD:o1-1-ssh-only-next
}
function failTag(r: ArgvResult): string {
  if (r.timedOut) return " (시간 상한)";
  if (r.truncated) return " (출력 상한)";
  if (r.note) return " (끝났는지 확인 못 함)";
  return r.exitCode === "unknown" ? " (종료 코드 모름)" : ` (종료 코드 ${r.exitCode})`; // GUARD:orb159-exit-tag
}
const sshOptions = ["-T", "-o", "StrictHostKeyChecking=yes", "-o", "ForwardAgent=no", "-o", "ForwardX11=no", "-o", "ClearAllForwardings=yes", "-o", "ConnectTimeout=10", "-o", "ConnectionAttempts=1", "-o", "NumberOfPasswordPrompts=1", "-o", "PermitLocalCommand=no", "-o", "ControlMaster=no", "-o", "ControlPath=none", "-o", "UpdateHostKeys=no", "-o", "LogLevel=ERROR"];
const HOST_UNCONFIRMED = "못 읽음 - 서버 지문을 먼저 확인하세요";
/** ORB-340 전 빌드가 sources.problem 에 저장한 같은 표지 - 옛 행도 알아본다. */
const HOST_UNCONFIRMED_OLD = "못 읽음 — 서버 지문을 먼저 확인하세요";
/** 원격 명령을 띄운 직후의 사실(ORB-250) - 행동 결과가 "실행 안 함·실패·모름" 을 나누는 데만 쓴다. 서버 말은 가린 첫 줄만. */
export type SshLaunch = { started: boolean; exitCode: number | "unknown"; timedOut: boolean; truncated: boolean; note: boolean; line: string };
type SshReadOptions = { loginOnly?: boolean; timeoutSec?: () => number; logTarget?: "check-service" | "read" };

export class SshLogTargetFailure extends OrbitError {
  constructor(message: string, reason: string, next: "settings" | "retry" = "settings") {
    super("HOLD", `못 읽음 - ${message}`, { next, reason });
  }
}

/** journalctl -u 가 읽는 것과 같은 unit 이름 - 종류 접미가 없으면 .service(journalctl 의 이름 맞추기와 같다).
 * systemctl status 는 1 · 0x1 같은 이름을 PID 로 읽으니(#453 리뷰) 늘 접미가 붙은 이름으로 묻는다. */
const UNIT_SUFFIX = /\.(?:service|socket|target|timer|mount|automount|swap|path|slice|scope|device)$/;
export function journalUnit(service: string): string {
  return UNIT_SUFFIX.test(service) ? service : `${service}.service`;
}

export async function checkSshLogTarget(app: App, s: Source, service: string, credentials: CredentialSnapshot, beforeLaunch: () => void, timeoutSec?: () => number): Promise<void> {
  // 길이 · 모양 검사는 저장 때와 같은 원래 이름으로 하고 접미는 그 뒤에 붙인다(193~200자 이름도 막히지 않게)
  const checkedWords = readWords({ kind: "systemctl-status", service });
  const words = [...checkedWords.slice(0, -1), journalUnit(checkedWords.at(-1)!)];
  await sshRead(app, s, words, credentials, [0, 3], beforeLaunch, undefined, undefined, undefined, { timeoutSec, logTarget: "check-service" });
}

function checkServiceResult(r: ArgvResult, acceptedExit: number[], customPath?: string): void {
  try {
    checked(acceptedExit.includes(Number(r.exitCode)) ? { ...r, exitCode: 0 } : r, "ssh", true, customPath);
  } catch (error) {
    if ((error instanceof SshClientFailure && error.classified) || (error instanceof OrbitError && error.detail.reason === "key-permissions")) throw error;
    if (r.started && serverAnswer(r).serverExit === 4 && /^Unit [^\r\n]+ could not be found\.?\r?$/m.test(r.stderr)) {
      throw new SshLogTargetFailure("서비스를 찾지 못했어요. 연결 설정에서 서비스 이름을 고쳐 주세요.", "service-not-found");
    }
    throw new SshLogTargetFailure("서비스가 있는지 확인하지 못했어요. 서버에서 서비스 확인 명령을 실행할 수 있는지 확인해 주세요.",
      "log-target-unverified", r.timedOut || r.note ? "retry" : "settings");
  }
}

function checkMissingLog(r: ArgvResult, kind: "journalctl" | "docker-logs" | "tail"): void {
  if (!r.started || serverAnswer(r).serverExit !== 1) return;
  if (kind === "docker-logs" && /^(?:Error response from daemon: )?No such container: [^\r\n]+/im.test(r.stderr)) {
    throw new SshLogTargetFailure("컨테이너를 찾지 못했어요. 연결 설정에서 컨테이너 이름을 고쳐 주세요.", "container-not-found");
  }
  if (kind === "tail" && /^tail: cannot open [^\r\n]+ for reading: No such file or directory\r?$/m.test(r.stderr)) {
    throw new SshLogTargetFailure("로그 파일을 찾지 못했어요. 연결 설정에서 파일 경로를 고쳐 주세요.", "log-file-not-found");
  }
}

const JOURNAL_PERMISSION_TEXT = "SSH 계정에 시스템 로그를 읽을 권한이 없어요. 서버에서 SSH 계정을 systemd-journal 그룹에 추가하거나 연결 설정에서 sudo로 읽기를 켜 주세요.";
const JOURNAL_WARNING = /^Warning: some journal files were not opened due to insufficient permissions\.?\r?$/m;

function journalWarned(r: ArgvResult, connection: Extract<Source["connection"], { kind: "ssh" }>): boolean {
  return !connection.sudo && connection.log.kind === "journalctl" &&
    (JOURNAL_WARNING.test(r.stdout) || JOURNAL_WARNING.test(withoutSshNotices(r.stderr)));
}

function checkJournalPermissions(r: ArgvResult, stderr: string): void {
  if (!r.started || (r.exitCode !== 0 && r.exitCode !== 1)) return;
  if (stderr.includes("not seeing messages from other users and the system") ||
    stderr.includes("No journal files were opened due to insufficient permissions")) {
    throw new SshLogTargetFailure(JOURNAL_PERMISSION_TEXT, "log-permission-denied");
  }
}

export async function sshRead(app: App, s: Source, words: string[], credentials: CredentialSnapshot, acceptedExit: number[] = [0], beforeLaunch?: () => void, onDisplay?: (text: string) => void, onLaunch?: (l: SshLaunch) => void, onPrefix?: (since: string) => void, options?: SshReadOptions): Promise<string> {
  if (s.connection.kind !== "ssh") return bad();
  if (!s.hostKey) throw new OrbitError("HOLD", HOST_UNCONFIRMED, { next: "host" });
  const t = s.connection.target;
  const dir = await privateDirectory(app);
  let pass: Awaited<ReturnType<typeof askpass>> | undefined;
  try {
    const values = credentials.values;
    const env = childEnv(app.env);
    // Socket is an authentication capability, intentionally scoped to this SSH invocation.
    if (app.env.SSH_AUTH_SOCK) env.SSH_AUTH_SOCK = app.env.SSH_AUTH_SOCK;
    const known = join(dir, "known_hosts");
    await writeFile(known, `orbit-${s.id} ${s.hostKey.key}\n`, { mode: 0o600 });
    const args = [...sshOptions, "-o", `UserKnownHostsFile=${known}`, "-o", "GlobalKnownHostsFile=none", "-o", `HostKeyAlias=orbit-${s.id}`];
    let target: string;
    if ("alias" in t) {
      args.push("-o", "BatchMode=yes");
      if (options?.timeoutSec) args.push("-o", "KnownHostsCommand=none", "-o", "VerifyHostKeyDNS=no", "-o", "CheckHostIP=no");
      target = word(t.alias);
    }
    else {
      args.push("-F", "none", "-p", String(t.port), "-l", t.user);
      target = t.host;
      const a = t.auth;
      let passValue: string | null = null;
      if (a.kind === "password") { passValue = credentials.fields.password!; args.push("-o", "PreferredAuthentications=password", "-o", "PubkeyAuthentication=no", "-o", "KbdInteractiveAuthentication=no"); }
      if (a.kind === "key-file" || a.kind === "key-content") {
        args.push("-o", "IdentitiesOnly=yes", "-o", "PreferredAuthentications=publickey");
        let keyPath: string;
        if (a.kind === "key-content") { const key = credentials.fields.key!; keyPath = join(dir, "identity"); await writeFile(keyPath, key, { mode: 0o600 }); await protectKey(app, keyPath, dir); }
        else keyPath = a.path;
        args.push("-i", keyPath);
        if (a.passphrase) passValue = credentials.fields.passphrase!;
      }
      if (passValue !== null) {
        beforeLaunch?.();
        const version = checked(await invoke(app, s.connection.sshPath ?? "ssh", ["-V"], childEnv(app.env), app.home, options?.timeoutSec?.()), "ssh", false, s.connection.sshPath);
        const m = /OpenSSH(?:_for_Windows)?[_ ](\d+)\.(\d+)/.exec(version.stdout + version.stderr);
        if (!m || Number(m[1]) < 8 || (Number(m[1]) === 8 && Number(m[2]) < 4)) throw new OrbitError("HOLD", "못 읽음 - SSH_ASKPASS_REQUIRE 지원 OpenSSH 8.4 이상이 필요해요");
        pass = await askpass(app, dir, passValue);
        Object.assign(env, pass.env);
        args.push("-o", "BatchMode=no");
      } else args.push("-o", "BatchMode=yes", "-o", "PasswordAuthentication=no", "-o", "KbdInteractiveAuthentication=no");
    }
    // 서비스 확인은 sudo 없이 - journalctl 만 NOPASSWD 로 허락한 서버에서 정기 읽기가 멈추지 않게(#453 리뷰). 일반 계정도 unit 상태는 볼 수 있다.
    args.push("--", target, remote(s.connection.sudo && !options?.loginOnly && options?.logTarget !== "check-service" ? ["sudo", "-n", ...words] : words));
    beforeLaunch?.();
    const r = await invoke(app, s.connection.sshPath ?? "ssh", args, env, dir, options?.timeoutSec?.());
    if (options?.logTarget === "check-service") {
      checkServiceResult(r, acceptedExit, s.connection.sshPath);
      if (journalWarned(r, s.connection)) throw new SshLogTargetFailure(JOURNAL_PERMISSION_TEXT, "log-permission-denied"); // GUARD:orb521-warning
      return "";
    }
    const stderr = withoutSshNotices(r.stderr);
    const logKind = s.connection.log.kind;
    if (options?.logTarget === "read") {
      if (logKind === "journalctl") checkJournalPermissions(r, stderr);
      else checkMissingLog(r, logKind);
    }
    if (onLaunch) {
      // 실행 사실은 가림이 실패해도 그대로 알린다(가림 예외가 "실행 안 함"으로 새지 않게). 가림은 전체 글에 한 뒤 첫 줄만 -
      // 첫 줄만 잘라 가리면 여러 줄 비밀 블록의 끝 표지를 잃는다. 가리지 못하면 서버 말을 싣지 않는다.
      const hostWords = "alias" in t ? [t.alias] : [t.host, t.user];
      let line = "";
      try { line = (safeLog(r.stderr.trim() || r.stdout.trim(), [...credentials.values, ...hostWords]).split(/\r?\n/)[0] ?? "").slice(0, 200); }
      catch { line = ""; }
      onLaunch({ started: r.started, exitCode: r.exitCode, timedOut: r.timedOut, truncated: r.truncated, note: Boolean(r.note), line });
    }
    // systemctl status uses 3 for a stopped service; that is diagnostic data, not an unreadable source.
    let output: string;
    if (onPrefix && (r.truncated || Buffer.byteLength(r.stdout, "utf8") + Buffer.byteLength(stderr, "utf8") + (stderr ? 1 : 0) > MAX_LOG_BYTES) &&
      r.started && r.exitCode === 0 && !r.timedOut && !r.note &&
      logKind !== "tail" && (words[0] === "journalctl" || (words[0] === "docker" && words[1] === "logs"))) {
      checked({ ...r, truncated: false }, "ssh", true, s.connection.sshPath);
      // runArgv caps stdout bytes and stderr characters separately. Merge only verified timestamp prefixes.
      const prefix = logPrefix([
        { text: r.stdout, capped: r.truncated && r.bytes.length >= MAX_READ },
        { text: stderr, capped: r.truncated && r.stderr.length >= MAX_READ },
      ], logKind, s.cursor.since);
      output = prefix.text;
      onPrefix(prefix.since);
    } else {
      checked(acceptedExit.includes(Number(r.exitCode)) ? { ...r, exitCode: 0 } : r, "ssh", true, s.connection.sshPath);
      output = r.stdout + (stderr ? `\n${stderr}` : "");
    }
    if (onPrefix) boundedLines(output); // Source log limits apply before masking, including uncapped pages.
    const display: string[] = [];
    const mask = (text: string) => safeLog(text, values, onDisplay ? text => { display.push(text); } : undefined);
    const canonical = words[0] === "journalctl" ? maskJournal(output, mask) : mask(output);
    if (onDisplay) {
      let index = 0;
      onDisplay(words[0] === "journalctl" ? maskJournal(output, () => display[index++]!) : display[0]!);
    }
    return canonical;
  } finally {
    await pass?.close();
    await removePrivate(app, dir, s.projectId);
  }
}
/** 사람이 넣은 지문을 `SHA256:<43자>` 꼴로 맞춘다 - 앞 `SHA256:` 생략·끝 `=`·앞뒤 공백만 봐준다(ORB-220). */
export function normalizeFingerprint(value: unknown): string {
  if (typeof value !== "string") return bad("서버 지문");
  const body = value.trim().replace(/^SHA256:/i, "").replace(/=+$/, "");
  if (!/^[A-Za-z0-9+/]{43}$/.test(body)) return bad("서버 지문(SHA256:… 43자)");
  return `SHA256:${body}`;
}
export async function sshAliasAddress(app: App, alias: string, sshPath?: string, timeoutSec?: number): Promise<{ host: string; port: number }> {
  const r = checked(await invoke(app, sshPath ?? "ssh", ["-G", "-o", "PermitLocalCommand=no", "--", alias],
    childEnv(app.env), app.home, timeoutSec), "ssh", false, sshPath);
  return { host: word(/^hostname (.+)$/m.exec(r.stdout)?.[1], /^[A-Za-z0-9][A-Za-z0-9.:-]{0,252}$/),
    port: integer(Number(/^port (\d+)$/m.exec(r.stdout)?.[1]), 1, 65535) };
}
export async function sshAddress(app: App, s: Source, timeoutSec?: number): Promise<{ host: string; port: number }> {
  if (s.connection.kind !== "ssh") return bad();
  const t = s.connection.target;
  if ("alias" in t) return sshAliasAddress(app, t.alias, s.connection.sshPath, timeoutSec);
  return { host: t.host, port: t.port };
}

export const SSH_HOST_SCAN_SEC = 30;
export async function scanSshHostKey(app: App, { host, port }: { host: string; port: number },
  { deadline = performance.now() + SSH_HOST_SCAN_SEC * 1000, sshPath, beforeRetry, noKey }: { deadline?: number; sshPath?: string; beforeRetry?: () => void | Promise<void>; noKey?: () => Promise<void> } = {},
): Promise<NonNullable<Source["hostKey"]>> {
  const env = childEnv(app.env);
  const name = "ssh-keyscan";
  const sibling = sshPath && isAbsolute(sshPath) ? join(dirname(sshPath), process.platform === "win32" ? `${name}.exe` : name) : null;
  const cli = sibling && resolveExecutable(sibling, env) ? sibling : name;
  const timeout = () => new OrbitError("HOLD", "서버가 값을 보내기 전에 시간이 다 됐어요.", { reason: "hostkey-timeout", next: "retry" });
  async function scan(maxSec: number) {
    const began = performance.now();
    // Windows runArgv can spend 5s stopping the process tree and 1s confirming exit.
    const timeoutSec = Math.min(maxSec + 2, (deadline - began) / 1000 - 6);
    // Windows keyscan may return a key shortly after -T elapses.
    const limit = Math.min(maxSec, Math.floor(timeoutSec - 1));
    if (limit < 1) throw timeout();
    const raw = await invoke(app, cli, ["-T", String(limit), "-p", String(port), "-t", "ed25519", "--", host], env, app.home, timeoutSec);
    const keyLines = raw.stdout.split(/\r?\n/).filter(line => !line.startsWith("#") && line.trim());
    const noKey = keyLines.length === 0;
    const timedOut = raw.timedOut || (raw.started && raw.exitCode === 1 && noKey && performance.now() - began >= limit * 1000);
    return { raw, keyLines, timedOut, canRetry: timedOut && noKey && !raw.truncated && !raw.note };
  }
  let result = await scan(5);
  if (result.canRetry) {
    await beforeRetry?.();
    result = await scan(20);
  }
  // 키를 한 줄도 못 받았고 ssh-keyscan 이 까닭(주소 · 거절 · 닿지 않음)을 말하지 않았으면 부른 쪽이 먼저 가른다(#482) - 시간 초과든 바로 끝났든.
  if (result.raw.started && result.keyLines.length === 0 && !sshFailure(result.raw, name)) await noKey?.();
  if (result.timedOut) throw timeout();
  checked(result.raw, name);
  const keys = [...new Set(result.keyLines.map(line => line.trim().split(/\s+/).slice(1).join(" ")))];
  if (keys.length !== 1 || !/^ssh-ed25519 [A-Za-z0-9+/]+={0,2}$/.test(keys[0] ?? "")) throw new OrbitError("HOLD", "서버 지문을 하나로 확인하지 못했어요");
  const key = keys[0]!;
  return { key, fingerprint: `SHA256:${createHash("sha256").update(Buffer.from(key.split(" ")[1]!, "base64")).digest("base64").replace(/=+$/, "")}` };
}

/** 사람이 넣은 지문과 맞으면 고정한다. 넣은 값이 없으면 confirmHost 가 대조할 지문만 보관한다. */
export async function scanHost(app: App, id: string, personId: string, expected?: unknown): Promise<Source> {
  owner(app, personId);
  const want = expected === undefined || expected === null || expected === "" ? null : normalizeFingerprint(expected);
  const s = getSource(app, id);
  if (s.connection.kind !== "ssh") return bad();
  await checkKeyFile(s.connection);
  owner(app, personId);
  const sshPath = s.connection.sshPath;
  const fresh = () => {
    owner(app, personId);
    const current = getSource(app, id);
    if (current.connection.kind !== "ssh" || sshHostIdentity(current.connection) !== sshHostIdentity(s.connection) || current.connection.sshPath !== sshPath) {
      throw new OrbitError("CONFLICT", "지문을 받는 동안 서버 주소가 바뀌었어요. 연결 시험을 다시 하세요");
    }
    return current;
  };
  const address = await sshAddress(app, s);
  // 지문을 못 받았으면 붙이기 화면처럼 포트부터 가른다(#482) - 닫힌 포트를 '시간이 다 됐어요'로 말하지 않는다.
  // 포트를 두드리기 전에 지금 소스 주소를 다시 읽는다 - 받는 사이 주소가 바뀌었으면 옛 주소로 가지 않고 주소 변경 충돌로.
  // 키를 못 받고 끝날 때(noKey)도 포트를 이미 확인했는지와 상관없이 먼저 주소를 다시 읽는다 - 두 번째 받기 중에 바뀐 주소의 실패를 지금 설정 탓으로 말하지 않게.
  let portChecked = false;
  const portReached = async (): Promise<void> => {
    if (portChecked) return;
    portChecked = true;
    fresh();
    await refuseClosedPort(address.host, address.port);
  };
  const { key, fingerprint } = await scanSshHostKey(app, address, { sshPath, beforeRetry: async () => { fresh(); await portReached(); }, noKey: async () => { fresh(); await portReached(); } });
  const current = fresh();
  if (want !== null) {
    if (fingerprint !== want) { // GUARD:orb220-compare
      audit(app, `person:${personId}`, "observe.host.mismatch", id, { received: fingerprint });
      throw new OrbitError("HOLD", `받은 서버 지문(${fingerprint})이 넣은 지문과 달라 저장하지 않았어요 - 주소가 맞는지, 지문을 어디서 받았는지 다시 확인해 주세요`);
    }
    trustHost(current, { key, fingerprint });
    audit(app, `person:${personId}`, "observe.host.confirm", id, { fingerprint, how: "expected" });
    saveSource(app, current); return current;
  }
  current.pendingHost = { key, fingerprint }; saveSource(app, current); return current;
}
function trustHost(s: Source, host: { key: string; fingerprint: string }): void {
  s.hostKey = host; s.pendingHost = null;
  // 지문 없어서 생긴 안내만 지운다 - 다른 못 읽음 이유는 다음 읽기가 정한다(ORB-182).
  if (s.problem === HOST_UNCONFIRMED || s.problem === HOST_UNCONFIRMED_OLD) {
    s.problem = null; s.problemCode = null; s.problemReason = null; s.problemKeyPath = null; s.status = "new";
  }
}
export function confirmHost(app: App, id: string, fingerprint: unknown, personId: string): Source {
  owner(app, personId);
  const s = getSource(app, id);
  if (!s.pendingHost || fingerprint !== s.pendingHost.fingerprint) throw new OrbitError("CONFLICT", "화면에서 본 서버 지문과 달라요");
  trustHost(s, s.pendingHost);
  saveSource(app, s); return s;
}
export async function cloudRead(app: App, s: Source, credentials: CredentialSnapshot, o: { pattern?: string; start?: number; end?: number; token?: string } = {}, beforeLaunch?: () => void, onDisplay?: (text: string) => void): Promise<{ events: { eventId: string; message: string; timestamp: number }[]; nextToken?: string }> {
  const c = s.connection;
  if (c.kind !== "cloudwatch") return bad();
  const env = childEnv(app.env);
  // Prevent shared credential/config overrides and service endpoint injection. Only the explicit default mode inherits credentials.
  const values = credentials.values;
  if (c.auth.kind === "default") Object.assign(env, credentials.defaults);
  if (c.auth.kind === "keys") {
    env.AWS_ACCESS_KEY_ID = credentials.fields["access-id"]!; env.AWS_SECRET_ACCESS_KEY = credentials.fields["secret-key"]!;
  }
  const args = ["logs", "filter-log-events", "--region", c.region, "--log-group-name", c.group, "--filter-pattern", o.pattern ?? c.pattern, "--start-time", String(o.start ?? Date.parse(s.cursor.since)), "--end-time", String(o.end ?? app.now().getTime()), "--limit", "1000", "--no-paginate", "--output", "json", "--no-cli-pager"];
  if (c.auth.kind === "profile") args.push("--profile", c.auth.name);
  if (o.token) { if (o.token.length > 8192 || /[\u0000-\u001f]/.test(o.token)) return bad(); args.push("--next-token", o.token); }
  beforeLaunch?.();
  const raw = await invoke(app, "aws", args, env);
  // Classify private stderr by fixed credential signatures only; the stderr text itself is never retained.
  // 없는 프로필(ORB-292 S52) - '종료 코드 255' 대신 무엇이 없는지. stderr 는 고정 서명 판정에만 쓴다.
  if (raw.started && profileMissing(raw.stderr)) {
    const hidden = c.auth.kind === "profile" && publicAwsProfile(app, c.auth.name) === null;
    throw new OrbitError("HOLD", hidden ? `${AWS_PROFILE_MISSING}. ${CLI_TEXT.profileHidden}` : CLI_TEXT.profile);
  }
  if (raw.started && permissionDenied(raw.stderr)) throw new CliProblemError("permission", CLI_TEXT.permission);
  // Key-based credentials (vault keys, or this PC's env keys passed by the default mode) cannot be fixed by `aws login`.
  const envKeys = c.auth.kind === "default" && !!credentials.defaults.AWS_ACCESS_KEY_ID;
  if (raw.started && loginFailed(raw.stderr)) throw c.auth.kind === "keys" ? new CliProblemError("keys", CLI_TEXT.keys) : ssoExpired(raw.stderr) ? new CliProblemError("sso", CLI_TEXT.sso) : envKeys ? new CliProblemError("keys", CLI_TEXT.envKeys) : new CliProblemError("login", CLI_TEXT.login("aws")); // GUARD:cli-login
  const r = checked(raw, "aws");
  // From here the CLI answered with exit 0 - credentials were accepted; any later failure is "ran" evidence.
  try { return cloudEvents(r.stdout, values, onDisplay); } catch (e) { throw tagRun(e, "ran"); }
}
function cloudEvents(stdout: string, values: string[], onDisplay?: (text: string) => void): { events: { eventId: string; message: string; timestamp: number }[]; nextToken?: string } {
  let v: unknown;
  try { v = JSON.parse(stdout); } catch { throw new OrbitError("HOLD", "못 읽음 - CloudWatch 응답이 온전하지 않아요", { next: "retry" }); }
  if (!v || typeof v !== "object" || !Array.isArray((v as { events?: unknown }).events)) throw new OrbitError("HOLD", "못 읽음 - CloudWatch events 가 없어요");
  const data = v as { events: unknown[]; nextToken?: unknown };
  if (data.events.length > 1000 || (data.nextToken !== undefined && (typeof data.nextToken !== "string" || data.nextToken.length > 8192 || /[\u0000-\u001f]/.test(data.nextToken)))) return bad();
  const events = data.events.map((e) => {
    const x = e as Record<string, unknown>;
    if (!x || typeof x.message !== "string" || typeof x.eventId !== "string" || !Number.isSafeInteger(x.timestamp) || Number(x.timestamp) < 0) return bad();
    return { eventId: x.eventId, message: safeLog(x.message, values, onDisplay), timestamp: Number(x.timestamp) };
  });
  return { events, ...(data.nextToken ? { nextToken: data.nextToken as string } : {}) };
}
export { sourceLabel };

export class TemplateReadError extends OrbitError {
  readonly step: "credentials" | "response" | "parse" | "errors" | "sample";
  readonly problem: CliProblemCode | undefined;
  constructor(step: TemplateReadError["step"], message: string, code?: CliProblemCode) { super("HOLD", message); this.step = step; this.problem = code; }
}
/** The test and heartbeat deliberately share every invocation, parser and redaction check. */
export async function templateRead(app: App, s: Source, tpl: Template, credentials: CredentialSnapshot, values: SlotValues, beforeLaunch?: () => void, progress?: { response: () => void; parsed: (events: ReturnType<typeof parseOutput>) => Promise<void> }, onDisplay?: (text: string) => void): Promise<{ id: string; text: string; at: string }[]> {
  if (s.connection.kind !== "cli-template" || CLOUD_CLI[s.connection.cloud] !== tpl.spec.cli) throw new OrbitError("HOLD", "명령 템플릿 소스 종류가 달라요");
  const spec = tpl.spec; requireTemplate(spec);
  const keyAuth = s.connection.auth.kind === "keys";
  if (keyAuth && hasProfile(spec)) throw new TemplateReadError("credentials", "시크릿 저장소 키 소스의 템플릿에 --profile 이 있어요 - 프로필이 시크릿 저장소 키 대신 쓰이니 템플릿을 다시 만들어 주세요"); // ORB-298 Codex r1
  // The default mode passes this PC's AWS env keys; the CLI prefers them over a login, so `aws login` cannot fix them (Codex delta8).
  const envKeys = !keyAuth && spec.cli === "aws" && !!credentials.defaults.AWS_ACCESS_KEY_ID;
  const env = childEnv(app.env);
  if (s.connection.auth.kind === "keys") for (const e of spec.env) {
    if (KEY_ENV[spec.cli][e.name] !== e.field || !credentials.fields[e.field]) throw new TemplateReadError("credentials", "시크릿 저장소에 필요한 인증이 없어요");
    env[e.name] = credentials.fields[e.field]!;
  }
  else Object.assign(env, credentials.defaults);
  if (spec.cli === "aws") { env.AWS_PAGER = ""; env.AWS_CLI_AUTO_PROMPT = "off"; }
  const args = [...spec.program.prefix, ...fillSlots(spec, values)];
  const dir = await mkdtemp(join(tmpdir(), "orbit-observe-template-"));
  try {
    // Inspect private stderr for fixed credential signatures; never retain the private text. null = the CLI answered (exit 0).
    const problemOf = (r: ArgvResult): TemplateReadError | null => {
      if (r.started && isGuidedCli(spec.cli) && moduleMissing(r.stderr)) return new TemplateReadError("response", CLI_TEXT.missing(spec.cli), "cli-missing");
      if (spec.cli === "aws" && r.started && profileMissing(r.stderr)) return new TemplateReadError("credentials", CLI_TEXT.profile);
      if (permissionDenied(r.stderr)) return new TemplateReadError("credentials", CLI_TEXT.permission, "permission");
      if (loginFailed(r.stderr)) return keyAuth ? new TemplateReadError("credentials", CLI_TEXT.keys, "keys") : spec.cli === "aws" && ssoExpired(r.stderr) ? new TemplateReadError("credentials", CLI_TEXT.sso, "sso") : envKeys ? new TemplateReadError("credentials", CLI_TEXT.envKeys, "keys") : new TemplateReadError("credentials", CLI_TEXT.login(), "login");
      if (!r.started) return new TemplateReadError("response", "CLI 실행을 시작하지 못했어요"); // found but not launched: no evidence
      // Unknown causes carry no outcome: they say nothing about the login or about an installed python module.
      if (r.timedOut) return new TemplateReadError("response", "응답 시간 상한을 넘었어요 - 못 읽음");
      if (r.truncated) return new TemplateReadError("response", "출력이 상한을 넘어 잘렸어요 - 못 읽음");
      if (r.exitCode !== 0 || r.note) return new TemplateReadError("response", `종료 코드 ${typeof r.exitCode === "number" ? r.exitCode : "모름"} - 연결·권한·명령을 확인하세요`);
      return null;
    };
    const execute = async (argv: string[]) => {
      beforeLaunch?.();
      const current = appliedTemplate(app, tpl.id, tpl.status === "enabled");
      if (templateHash(spec) !== current.hash) throw new OrbitError("HOLD", "못 읽음 - 템플릿이 카드와 달라요");
      const r = await invoke(app, spec.program.exe, argv, env, dir);
      const problem = problemOf(r);
      // The run already happened: an ESTOP or card change arriving now still carries what it revealed (Codex delta5).
      const outcome = problem ? runOutcomeOf(problem) : "ran";
      try { beforeLaunch?.(); appliedTemplate(app, tpl.id, tpl.status === "enabled"); }
      catch (e) { throw outcome ? tagRun(e, outcome) : e; }
      if (problem) throw problem;
      checked(r, spec.cli);
      return r.stdout;
    };
    const stdout = await execute(args);
    progress?.response();
    let events: ReturnType<typeof parseOutput>;
    try {
      if (spec.cli === "aws" && spec.args[1] === "get-log-events") {
        const first = parseOutputPage(spec, stdout);
        // AWS always returns forward tokens. A single terminal probe must repeat
        // the requested token; a changed token is still a partial window (HOLD).
        const last = await execute([...args, "--next-token", first.next!]);
        events = [...first.events, ...parseOutput(spec, last, first.next)];
        if (Buffer.byteLength(stdout) + Buffer.byteLength(last) > 256 * 1024 || events.length > 1000) throw new OrbitError("HOLD", "못 읽음 - 페이지 출력·이벤트 상한 초과");
      } else events = parseOutput(spec, stdout);
    }
    catch (e) {
      if (e instanceof TemplateReadError) throw e;
      const parseError = new TemplateReadError("parse", e instanceof OrbitError ? e.message : "못 읽음 - JSON 응답 해석 실패");
      // 둘째 페이지 직전의 입장 검사 거절(모두 멈춤 등)은 코드를 옮겨 둔다 - 읽기가 '멈춤'으로 나뉘게(ORB-259, Codex r1).
      if (e instanceof OrbitError && typeof e.detail.admission === "string") parseError.detail.admission = e.detail.admission;
      // Keep what a later page's run revealed (a login failure that met an ESTOP) - as a bare parse failure it would read "ran" (Codex delta6).
      const revealed = runOutcomeOf(e);
      throw revealed ? tagRun(parseError, revealed) : parseError;
    }
    if (progress) await progress.parsed(events);
    // Credentials must never appear in ids, timestamps, parser errors or event metadata either.
    return events.map(e => {
      let text: string;
      try { text = safeLog(e.text, credentials.values, onDisplay); }
      catch { throw new TemplateReadError("sample", "가린 샘플을 안전하게 만들지 못했어요"); }
      if (credentials.values.some(v => v.length >= 4 && text.includes(v))) throw new TemplateReadError("sample", "가린 뒤에도 비밀 값이 남아 샘플을 보여 줄 수 없어요");
      return { id: createHash("sha256").update(e.id).digest("hex"), text, at: e.at || app.now().toISOString() };
    });
  } finally { await rm(dir, { recursive: true, force: true }); }
}
