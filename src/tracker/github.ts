// GitHub Issues 어댑터 - `gh` CLI 를 그대로 부른다(gh 자체 인증을 쓴다 - Orbit 은 GitHub 토큰을 다루지 않는다).
// gh 를 PATH 에서 직접 찾고, 없으면 "사용 불가". 자식 환경은 허용 목록(childEnv)이라 GH_TOKEN·GITHUB_TOKEN 같은 토큰은 넘어가지 않는다.
// 셸은 Windows 의 .cmd·.bat 일 때만 쓰고(그때는 안전 문자 인자만), 그 밖에는 셸 없이 argv 로 띄운다. 댓글 본문은 인자가 아니라 stdin 으로.
import { spawn } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { assertSafeArgs, killTree } from "../brains/stream.ts";
import { workSignal } from "../core/drain.ts";
import { childEnv } from "../runner/secrets.ts";
import type { ExtIssue, FetchOutcome } from "./types.ts";
import { githubIssueUrl, githubIssueUrlPattern } from "./web-links.ts";

/** owner/name - GitHub 이름 규칙 안(사용자·조직 39자, 저장소 100자). 셸·경로 메타문자가 끼어들 수 없다. */
export const GITHUB_REPO = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;
export const isRepo = (v: string): boolean => GITHUB_REPO.test(v) && !/\/\.{1,2}$/.test(v);

const LIST_FIELDS = "number,title,body,labels,updatedAt,url";
const VIEW_FIELDS = "number,title,body,labels,updatedAt,url,state";
export const LIST_LIMIT = 100;
const TIMEOUT_MS = 60_000;
const MAX_OUT = 16 * 1024 * 1024;

/** gh 가 자기 설정·열쇠고리를 찾는 데 필요한 이름(비밀 아님). 토큰 이름(GH_TOKEN 등)은 넣지 않는다. */
const GH_EXTRA_ENV = ["XDG_CONFIG_HOME", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"] as const;

export function ghEnv(parent: NodeJS.ProcessEnv): Record<string, string> {
  const env = childEnv(parent);
  delete env.ORBIT_CHECK; // 검사 자식 표식 - gh 는 검사가 아니다
  for (const k of GH_EXTRA_ENV) {
    const v = parent[k];
    if (v !== undefined && v !== "") env[k] = v;
  }
  env.GH_PROMPT_DISABLED = "1";
  env.GH_NO_UPDATE_NOTIFIER = "1";
  env.GH_NO_EXTENSION_UPDATE_NOTIFIER = "1";
  return env;
}

/** PATH 에서 gh 실행 파일을 찾는다(절대 경로 폴더만 - 현재 폴더의 gh 를 집지 않는다). 없으면 null. */
export function findGh(env: NodeJS.ProcessEnv): string | null {
  const win = process.platform === "win32";
  const key = Object.keys(env).find((k) => k.toUpperCase() === "PATH");
  const dirs = (key === undefined ? "" : (env[key] ?? "")).split(delimiter).filter((d) => d !== "" && isAbsolute(d));
  const extKey = Object.keys(env).find((k) => k.toUpperCase() === "PATHEXT");
  const exts = win ? ((extKey === undefined ? undefined : env[extKey]) ?? ".COM;.EXE;.BAT;.CMD").split(";").filter((e) => /^\.[A-Za-z0-9]{1,8}$/.test(e)) : [""];
  for (const d of dirs) {
    for (const ext of exts) {
      const p = join(d, `gh${ext}`);
      try {
        if (!statSync(p).isFile()) continue;
        if (!win) accessSync(p, constants.X_OK);
        return p;
      } catch {
        /* 없다 - 다음 */
      }
    }
  }
  return null;
}

export type GhRun = { started: boolean; code: number | null; stdout: string; stderr: string; timedOut: boolean; truncated: boolean };

/** gh 를 한 번 띄운다 - 시간 상한(넘으면 프로세스 트리 끊기)·출력 상한. stdin 을 주면 써 넣고 닫는다. */
export function runGh(file: string, args: readonly string[], env: Record<string, string>, o: { stdin?: string; timeoutMs?: number } = {}): Promise<GhRun> {
  const signal = workSignal();
  if (signal?.aborted) return Promise.resolve({ started: false, code: null, stdout: "", stderr: "종료 중이라 gh 를 시작하지 않았어요", timedOut: false, truncated: false });
  const win = process.platform === "win32";
  const viaShell = win && /\.(?:cmd|bat)$/i.test(file);
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let truncated = false;
    let timedOut = false;
    let settled = false;
    const done = (r: Omit<GhRun, "stdout" | "stderr" | "truncated" | "timedOut">): void => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      clearTimeout(timer);
      clearTimeout(grace);
      resolve({ ...r, stdout, stderr: stderr.slice(-8192), truncated, timedOut });
    };
    let child: ReturnType<typeof spawn>;
    try {
      if (viaShell) {
        // .cmd 는 셸로만 돈다 - 실행 파일 경로와 인자를 안전 문자 화이트리스트로만 허락하고 띄어쓰기만 따옴표로 감싼다.
        assertSafeArgs(file, args);
        const line = [file, ...args].map((a) => (a.includes(" ") ? `"${a}"` : a)).join(" ");
        child = spawn(line, { cwd: tmpdir(), env, shell: true, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
      } else {
        child = spawn(file, [...args], { cwd: tmpdir(), env, shell: false, windowsHide: true, detached: !win, stdio: ["pipe", "pipe", "pipe"] });
      }
    } catch (e) {
      stderr = (e as Error).message ?? String(e);
      resolve({ started: false, code: null, stdout: "", stderr, timedOut: false, truncated: false });
      return;
    }
    let grace: NodeJS.Timeout | undefined;
    const stop = (): void => {
      if (settled || timedOut) return;
      timedOut = true;
      const killed = killTree(child);
      grace = setTimeout(() => {
        void killed.then(() => {
          child.stdout?.destroy();
          child.stderr?.destroy();
          done({ started: true, code: null });
        });
      }, 2000);
    };
    const onAbort = (): void => stop();
    const timer = setTimeout(stop, o.timeoutMs ?? TIMEOUT_MS);
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) stop();
    const take = (cur: string, d: string): string => {
      if (cur.length + d.length <= MAX_OUT) return cur + d;
      truncated = true;
      return cur + d.slice(0, Math.max(0, MAX_OUT - cur.length));
    };
    child.stdout?.setEncoding("utf8").on("data", (d: string) => {
      stdout = take(stdout, d);
    });
    child.stderr?.setEncoding("utf8").on("data", (d: string) => {
      stderr = take(stderr, d);
    });
    child.stdin?.on("error", () => {
      /* 자식이 stdin 을 읽기 전에 끝났다 */
    });
    child.stdin?.end(o.stdin ?? "");
    child.on("error", (e) => {
      stderr += String(e);
      done({ started: false, code: null });
    });
    child.on("close", (code) => done({ started: true, code: timedOut ? null : code }));
  });
}

