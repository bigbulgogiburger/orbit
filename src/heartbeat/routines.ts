// 정기 점검(루틴) - 의존성(deps)·비밀(secrets)·문서(docs)는 git 객체·작업 트리를 읽기만 한다(코드 실행·네트워크 없음).
// custom 만 코드를 돈다: 내가 고정한 정책(orbit policy pin)의 명령 이름만 받고(임의 셸 금지), 무인 실행 조건을 따른다.
// 놓친 실행을 몰아서 돌리지 않는다 - 다음 시각은 늘 "지금 뒤"로 다시 잡는다.
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { lstat, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, newId } from "../core/app.ts";
import { audit } from "../core/audit.ts";
import { all, jsonCol, one, run } from "../core/db.ts";
import { OrbitError, idOf, oneOfValue, text } from "../core/errors.ts";
import { cleanupWork, runForApp } from "../core/drain.ts";
import { registeredSecretValues } from "../core/hooks.ts";
import { getAgent } from "../org/agents.ts";
import { type Project, getProject } from "../org/projects.ts";
import { blobOid, resolveCommit, tryGit as tryGitSync, tryGitAsync } from "../runner/git.ts";
import { removeLinks } from "../runner/links.ts";
import { parsePolicy, pinPath } from "../runner/policy.ts";
import { runCommand } from "../runner/proc.ts";
import { childEnv, maskSecrets, maskTruncatedOutput, outputMasker, secretValues } from "../runner/secrets.ts";
import { nextRun, parseCron } from "./cron.ts";
import { ensureHeartbeat } from "./store.ts";

export const ROUTINE_KINDS = ["deps", "secrets", "docs", "custom"] as const;
export type RoutineKind = (typeof ROUTINE_KINDS)[number];
export const ROUTINE_LABEL: Readonly<Record<RoutineKind, string>> = { deps: "의존성", secrets: "비밀 스캔", docs: "문서", custom: "정책 명령" };

export type RoutineResult = { outcome: string; summary: string; problems: string[]; at: string };
export type Routine = {
  id: string;
  projectId: string;
  agentId: string | null;
  kind: RoutineKind;
  schedule: string;
  /** 앞 실행이 아직 대기 중일 때 새 시각이 오면 합친다(coalesced+1). 끄면 새 시각을 "겹침"으로 건너뛴다. 어느 쪽도 두 번 돌지 않는다. */
  coalesce: boolean;
  command: string | null;
  enabled: boolean;
  lastAt: string | null;
  nextAt: string | null;
  lastResult: RoutineResult | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
};

const sv = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const toRoutine = (r: Record<string, unknown>): Routine => ({
  id: String(r.id),
  projectId: String(r.project_id),
  agentId: sv(r.agent_id),
  kind: String(r.kind) as RoutineKind,
  schedule: String(r.schedule),
  coalesce: Number(r.coalesce_on) === 1,
  command: sv(r.command),
  enabled: Number(r.enabled) === 1,
  lastAt: sv(r.last_at),
  nextAt: sv(r.next_at),
  lastResult: jsonCol<RoutineResult | null>(r.last_result, null),
  createdBy: String(r.created_by),
  createdAt: String(r.created_at),
  updatedAt: String(r.updated_at),
});

export function getRoutine(app: App, id: string): Routine {
  ensureHeartbeat(app);
  const r = one<Record<string, unknown>>(app.db, "SELECT * FROM routines WHERE id = ?", id);
  if (r === undefined) throw new OrbitError("NOT_FOUND", `정기 점검이 없어요: ${id}`);
  return toRoutine(r);
}

export function listRoutines(app: App, f: { projectId?: string } = {}): Routine[] {
  ensureHeartbeat(app);
  return (
    f.projectId === undefined
      ? all<Record<string, unknown>>(app.db, "SELECT * FROM routines ORDER BY created_at LIMIT 500")
      : all<Record<string, unknown>>(app.db, "SELECT * FROM routines WHERE project_id = ? ORDER BY created_at LIMIT 500", f.projectId)
  ).map(toRoutine);
}

/** 시각이 된(다음 시각 ≤ now) 켜진 점검. */
export function dueRoutines(app: App, projectId: string, now: Date): Routine[] {
  ensureHeartbeat(app);
  return all<Record<string, unknown>>(app.db, "SELECT * FROM routines WHERE project_id = ? AND enabled = 1 AND next_at IS NOT NULL AND next_at <= ? ORDER BY next_at", projectId, now.toISOString()).map(toRoutine);
}

