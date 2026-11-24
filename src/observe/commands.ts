import { OrbitError } from "../core/errors.ts";
import { homedir } from "node:os";
import { resolve } from "node:path";
import type { Connection, ReadCommand } from "./types.ts";

/** field 는 화면 칸 이름(고정 글자)만 받는다 — 입력 값은 오류에 싣지 않는다(ORB-182). */
export const bad = (field?: string): never => { throw new OrbitError("BAD_INPUT", `모니터링 설정 또는 명령의 모양이 허용 목록과 맞지 않아요${field ? ` - 「${field}」 칸을 확인하세요` : ""}`); };
export function word(v: unknown, pattern = /^[A-Za-z0-9][A-Za-z0-9_.@:-]{0,199}$/, field?: string): string {
  if (typeof v !== "string" || !pattern.test(v)) return bad(field);
  return v;
}
export function integer(v: unknown, min: number, max: number, field?: string): number {
  if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) return bad(field);
  return v;
}
export function obj(v: unknown): Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return bad();
  return v as Record<string, unknown>;
}
export function only(o: Record<string, unknown>, keys: string[]): void {
  if (Object.keys(o).some((k) => !keys.includes(k))) bad();
}
export const iso = (v: unknown): string => {
  if (typeof v !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(v) || !Number.isFinite(Date.parse(v))) return bad();
  return v;
};
/** systemd 날짜 문법으로 바꾸되 밀리초 경계를 보존한다. 겹친 줄은 seen 이 거른다. */
const journalSince = (v: unknown): string => `${iso(v).replace("T", " ").replace(/Z$/, "")} UTC`;
const path = (v: unknown): string => word(v, /^\/[A-Za-z0-9_./-]{1,399}$/, "서버 파일 절대 경로");
/** AI can name a fixed operation, never a shell program or flags. All remote words are quoted, including constants. */
const READ_KEYS: Record<string, string[]> = { journalctl: ["service", "since"], "docker-logs": ["container", "since"], tail: ["path", "lines"], "systemctl-status": ["service"], df: [], free: [], uptime: [], "docker-ps": [], ps: [], "cpu-stat": [], "memory-info": [], "disk-usage": [] };
/** Brain proposal objects retain only known fields; command validation still follows. */
export function readProposal(input: unknown): Record<string, unknown> {
  const c = obj(input);
  if (typeof c.kind !== "string" || !Object.hasOwn(READ_KEYS, c.kind)) return bad();
  // Periodic numeric reads have a numeric-only retention path; diagnosis must not retain their raw output.
  if (["cpu-stat", "memory-info", "disk-usage"].includes(c.kind)) return bad();
  return Object.fromEntries(["kind", ...READ_KEYS[c.kind]!].filter(k => Object.hasOwn(c, k)).map(k => [k, c[k]]));
}
export function readWords(input: unknown, logsOnly = false): string[] {
  const c = obj(input);
  const k = c.kind;
  const keys = READ_KEYS;
  if (typeof k !== "string" || !Object.hasOwn(keys, k) || (logsOnly && !["journalctl", "docker-logs", "tail"].includes(k))) return bad(); // OBSERVE_ALLOWLIST
  only(c, ["kind", ...(keys[k] ?? [])]);
  switch (k) {
    case "journalctl":
      return ["journalctl", "--no-pager", "--output=json", "--all",
        "--utc", "-u", word(c.service, undefined, "서비스 이름"), "--since", journalSince(c.since)];
    case "docker-logs":
      return ["docker", "logs", "--timestamps", "--since",
        iso(c.since), word(c.container, undefined, "컨테이너 이름")];
    case "tail": return ["tail", "-n", String(integer(c.lines, 1, 1000, "읽을 줄 수")), "--", path(c.path)];
    case "systemctl-status": return ["systemctl", "--no-pager", "status", "--", word(c.service, undefined, "서비스 이름")];
    case "df": return ["df", "-h"];
    case "cpu-stat": return ["cat", "/proc/stat"];
    case "memory-info": return ["cat", "/proc/meminfo"];
    case "disk-usage": return ["df", "-P"];
    case "free": return ["free", "-m"];
    case "uptime": return ["uptime"];
    case "docker-ps": return ["docker", "ps", "--no-trunc"];
    case "ps": return ["ps", "-eo", "pid,ppid,comm,pcpu,pmem"];
  }
  return bad();
}
/**
 * 진단 ps 결과에서 리눅스 커널 스레드(kthreadd 와 그 자식 = PPID 2)를 뺀다(ORB-164).
 * 명령(서버 관문 허용표)은 그대로 두고, 결과 50줄 상한 안에 사용자 프로세스가 보이게 한다.
 * kthreadd 줄이 없으면(리눅스가 아닌 서버 등) 손대지 않는다. 뺀 줄 수는 첫 줄에 적는다.
 */