/** gh 결과 → 실패 설명(첫 줄 몇 줄만 - 저장 전에 부르는 쪽이 비밀 모양을 가린다). */
function whyFailed(r: GhRun): string {
  if (!r.started) return `gh 를 띄우지 못했어요: ${r.stderr.trim().slice(0, 200)}`;
  if (r.timedOut) return "gh 가 시간 안에 끝나지 않았어요";
  const first = r.stderr.trim().split(/\r?\n/).slice(0, 3).join(" ").slice(0, 300);
  return `gh 가 종료 코드 ${String(r.code)} 로 실패했어요${first === "" ? "" : `: ${first}`}`;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** gh 의 이슈 JSON 한 개 → 이슈(모양이 틀리면 null). state 가 없으면(list 는 열린 것만) 열림. */
export function ghIssueOf(v: unknown): ExtIssue | null {
  if (!isObj(v)) return null;
  const n = v.number;
  if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 1) return null;
  if (typeof v.title !== "string") return null;
  const labels = Array.isArray(v.labels) ? v.labels.map((l) => (isObj(l) && typeof l.name === "string" ? l.name : typeof l === "string" ? l : null)).filter((x): x is string => x !== null) : [];
  const state = typeof v.state === "string" && v.state.toUpperCase() === "CLOSED" ? "closed" : "open";
  return {
    number: n,
    title: v.title,
    body: typeof v.body === "string" ? v.body : "",
    labels,
    url: typeof v.url === "string" ? v.url : null,
    updatedAt: typeof v.updatedAt === "string" ? v.updatedAt : null,
    state,
  };
}

