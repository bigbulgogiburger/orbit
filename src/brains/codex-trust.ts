// Codex trust 관측은 알림일 뿐이다. 설정·실행 결과를 바꾸지 않는다.
import { readFileSync, statSync } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, posix, resolve, win32 } from "node:path";
import type { App } from "../core/app.ts";
import { audit } from "../core/audit.ts";
import { notify } from "../notify/notify.ts";
import { getRun, touchRun } from "../org/runs.ts";
import { outputMasker, secretValues } from "../runner/secrets.ts";

const MAX_CONFIG = 4 * 1024 * 1024;
type Parsed = { projects: Map<string, string>; remainder: string[] };
type Snapshot = { file: string; projects: Map<string, string> | null; remainder?: string[]; problem?: string };
function pathKey(p: string): string | null {
  const windows = process.platform === "win32";
  if (windows) p = p.replace(/^\\\\\?\\UNC\\/i, "\\\\").replace(/^\\\\\?\\/, "");
  if (windows ? !/^[a-z]:[\\/]|^[\\/]{2}[^\\/]+[\\/][^\\/]+(?:[\\/]|$)/i.test(p) : !p.startsWith("/")) return null;
  const flavor = windows ? win32 : posix;
  let key = flavor.normalize(p);
  if (key.endsWith(flavor.sep) && key !== flavor.parse(key).root) key = key.slice(0, -1);
  return windows ? key.toLowerCase() : key;
}
const clean = (s: string): string => s.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ");
const unknown = (file: string, problem: string): Snapshot => ({ file, projects: null, problem });

// Codex 0.162.1 utils/home-dir: 빈 값은 기본 홈, 상대 값은 자식의 현재 폴더 기준.
function configFile(env: NodeJS.ProcessEnv, cwd: string): string {
  const home = (process.platform === "win32" ? env.USERPROFILE : env.HOME) || homedir();
  return join(env.CODEX_HOME ? resolve(cwd, env.CODEX_HOME) : join(home, ".codex"), "config.toml");
}

/** 주석·문자열 안의 가짜 표는 건너뛴다. TOML 값이나 일반 설정은 해석하지 않는다. */
function* configLines(text: string): Generator<string> {
  let line = "", quote = "", triple = false, depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quote !== "") {
      if (c === "\\" && quote === '"') { line += c + (text[++i] ?? ""); continue; }
      if (triple) {
        line += c;
        if (text.slice(i, i + 3) === quote.repeat(3)) { line += quote.repeat(2); i += 2; quote = ""; triple = false; }
      } else {
        line += c;
        if (c === quote) quote = "";
        else if (c === "\n") throw new Error("설정 문자열 모양을 확인 못 함");
      }
      continue;
    }
    if (c === "#") { while (i < text.length && text[i] !== "\n") i++; i--; continue; }
    if (c === "'" || c === '"') {
      quote = c; triple = text.slice(i, i + 3) === c.repeat(3);
      if (triple) { line += c.repeat(3); i += 2; } else line += c;
    } else if (c === "\n" && depth === 0) { yield line.trim(); line = ""; }
    else { line += c; if (c === "[" || c === "{") depth++; if (c === "]" || c === "}") depth--; }
    if (depth < 0) throw new Error("설정 줄 모양을 확인 못 함");
  }
  if (quote !== "" || depth !== 0) throw new Error("설정 줄이 끝나지 않음");
  yield line.trim();
}