export function withoutKernelThreads(output: string): string {
  const lines = output.split(/\r?\n/);
  const row = (line: string) => /^\s*(\d+)\s+(\d+)\s+(\S+)/.exec(line);
  if (!lines.some((line) => { const m = row(line); return m?.[1] === "2" && m[3] === "kthreadd"; })) return output; // GUARD:orb164-kthreadd
  const kept = lines.filter((line) => { const m = row(line); return !m || (m[1] !== "2" && m[2] !== "2"); });
  return [`(커널 스레드 ${lines.length - kept.length}줄은 뺐어요)`, ...kept].join("\n"); // GUARD:orb164-note
}
export const quote = (s: string): string => `'${s.replace(/'/g, `'"'"'`)}'`;
export const remote = (words: string[]): string => words.map(quote).join(" ");
export function parseConnection(input: unknown): Connection {
  const c = obj(input);
  if (c.kind === "cli-template") {
    only(c, ["kind", "cloud", "auth"]);
    const a = obj(c.auth); only(a, ["kind"]);
    if (!["aws", "azure", "gcp", "ncp", "nhn"].includes(String(c.cloud)) || !["keys", "cli-login"].includes(String(a.kind))) return bad();
    if (a.kind === "keys" && c.cloud !== "aws") throw new OrbitError("HOLD", "이 클라우드는 CLI 자체 로그인만 지원해요");
    return c as unknown as Connection;
  }
  if (c.kind === "ssh") {
    only(c, ["kind", "target", "log", "sshPath", "sudo"]);
    const sshPath = c.sshPath === undefined || c.sshPath === "" ? undefined : word(c.sshPath, /^(?:[A-Za-z]:[\\/]|\/)[A-Za-z0-9_. /\\:-]{1,390}$/, "SSH 실행 파일");
    if (c.sudo !== undefined && typeof c.sudo !== "boolean") return bad();
    const t = obj(c.target);
    readWords(c.log, true);
    let target: Extract<Connection, { kind: "ssh" }>["target"];
    if (t.alias !== undefined) { only(t, ["alias"]); target = { alias: word(t.alias, undefined, "Host 별칭") }; }
    else {
      only(t, ["host", "port", "user", "auth"]);
      let a = obj(t.auth);
      // Validate paths as data passed to -i, never to a shell. A leading option is forbidden.
      if (a.kind === "agent" || a.kind === "password") { only(a, ["kind"]); }
      else if (a.kind === "key-file") {
        only(a, ["kind", "path", "passphrase"]);
        const homePath = typeof a.path === "string" && /^~\/[A-Za-z0-9_. /-]{1,390}$/.test(a.path);
        const path = word(homePath ? resolve(homedir(), String(a.path).slice(2)) : a.path,
          /^(?:[A-Za-z]:[\\/]|\/)[A-Za-z0-9_. /\\:-]{1,390}$/, "키 파일 절대 경로");
        if (typeof a.passphrase !== "boolean") bad();
        a = { ...a, path };
      } else if (a.kind === "key-content") { only(a, ["kind", "passphrase"]); if (typeof a.passphrase !== "boolean") bad(); }
      else return bad();
      target = { host: word(t.host, /^[A-Za-z0-9][A-Za-z0-9.:-]{0,252}$/, "서버 주소"), port: integer(t.port, 1, 65535, "포트"), user: word(t.user, /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/, "사용자 이름"), auth: a as unknown as import("./types.ts").SshAuth };
    }
    return { kind: "ssh", ...(sshPath ? { sshPath } : {}), sudo: c.sudo === true, target, log: c.log as ReadCommand as Extract<Connection, { kind: "ssh" }>["log"] };
  }
  if (c.kind === "cloudwatch") {
    only(c, ["kind", "region", "group", "pattern", "auth"]);
    const a = obj(c.auth);
    if (a.kind === "profile") { only(a, ["kind", "name"]); word(a.name, undefined, "프로필 이름"); }
    else if (a.kind === "keys" || a.kind === "default") only(a, ["kind"]);
    else return bad();
    const pattern = c.pattern ?? "";
    if (typeof pattern !== "string" || pattern.length > 1000 || /[\u0000-\u001f]/.test(pattern)) return bad("필터 패턴");
    return { kind: "cloudwatch", region: word(c.region, /^[a-z]{2}(?:-[a-z]+)+-\d$/, "AWS 리전"), group: word(c.group, /^[A-Za-z0-9_/.#-]{1,512}$/, "로그 그룹"), pattern, auth: a as unknown as Extract<Connection, { kind: "cloudwatch" }>["auth"] };
  }
  throw new OrbitError("HOLD", "모르는 모니터링 소스 종류");
}
export function sourceLabel(c: Connection): string {
  switch (c.kind) {
    case "cloudwatch": return `CloudWatch ${c.group}`;
    case "ssh": return `ssh ${"alias" in c.target ? c.target.alias : c.target.host}`;
    case "cli-template": return `${c.cloud} - 명령 템플릿`;
    default: throw new OrbitError("HOLD", "모르는 소스 종류");
  }
}
export function actionWords(kind: unknown, target: unknown): string[] {
  const t = word(target, undefined, "대상 서비스·컨테이너");
  if (kind === "systemctl-restart") return ["systemctl", "restart", "--", t];
  if (kind === "docker-restart") return ["docker", "restart", "--", t];
  return bad();
}