/** 열린 이슈 목록(최대 100). */
export async function listOpenIssues(parent: NodeJS.ProcessEnv, repo: string): Promise<FetchOutcome> {
  const gh = findGh(parent);
  if (gh === null) return { ok: false, status: "unavailable", code: "NO_GH", message: "gh(GitHub CLI)가 이 PC 에 없어요 - 설치하고 'gh auth login' 으로 로그인하세요" };
  const r = await runGh(gh, ["issue", "list", "--repo", repo, "--state", "open", "--json", LIST_FIELDS, "--limit", String(LIST_LIMIT)], ghEnv(parent));
  if (!r.started) return { ok: false, status: "unavailable", code: "GH_SPAWN", message: whyFailed(r) };
  if (r.code !== 0) return { ok: false, status: "failed", code: r.timedOut ? "GH_TIMEOUT" : "GH_FAILED", message: whyFailed(r) };
  if (r.truncated) return { ok: false, status: "failed", code: "GH_TOO_BIG", message: "gh 출력이 너무 커요" };
  let v: unknown;
  try {
    v = JSON.parse(r.stdout);
  } catch {
    return { ok: false, status: "failed", code: "GH_BAD_OUTPUT", message: "gh 출력을 JSON 으로 읽지 못했어요" };
  }
  if (!Array.isArray(v)) return { ok: false, status: "failed", code: "GH_BAD_OUTPUT", message: "gh 출력이 목록이 아니에요" };
  const issues: ExtIssue[] = [];
  let skipped = 0;
  for (const x of v) {
    const i = ghIssueOf(x);
    if (i === null) skipped++;
    else issues.push({ ...i, state: "open" });
  }
  return { ok: true, issues, cursor: null, truncated: v.length >= LIST_LIMIT, skipped };
}

/** 이슈 하나(닫혔는지 확인용). 못 읽으면 이유. */
export async function viewIssue(parent: NodeJS.ProcessEnv, repo: string, n: number): Promise<{ ok: true; issue: ExtIssue } | { ok: false; message: string }> {
  const gh = findGh(parent);
  if (gh === null) return { ok: false, message: "gh 가 없어요" };
  const r = await runGh(gh, ["issue", "view", String(n), "--repo", repo, "--json", VIEW_FIELDS], ghEnv(parent));
  if (r.code !== 0 || r.truncated) return { ok: false, message: whyFailed(r) };
  try {
    const i = ghIssueOf(JSON.parse(r.stdout));
    return i === null || i.number !== n ? { ok: false, message: "gh 출력 모양이 틀려요" } : { ok: true, issue: i };
  } catch {
    return { ok: false, message: "gh 출력을 JSON 으로 읽지 못했어요" };
  }
}

/** 외부 이슈에 댓글(사람이 누를 때만). 본문은 stdin(--body-file -)으로 - 명령줄에 싣지 않는다. */
export async function commentIssue(parent: NodeJS.ProcessEnv, repo: string, n: number, body: string): Promise<{ ok: true } | { ok: false; unavailable: boolean; message: string }> {
  const gh = findGh(parent);
  if (gh === null) return { ok: false, unavailable: true, message: "gh(GitHub CLI)가 이 PC 에 없어요" };
  const r = await runGh(gh, ["issue", "comment", String(n), "--repo", repo, "--body-file", "-"], ghEnv(parent), { stdin: body });
  return r.code === 0 ? { ok: true } : { ok: false, unavailable: !r.started, message: whyFailed(r) };
}

/** gh 로그인 방식으로 새 이슈 하나(ORB-236) - gh issue create 가 찍는 이슈 주소에서 번호를 읽는다. 본문은 stdin 으로(인자·로그에 남지 않게). */
export async function createIssueGh(parent: NodeJS.ProcessEnv, repo: string, title: string, body: string): Promise<import("./types.ts").WriteOutcome> {
  if (!isRepo(repo)) return { ok: false, sent: false, message: "GitHub 저장소 모양을 확인하세요" };
  const gh = findGh(parent);
  if (gh === null) return { ok: false, sent: false, message: "gh(GitHub CLI)가 이 PC 에 없어요" };
  const r = await runGh(gh, ["issue", "create", "--repo", repo, "--title", title, "--body-file", "-"], ghEnv(parent), { stdin: body });
  if (r.code !== 0) return { ok: false, sent: r.started, message: whyFailed(r) };
  const m = githubIssueUrlPattern(repo).exec(r.stdout.trim().split(/\r?\n/).pop() ?? "");
  if (m === null) return { ok: false, sent: true, message: "gh 가 만든 이슈 주소를 읽지 못했어요 - GitHub 에서 확인하세요" };
  return { ok: true, number: Number(m[1]), key: `#${m[1]}`, url: githubIssueUrl(repo, m[1]!) };
}