function stringValue(s: string, path = false): string | null {
  if (/^'[^'\u0000-\u0008\u000a-\u001f\u007f]*'$/.test(s)) return s.slice(1, -1);
  if (!/^"(?:[^"\\\u0000-\u0008\u000a-\u001f\u007f]|\\["\\])*"$/.test(s) || (!path && s.includes("\\"))) return null;
  return s.slice(1, -1).replace(/\\(["\\])/g, "$1");
}

/** 표준 절대 경로 표·trust 줄만 알아본다. 그 밖의 글은 모두 전후 비교에 남긴다. */
function scan(text: string): Parsed {
  const projects = new Map<string, string>(), remainder: string[] = [];
  let current: string | null = null, header = -1;
  try {
    for (const line of configLines(text)) {
      if (line === "") continue;
      if (line.startsWith("[")) {
        const h = line.includes("\n") ? null : /^\[projects\.('[^']*'|"(?:\\.|[^"\\])*")\]$/.exec(line);
        current = h === null ? null : pathKey(stringValue(h[1]!, true) ?? "");
        header = remainder.length;
      } else if (current !== null && !projects.has(current)) {
        const v = /^trust_level\s*=\s*('[^']*'|"(?:\\.|[^"\\])*")$/.exec(line);
        const value = v === null ? null : stringValue(v[1]!);
        if (value !== null) { projects.set(current, value); remainder[header] = ""; continue; }
      }
      remainder.push(line);
    }
  } catch { remainder.push(text); } // 줄 경계도 모르면 원문 전체를 남긴다.
  return { projects, remainder: remainder.filter(Boolean) };
}

/** doctor용 동기 스캔. 설정 안의 경로에 realpath는 호출하지 않는다. */
export const codexTrustProjects = (text: string): Map<string, string> => scan(text).projects;

export function codexTrustSnapshot(env: NodeJS.ProcessEnv, cwd = process.cwd()): Snapshot {
  const file = configFile(env, cwd);
  try {
    if (statSync(file).size > MAX_CONFIG) return unknown(file, "설정이 4MiB 상한을 넘음");
    const text = readFileSync(file, "utf8");
    return Buffer.byteLength(text) > MAX_CONFIG ? unknown(file, "설정이 4MiB 상한을 넘음") : { file, ...scan(text) };
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT" ? { file, projects: new Map() } : unknown(file, "설정 읽기 실패");
  }
}

/** cwd와 본 저장소만 한 번씩 비동기로 정규화한다. git이나 훅은 실행하지 않는다. */
async function trustTargets(cwd: string): Promise<Set<string>> {
  const paths = new Set([resolve(cwd)]);
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    try {
      const dot = join(dir, ".git");
      if ((await stat(dot)).isDirectory()) { paths.add(dir); break; }
      const gitdir = /^gitdir: (.+)\r?\n?$/.exec(await readFile(dot, "utf8"));
      if (gitdir === null) throw new Error("gitdir 확인 실패");
      const gd = resolve(dir, gitdir[1]!.trim());
      paths.add(dirname(resolve(gd, (await readFile(join(gd, "commondir"), "utf8")).trim()))); break;
    } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
    if (dirname(dir) === dir) break;
  }
  const targets = new Set<string>();
  for (const p of paths) {
    targets.add(pathKey(p)!); // 실행 대상은 resolve를 거친 절대 경로다.
    try { targets.add(pathKey(await realpath(p))!); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
  }
  return targets;
}

async function targetSnapshot(file: string): Promise<Snapshot> {
  try {
    if ((await stat(file)).size > MAX_CONFIG) return unknown(file, "설정이 4MiB 상한을 넘음");
    const text = await readFile(file, "utf8");
    return Buffer.byteLength(text) > MAX_CONFIG ? unknown(file, "설정이 4MiB 상한을 넘음") : { file, ...scan(text) };
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT" ? { file, projects: new Map() } : unknown(file, "설정 읽기 실패");
  }
}

function noticeFor(before: Snapshot, after: Snapshot, targets: ReadonlySet<string>): string | null {
  if (before.projects === null || after.projects === null || JSON.stringify(before.remainder ?? []) !== JSON.stringify(after.remainder ?? []))
    return `Codex 저장소 신뢰 전후 비교를 확인하지 못했어요. ${before.problem ?? after.problem ?? "설정 파일에서 Orbit이 알아보지 못한 부분이 바뀌었어요"}: ${clean(after.file)}. 사용자 설정은 자동 수정하지 않아요.`;
  const paths = [...targets].filter((p) => before.projects!.get(p) !== after.projects!.get(p));
  if (paths.length === 0) return null;
  return `Codex 실행 중 모니터링: 이 실행이 쓰는 저장소의 trust 항목 ${paths.length}개가 생기거나 바뀌거나 지워졌어요. 같은 때 다른 실행이 있었다면 누가 바꿨는지는 알 수 없어요. ${paths.map(clean).join(" · ")} (${clean(after.file)}). 앞으로 대화형 Codex의 저장소 신뢰 판단과 프로젝트 설정 읽기가 달라질 수 있어요. 항목은 사용자가 관리해요. Orbit은 자동으로 고치지 않아요.`;
}

export async function codexTrustNotice(before: Snapshot, after: Snapshot, cwd: string): Promise<string | null> {
  return noticeFor(before, after, await trustTargets(cwd));
}

function observationFailed(): void {
  try { process.stderr.write("[orbit] Codex 저장소 신뢰 모니터링·알림을 기록하지 못했어요 - 실행 결과는 유지해요.\n"); } catch { /* 로그 실패도 실행에 영향을 주지 않는다. */ }
}

async function observe(callback: (notice: string) => unknown, notice: string): Promise<void> {
  await Promise.resolve().then(() => callback(notice)).catch(observationFailed);
}

/** 로컬 실행의 관측 전체를 격리한다. 원래 반환 값과 실행 예외는 그대로 전달한다. */
export async function watchCodexTrust<T>(env: NodeJS.ProcessEnv, cwd: string, execute: () => Promise<T>, observed: (notice: string) => unknown): Promise<T> {
  let before: Snapshot | undefined, file = "설정 위치 미확인", targets: Set<string> | undefined;
  try {
    file = configFile(env, cwd);
    targets = await trustTargets(cwd);
    before = await targetSnapshot(file);
  } catch { /* 준비 실패는 실행 뒤 확인 못 함으로 알린다. */ }
  try { return await execute(); }
  finally {
    try {
      const notice = before !== undefined && targets !== undefined
        ? noticeFor(before, await targetSnapshot(file), targets)
        : `Codex 저장소 신뢰 전후 비교를 확인하지 못했어요. 대상 경로나 설정 위치를 찾지 못했어요: ${clean(file)}. 사용자 설정은 자동 수정하지 않아요.`;
      if (notice !== null) await observe(observed, outputMasker(secretValues(env))(notice).slice(0, 3500));
    } catch { observationFailed(); }
  }
}

export function recordCodexTrust(app: App, notice: string, runId?: string): void {
  const r = runId === undefined ? null : getRun(app, runId);
  if (r !== null) touchRun(app, r.id, { refs: { codexTrustNotice: notice } });
  audit(app, "orbit", "codex.trust.observed", runId ?? "codex", { notice });
  notify(app, { kind: "codex.trust", severity: "warn", projectId: r?.projectId, title: "Codex 저장소 신뢰 설정 확인", body: notice, ref: r?.workItemId ? `#/work/${r.workItemId}` : "#/brains" });
}

export function orbitTrustPaths(snapshot: Snapshot, orbitHome: string): string[] | null {
  if (snapshot.projects === null) return null;
  const worktrees = pathKey(resolve(orbitHome, "worktrees"))!;
  return [...snapshot.projects].filter(([p, level]) => level === "trusted" && (/[\\/]orbit-(?:uat\d[^\\/]*|review-[^\\/]+|skill-[^\\/]+|roprobe-[^\\/]+)(?:[\\/]|$)/i.test(p) || p.startsWith(worktrees + (process.platform === "win32" ? "\\" : "/")))).map(([p]) => clean(p));
}