/** 놓친 시각은 버리고 now 뒤의 첫 시각으로 옮긴다. */
export function advanceRoutine(app: App, r: Routine, now: Date): string | null {
  const next = nextRun(parseCron(r.schedule), now);
  const iso = next === null ? null : next.toISOString();
  run(app.db, "UPDATE routines SET next_at = ? WHERE id = ?", iso, r.id);
  return iso;
}

export function recordRoutineResult(app: App, id: string, res: RoutineResult): void {
  run(app.db, "UPDATE routines SET last_at = ?, last_result = ? WHERE id = ?", res.at, JSON.stringify(res), id);
}

const CMD_NAME = /^[a-z][a-z0-9-]{0,31}$/;

/** 이 프로젝트 저장소들의 고정 정책(pins/<루트>.json)에 있는 명령 이름. base 정책(저장소가 바꿀 수 있는 것)은 보지 않는다. */
export function pinnedCommands(app: App, p: Project): string[] {
  const out = new Set<string>();
  for (const r of p.repos) {
    const f = pinPath(app.home, r.rootCommit);
    if (!existsSync(f)) continue;
    try {
      for (const c of parsePolicy(readFileSync(f, "utf8")).commands) out.add(c.name);
    } catch {
      /* 틀린 고정 정책은 명령을 주지 않는다 */
    }
  }
  return [...out].sort();
}

function scheduleOf(app: App, v: unknown): { text: string; next: string } {
  const c = parseCron(v);
  const next = nextRun(c, app.now());
  if (next === null) throw new OrbitError("BAD_INPUT", `일정(cron) 이 5년 안에 한 번도 오지 않아요: ${c.text}`);
  return { text: c.text, next: next.toISOString() };
}

function commandFor(app: App, p: Project, kind: RoutineKind, v: unknown): string | null {
  if (kind !== "custom") {
    if (v !== undefined && v !== null && v !== "") throw new OrbitError("BAD_INPUT", "명령 이름은 custom 점검에만 줘요");
    return null;
  }
  const name = text(v, "명령 이름", { max: 32 });
  if (!CMD_NAME.test(name)) throw new OrbitError("BAD_INPUT", "명령 이름은 고정 정책의 commands[].name 모양이에요. 소문자와 숫자, - 만 써요");
  if (!pinnedCommands(app, p).includes(name)) throw new OrbitError("BAD_INPUT", `고정한 정책에 없는 명령이에요: ${name}. 'orbit policy pin' 으로 고정한 정책의 명령만 쓸 수 있어요. 아무 셸 명령이나 돌리지 않아요`);
  return name;
}

const boolOf = (v: unknown, what: string, def: boolean): boolean => {
  if (v === undefined) return def;
  if (typeof v !== "boolean") throw new OrbitError("BAD_INPUT", `${what}: true·false 로 적어 주세요`);
  return v;
};

export type RoutineInput = { projectId: unknown; agentId?: unknown; kind: unknown; schedule: unknown; coalesce?: unknown; command?: unknown; enabled?: unknown };

export function createRoutine(app: App, input: RoutineInput, actor: string): Routine {
  ensureHeartbeat(app);
  const p = getProject(app, idOf(input.projectId, "프로젝트"));
  const kind = oneOfValue(input.kind, ROUTINE_KINDS, "점검 종류");
  const sched = scheduleOf(app, input.schedule);
  const command = commandFor(app, p, kind, input.command);
  const agentId = input.agentId === undefined || input.agentId === null || input.agentId === "" ? null : idOf(input.agentId, "에이전트");
  if (agentId !== null && getAgent(app, agentId).projectId !== p.id) throw new OrbitError("BAD_INPUT", "그 프로젝트의 에이전트가 아니에요");
  const coalesce = boolOf(input.coalesce, "합치기", true);
  const enabled = boolOf(input.enabled, "켜기", true);
  const id = newId("rtn", app.now());
  const at = app.now().toISOString();
  run(
    app.db,
    `INSERT INTO routines (id, project_id, agent_id, kind, schedule, coalesce_on, command, enabled, next_at, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, p.id, agentId, kind, sched.text, coalesce ? 1 : 0, command, enabled ? 1 : 0, enabled ? sched.next : null, actor, at, at,
  );
  audit(app, actor, "routine.create", id, { projectId: p.id, kind, schedule: sched.text, command });
  app.bus.emit("routine", { id, projectId: p.id });
  return getRoutine(app, id);
}

/** 켜고 끄기·일정·합치기·명령을 고친다. 다시 켜거나 일정을 바꾸면 다음 시각을 지금 뒤로 새로 잡는다(놓친 것을 몰아 돌리지 않게). */
export function updateRoutine(app: App, id: string, patch: Record<string, unknown>, actor: string): Routine {
  const cur = getRoutine(app, id);
  const p = getProject(app, cur.projectId);
  const enabled = boolOf(patch.enabled, "켜기", cur.enabled);
  const coalesce = boolOf(patch.coalesce, "합치기", cur.coalesce);
  const sched = patch.schedule === undefined ? null : scheduleOf(app, patch.schedule);
  const command = patch.command === undefined ? cur.command : commandFor(app, p, cur.kind, patch.command);
  const schedule = sched?.text ?? cur.schedule;
  const nextAt = !enabled ? null : sched !== null || !cur.enabled ? scheduleOf(app, schedule).next : cur.nextAt;
  run(
    app.db,
    "UPDATE routines SET enabled = ?, coalesce_on = ?, schedule = ?, command = ?, next_at = ?, updated_at = ? WHERE id = ?",
    enabled ? 1 : 0, coalesce ? 1 : 0, schedule, command, nextAt, app.now().toISOString(), id,
  );
  audit(app, actor, "routine.update", id, { fields: Object.keys(patch) });
  app.bus.emit("routine", { id, projectId: cur.projectId });
  return getRoutine(app, id);
}

// ── 점검 실행 ──

export type CheckOut = { outcome: string; summary: string; problems: string[]; details: string[] };

// 점검은 데몬이 돌린다 - 이력 훑기(log -- 파일)·파일 목록·파일 읽기는 비동기로(#55).
const commitTime = async (repo: string, commit: string, file: string | null): Promise<number | null> => {
  const r = await tryGitAsync(repo, ["log", "-1", "--format=%ct", commit, ...(file === null ? [] : ["--", file])]);
  const n = Number(r.stdout.trim());
  return r.status === 0 && r.stdout.trim() !== "" && Number.isFinite(n) ? n : null;
};

const LOCK_FILES = ["package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock", "bun.lockb", "bun.lock"];

/** 의존성: package.json·잠금 파일이 있는가, 잠금 파일이 package.json 보다 오래됐는가(마지막 수정 커밋 시각). 네트워크 없음. */
export async function depsCheck(repo: string, commit: string): Promise<CheckOut> {
  if (blobOid(repo, commit, "package.json") === null) return { outcome: "ok", summary: "package.json 이 없어 볼 것이 없어요", problems: [], details: [] };
  const locks = LOCK_FILES.filter((f) => blobOid(repo, commit, f) !== null);
  if (locks.length === 0) return { outcome: "problems", summary: "잠금 파일이 없어요", problems: ["잠금 파일(package-lock.json 등)이 없어요 - 설치 결과가 PC 마다 달라질 수 있어요"], details: [] };
  const pkg = await commitTime(repo, commit, "package.json");
  const lock = Math.max(...(await Promise.all(locks.map(async (f) => (await commitTime(repo, commit, f)) ?? 0))));
  const problems = pkg !== null && lock < pkg ? [`잠금 파일(${locks.join(", ")})이 package.json 보다 오래됐어요 - 의존성을 바꾼 뒤 잠금 파일을 다시 만들지 않았을 수 있어요`] : [];
  return { outcome: problems.length > 0 ? "problems" : "ok", summary: problems.length > 0 ? "잠금 파일이 낡았어요" : `잠금 파일 ${locks.join(", ")} 이 맞아요`, problems, details: [] };
}

const SCAN_FILES = 5000;
const SCAN_FILE_BYTES = 512 * 1024;
const SCAN_TOTAL_BYTES = 32 * 1024 * 1024;

/** 비밀 스캔: 작업 트리의 추적 파일에서 토큰 모양 글을 찾는다. 값은 남기지 않고 파일 이름만. 링크는 따라가지 않는다. */
export async function secretsCheck(repo: string, secretVals: readonly string[] = []): Promise<CheckOut> {
  const mask = outputMasker(secretVals);
  const ls = await tryGitAsync(repo, ["ls-files", "-z"]);
  if (ls.status !== 0) return { outcome: "error", summary: "추적 파일 목록을 읽지 못했어요", problems: [], details: [mask(ls.stderr).slice(0, 200)] };
  const names = ls.stdout.split("\0").filter((n) => n !== "");
  const hits: string[] = [];
  let bytes = 0;
  let scanned = 0;
  let cut = names.length > SCAN_FILES;
  for (const name of names.slice(0, SCAN_FILES)) {
    const abs = join(repo, name);
    let st;
    try {
      st = await lstat(abs);
    } catch {
      continue;
    }
    if (!st.isFile() || st.size > SCAN_FILE_BYTES) continue;
    if (bytes + st.size > SCAN_TOTAL_BYTES) {
      cut = true;
      break;
    }
    bytes += st.size;
    let body: string;
    try {
      body = await readFile(abs, "utf8");
    } catch {
      continue;
    }
    scanned++;
    if (body.includes("\0")) continue;
    // 파일 이름 자체가 토큰 모양일 수 있다 - 이름도 가려서 적는다(알림·일감·기록으로 나간다).
    if (maskSecrets(body, []) !== body) hits.push(mask(name));
  }
  const problems = hits.length > 0 ? [`비밀 모양 글이 든 추적 파일 ${hits.length}개: ${hits.slice(0, 20).join(", ")}${hits.length > 20 ? " …" : ""}`] : [];
  const details = cut ? [`상한 때문에 일부만 훑었어요(파일 ${scanned}개)`] : [`파일 ${scanned}개를 훑었어요`];
  return { outcome: problems.length > 0 ? "problems" : "ok", summary: problems.length > 0 ? `비밀 모양 ${hits.length}곳` : "비밀 모양을 찾지 못했어요", problems, details };
}

const DOC_STALE_DAYS = 180;

/** 문서: README·CHANGELOG 마지막 수정 커밋이 최신 커밋보다 너무 오래 뒤처졌는가(180일). README 가 없으면 문제. */
export async function docsCheck(repo: string, commit: string): Promise<CheckOut> {
  const head = (await commitTime(repo, commit, null)) ?? 0;
  const problems: string[] = [];
  const details: string[] = [];
  const pick = (names: string[]): string | undefined => names.find((n) => blobOid(repo, commit, n) !== null);
  const readme = pick(["README.md", "README", "readme.md", "README.rst", "README.txt"]);
  if (readme === undefined) problems.push("README 가 없어요");
  for (const f of [readme, pick(["CHANGELOG.md", "CHANGELOG", "HISTORY.md"])]) {
    if (f === undefined) continue;
    const t = await commitTime(repo, commit, f);
    if (t === null) continue;
    const lag = Math.floor((head - t) / 86_400);
    details.push(`${f}: 최신 커밋보다 ${lag}일 전에 바뀜`);
    if (lag > DOC_STALE_DAYS) problems.push(`${f} 가 최신 커밋보다 ${lag}일 뒤처졌어요(${DOC_STALE_DAYS}일 넘음)`);
  }
  return { outcome: problems.length > 0 ? "problems" : "ok", summary: problems.length > 0 ? `문서 문제 ${problems.length}건` : "문서가 따라오고 있어요", problems, details };
}

/**
 * custom: 고정 정책의 명령 하나를 임시 worktree(그 커밋, 훅 끔)에서 허용 목록 환경으로 돌린다. 저장소 코드를 내 권한으로 실행한다 -
 * 부르는 쪽이 무인 실행 조건을 먼저 확인한다. 종료 코드 0 은 "명령이 0 으로 끝남" 일 뿐 검사 통과가 아니다.
 */
export async function customCheck(app: App, repo: { path: string; rootCommit: string }, commit: string, name: string): Promise<CheckOut> {
  return runForApp(app, () => customCheckWork(app, repo, commit, name));
}

async function customCheckWork(app: App, repo: { path: string; rootCommit: string }, commit: string, name: string): Promise<CheckOut> {
  const secrets = secretValues(app.env, registeredSecretValues(app));
  const mask = outputMasker(secrets);
  const f = pinPath(app.home, repo.rootCommit);
  if (!existsSync(f)) return { outcome: "no-command", summary: "고정한 정책이 없어요", problems: [`고정한 정책이 없어 명령 ${name} 을 찾지 못했어요`], details: [] };
  let cmd;
  let timeoutSec = 900;
  try {
    const pol = parsePolicy(readFileSync(f, "utf8"));
    cmd = pol.commands.find((c) => c.name === name);
    timeoutSec = pol.timeoutSec;
  } catch (e) {
    return { outcome: "no-command", summary: "고정한 정책이 틀렸어요", problems: [`고정한 정책을 읽지 못했어요: ${mask((e as Error).message).slice(0, 120)}`], details: [] };
  }
  if (cmd === undefined) return { outcome: "no-command", summary: "명령이 고정 정책에서 사라졌어요", problems: [`고정한 정책에 명령 ${name} 이 없어요`], details: [] };
  const work = mkdtempSync(join(tmpdir(), "orbit-routine-"));
  const wt = join(work, "w");
  const noHooks = join(work, "no-hooks");
  mkdirSync(noHooks);
  let added = false;
  const details: string[] = [];
  try {
    // 작업공간 쓰기는 동기로 끝내 종료 처리와 경합하지 않는다(#79 R3).
    const add = tryGitSync(repo.path, ["worktree", "add", "--detach", "--quiet", wt, commit], { configs: [`core.hooksPath=${noHooks}`] });
    // git 오류 글에는 저장소의 파일 이름이 섞인다 - 가린 뒤에 자른다(Codex r3).
    if (add.status !== 0) throw new Error(`임시 책상을 못 만들었어요: ${mask(add.stderr.trim()).slice(0, 200)}`);
    added = true;
    const r = await runCommand(cmd.run, wt, childEnv(app.env), timeoutSec, 1024 * 1024);
    const stdout = r.truncated ? maskTruncatedOutput(r.stdout, secrets) : r.stdout;
    const stderr = r.truncated ? maskTruncatedOutput(r.stderr, secrets) : r.stderr;
    const tail = mask(`${stdout}\n${stderr}${r.note === undefined ? "" : `\n[orbit] ${r.note}`}`).trim().slice(-800);
    if (!r.started) throw new Error(`명령을 시작하지 못했어요: ${tail.slice(0, 200)}`);
    const ok = r.exitCode === 0 && !r.timedOut;
    if (tail !== "") details.push(tail);
    return {
      outcome: ok ? "ok" : "problems",
      summary: ok ? `${name}: 종료 코드 0` : `${name}: ${r.timedOut ? "시간 초과" : `종료 코드 ${r.exitCode}`}`,
      problems: ok ? [] : [`명령 ${name} 이 ${r.timedOut ? "시간 안에 끝나지 않았어요" : `종료 코드 ${r.exitCode} 로 끝났어요`}`],
      details,
    };
  } finally {
    const failed = (e: unknown): void => { details.push(`정리 못 함: ${mask(String((e as Error).message ?? e)).slice(0, 300)}`); };
    let safe = false;
    try {
      const links = existsSync(wt) ? await removeLinks(wt) : { failed: [] };
      safe = links.failed.length === 0;
      if (!safe) details.push("정리 못 함: 연결을 끊지 못해 임시 폴더를 남겼어요");
    } catch (e) { failed(e); }
    if (safe) {
      if (added) {
        try { cleanupWork(() => tryGitSync(repo.path, ["worktree", "remove", "--force", wt], { configs: [`core.hooksPath=${noHooks}`] })); }
        catch (e) { failed(e); }
      }
      try {
        await rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      } catch (e) { failed(e); }
    }
    try { cleanupWork(() => tryGitSync(repo.path, ["worktree", "prune"])); }
    catch (e) { failed(e); }
  }
}

/** 점검 대상: 프로젝트의 첫 저장소, 첫 감시 브랜치의 머리. 없으면 null. */
export function routineTarget(p: Project): { repo: Project["repos"][number]; branch: string; commit: string } | null {
  for (const repo of p.repos) {
    for (const branch of p.watchBranches) {
      const commit = resolveCommit(repo.path, `refs/heads/${branch}`);
      if (commit !== null) return { repo, branch, commit };
    }
  }
  return null;
}
