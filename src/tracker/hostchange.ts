// 바깥 변경(ORB-5) - 사람이 고른 GitHub PR · GitLab MR 하나를 받아 이 PC 의 git 객체(base·head·tree)에 묶고,
// 호스트가 그 head 커밋을 두고 보고한 검사(check run·commit status·pipeline)를 읽기만 해서 "호스트 보고" 증거로 남긴다.
//  · 그 프로젝트에 붙은 트래커와 같은 저장소의 것만 받는다(주소가 다르면 거절). 받는 사람의 권한은 API 가 본다(그 프로젝트 canApprove).
//  · Orbit 은 git 네트워크 명령을 쓰지 않는다 - head 커밋은 사용자가 이미 받아 둔 것만 묶고, 없으면 칠 명령을 글자로만 보인다.
//  · 받기·다시 읽기는 알림·창구·검사·리뷰·카드를 하나도 시작하지 않는다(사람이 누를 때만, 틱 작업 없음). PR 본문·댓글은 읽지 않고 제목은 자료 글자로만.
//  · 바깥 변경의 head 는 끼우는 지점(registerExternalHead)으로 알린다 - 사람이 신뢰를 주지 않으면 그 코드를 검사로 돌리지 않는다(web/gitcards checkNow).
//  · 호스트 보고는 계약 CheckReceipt(provenance host-reported) 꼴로 검사기를 거쳐 이 표에만 둔다 - 증거 서랍에는 넣지 않는다(로컬 머지 게이트가 집지 않게).
import type { HostEvidenceRef } from "../contract/adapter.ts";
import type { CheckReceipt, RepoIdentity } from "../contract/types.ts";
import { parseCheckReceipt } from "../contract/validate.ts";
import { type App, newId } from "../core/app.ts";
import { audit } from "../core/audit.ts";
import { all, one, run, tx } from "../core/db.ts";
import { OrbitError, idOf } from "../core/errors.ts";
import { type HeadRef, registerExternalHead } from "../core/hooks.ts";
import { type Project, getProject } from "../org/projects.ts";
import { type GitResult, sha256, tryGitAsync as tryGit } from "../runner/git.ts";
import { findGh, ghEnv, runGh } from "./github.ts";
import { githubRequest } from "./github-rest.ts";
import { request } from "./gitlab.ts";
import { type Tracker, type TrackerKind, type TrackerAuthSnapshot, cleanTitle, ensureTracker, getTracker, isoOf, maskOf, readTrackerAuth, safeUrl } from "./tracker.ts";

export type HostChangeState = "open" | "closed" | "merged" | "unknown";
export type HostChangeStatus = "ok" | "unavailable" | "failed";

export type HostChange = {
  id: string;
  projectId: string;
  trackerId: string;
  kind: TrackerKind;
  number: number;
  /** owner/name#7 · host/group/proj!3 */
  display: string;
  url: string | null;
  /** 바깥 제목(자료) - 한 줄·200자. */
  title: string;
  author: string | null;
  state: HostChangeState;
  /** 다른 저장소(fork)에서 온 변경인가 - 모르면 null. */
  crossRepo: boolean | null;
  /** 호스트가 알려 준 head 커밋(40자) - 못 읽으면 null. */
  head: string | null;
  baseRef: string | null;
  /** 호스트가 알려 준 base 쪽 커밋 - GitHub 은 base 가지 끝, GitLab 은 diff_refs.base_sha. */
  hostBase: string | null;
  /**
   * 이 PC 저장소에 묶였으면 그 저장소와 base(merge-base)·head tree. baseFrom: base 쪽 커밋을 호스트가 알려 준 것(host)인가,
   * 호스트가 알려 주지 않아 이 PC 의 base 가지로 구한 것(local - 그 가지가 오래됐으면 호스트의 범위와 다르다)인가.
   */
  bound: { repoRoot: string; repoName: string; base: string; headTree: string; baseFrom: "host" | "local" } | null;
  /** 묶지 못한 까닭(묶였으면 null). */
  unbound: string | null;
  /** 사용자가 직접 칠 수 있는 명령(글자만 - Orbit 은 실행하지 않는다). */
  fetchHint: string | null;
  /** 호스트 보고(head 커밋 기준) - 계약 CheckReceipt, provenance host-reported. */
  evidence: CheckReceipt[];
  /** 읽은 범위의 메모(상한에 닿음·못 읽은 것). */
  notes: string[];
  /** 지난번 읽은 head 와 이번 head 가 다르다(그 사이 PR 이 움직였다). */
  headMoved: boolean;
  status: HostChangeStatus;
  message: string;
  fetchedAt: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  version: number;
};

const OID = /^[0-9a-f]{40}$/;
const REF = /^[A-Za-z0-9._/-]{1,200}$/;
const LIST_MAX = 100;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const posInt = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0;
const oidOf = (v: unknown): string | null => (typeof v === "string" && OID.test(v) ? v : null);
const refOf = (v: unknown): string | null => (typeof v === "string" && REF.test(v) && !v.startsWith("-") && !v.includes("..") ? v : null);
/**
 * 바깥 글자 다듬기 - 가리기(환경 비밀·토큰 모양·그 트래커 토큰)를 자르기 **전에** 한다(잘린 비밀 조각이 가리기를 빠져나가지 않게, Codex r2).
 * 가려진 주소·가지 이름은 버린다(일부만 가린 주소를 링크로 보이지 않게).
 */
function scrubber(mask: (x: string) => string) {
  /** 바깥 이름(작성자·검사 이름) - 한 줄·글자 다듬기·상한. */
  const name = (v: unknown, max = 100): string | null => {
    if (typeof v !== "string") return null;
    const t = cleanTitle(mask(v));
    return t === "(제목 없음)" ? null : t.slice(0, max);
  };
  return {
    name,
    title: (v: unknown): string => cleanTitle(typeof v === "string" ? mask(v) : ""),
    url: (v: unknown): string | null => (typeof v === "string" && mask(v) === v ? safeUrl(v) : null),
    ref: (v: unknown): string | null => (typeof v === "string" && mask(v) === v ? refOf(v) : null),
  };
}

// ── 주소·번호 해석(그 트래커의 저장소인가) ─────────────────────────────

/**
 * 사람이 준 PR·MR 참조 → 번호. 숫자(#7·!3 도)면 그 트래커의 번호로 받고, 주소면 그 트래커의 저장소와 같은지 본다 - 다르면 거절(승인되지 않은 저장소).
 * GitHub: <방식>://github.com/<owner>/<name>/pull/<번호> · GitLab: <트래커 주소>/<경로>/-/merge_requests/<iid>(옛 판은 -/ 없이).
 */
export function changeNumberOf(t: Tracker, raw: unknown): number {
  if (typeof raw === "number") {
    if (posInt(raw) && raw <= 999_999_999) return raw;
    throw new OrbitError("BAD_INPUT", "PR·MR 번호는 1 이상의 정수여야 해요");
  }
  if (typeof raw !== "string" || raw.trim() === "") throw new OrbitError("BAD_INPUT", "PR·MR 번호나 주소를 주세요");
  const v = raw.trim();
  const num = /^[#!]?([1-9]\d{0,8})$/.exec(v);
  if (num !== null) return Number(num[1]);
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    throw new OrbitError("BAD_INPUT", "PR·MR 번호(숫자)나 주소(http(s)://…)를 주세요");
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new OrbitError("BAD_INPUT", "PR·MR 주소는 http(s) 여야 해요");
  const notThis = (): never => {
    throw new OrbitError("FORBIDDEN", `이 트래커(${t.display})의 저장소가 아니에요 - 프로젝트에 붙은 저장소의 PR·MR 만 받아요`);
  };
  const segs = u.pathname.split("/").filter((x) => x !== "");
  if (t.kind === "github") {
    const repo = String(t.config.repo ?? "");
    const m = /^\/([^/]+)\/([^/]+)\/pull\/([1-9]\d{0,8})(?:\/.*)?$/.exec(u.pathname);
    if (u.hostname.toLowerCase() !== "github.com" || m === null || `${m[1]}/${m[2]}`.toLowerCase() !== repo.toLowerCase()) return notThis();
    return Number(m[3]);
  }
  const baseUrl = String(t.config.baseUrl ?? "");
  const path = String(t.config.projectPath ?? "");
  if (/^\d+$/.test(path)) throw new OrbitError("BAD_INPUT", "숫자 id 로 붙인 GitLab 트래커는 주소를 맞춰 볼 수 없어요 - MR 번호(iid)만 주세요");
  let b: URL;
  try {
    b = new URL(baseUrl);
  } catch {
    return notThis();
  }
  if (u.protocol !== b.protocol || u.host.toLowerCase() !== b.host.toLowerCase()) notThis();
  const bsegs = b.pathname.split("/").filter((x) => x !== "");
  const want = [...bsegs, ...path.split("/")].map((x) => x.toLowerCase());
  const got = segs.map((x) => x.toLowerCase());
  if (got.length < want.length + 2 || want.some((w, i) => got[i] !== w)) notThis();
  const rest = segs.slice(want.length);
  const tail = rest[0] === "-" ? rest.slice(1) : rest;
  if (tail[0] !== "merge_requests" || !/^[1-9]\d{0,8}$/.test(tail[1] ?? "")) notThis();
  return Number(tail[1]);
}

const displayOf = (t: Tracker, n: number): string => (t.kind === "github" ? `${t.display}#${n}` : `${t.display}!${n}`);

// ── 호스트 읽기(읽기만) ───────────────────────────────────

type Meta = { title: string; author: string | null; state: HostChangeState; url: string | null; crossRepo: boolean | null; head: string | null; hostBase: string | null; baseRef: string | null };
type HostEvidence = { adapter: HostEvidenceRef; result: CheckReceipt["result"]; at: string | null; name: string };
type HostRead = { ok: true; meta: Meta; evidence: HostEvidence[]; notes: string[] } | { ok: false; status: "unavailable" | "failed"; message: string };

/** gh 실패 까닭 - 오류 글은 가린 뒤에 자른다(잘린 비밀 조각이 남지 않게). */
function ghWhy(r: { started: boolean; timedOut: boolean; code: number | null; stderr: string }, mask: (x: string) => string): string {
  if (!r.started) return "gh 를 띄우지 못했어요";
  if (r.timedOut) return "gh 가 시간 안에 끝나지 않았어요";
  const first = mask(r.stderr.trim().split(/\r?\n/).slice(0, 2).join(" ")).slice(0, 240);
  return `gh 가 종료 코드 ${String(r.code)} 로 실패했어요${first === "" ? "" : `: ${first}`}`;
}

async function ghJson(app: App, gh: string, args: string[], mask: (x: string) => string): Promise<{ ok: true; v: unknown } | { ok: false; message: string }> {
  const r = await runGh(gh, args, ghEnv(app.env));
  if (r.code !== 0) return { ok: false, message: ghWhy(r, mask) };
  if (r.truncated) return { ok: false, message: "gh 출력이 너무 커요" };
  try {
    return { ok: true, v: JSON.parse(r.stdout) };
  } catch {
    return { ok: false, message: "gh 출력을 JSON 으로 읽지 못했어요" };
  }
}

/** GitHub check run 상태 → 계약 결과. 끝나지 않았으면 unknown(아직 모름). */
function ghRunResult(status: unknown, conclusion: unknown): CheckReceipt["result"] {
  if (status !== "completed") return "unknown";
  if (conclusion === "success") return "passed";
  if (conclusion === "neutral" || conclusion === "skipped") return "not-run";
  if (typeof conclusion === "string" && ["failure", "timed_out", "cancelled", "action_required", "startup_failure", "stale"].includes(conclusion)) return "failed";
  return "unknown";
}
const statusResult = (s: unknown): CheckReceipt["result"] =>
  s === "success" ? "passed" : s === "failure" || s === "error" || s === "failed" ? "failed" : s === "canceled" || s === "skipped" ? "not-run" : "unknown";

async function readGitHub(app: App, t: Tracker, n: number, tok: TrackerAuthSnapshot, mask: (x: string) => string): Promise<HostRead> {
  const repo = String(t.config.repo);
  if (!tok.ok) return { ok: false, status: "unavailable", message: tok.message };
  const gh = t.auth === "token" ? "" : findGh(app.env);
  if (gh === null) return { ok: false, status: "unavailable", message: "gh(GitHub CLI)가 이 PC 에 없어요 - 설치하고 'gh auth login' 으로 로그인하세요" };
  // REST pulls/N - gh 판에 따라 칸이 다른 'pr view --json' 대신(옛 gh 에는 base 커밋 칸이 없다). 본문(body)은 응답에 있어도 읽지 않는다.
  const get = (path: string, query = false) => t.auth === "token" ? githubRequest(`${path}${query ? `?per_page=${LIST_MAX}` : ""}`, tok.token as string) : ghJson(app, gh, ["api", "--method", "GET", path, ...(query ? ["-F", `per_page=${LIST_MAX}`] : [])], mask);
  const pr = await get(`repos/${repo}/pulls/${n}`);
  if (!pr.ok) return { ok: false, status: "failed", message: `PR #${n} 을 읽지 못했어요 - ${pr.message}` };
  const p = pr.v;
  if (!isObj(p) || p.number !== n || !isObj(p.head) || !isObj(p.base)) return { ok: false, status: "failed", message: "gh 출력이 PR 모양이 아니에요" };
  const S = scrubber(mask);
  const merged = typeof p.merged_at === "string" && p.merged_at !== "";
  const headRepo = isObj(p.head.repo) ? p.head.repo.full_name : null;
  const baseRepo = isObj(p.base.repo) ? p.base.repo.full_name : null;
  const meta: Meta = {
    title: S.title(p.title),
    author: isObj(p.user) ? S.name(p.user.login, 80) : null,
    state: merged ? "merged" : p.state === "open" ? "open" : p.state === "closed" ? "closed" : "unknown",
    url: S.url(p.html_url),
    // fork 가 지워졌으면 head.repo 가 null 이다 - 이 저장소 것이 아니라고 본다.
    crossRepo: p.head.repo === null ? true : typeof headRepo === "string" && typeof baseRepo === "string" ? headRepo.toLowerCase() !== baseRepo.toLowerCase() : null,
    head: oidOf(p.head.sha),
    hostBase: oidOf(p.base.sha),
    baseRef: S.ref(p.base.ref),
  };
  const notes: string[] = [];
  const evidence: HostEvidence[] = [];
  if (meta.head === null) return { ok: true, meta, evidence, notes: ["head 커밋을 읽지 못해 호스트 검사를 묻지 않았어요"] };
  const runs = await get(`repos/${repo}/commits/${meta.head}/check-runs`, true);
  if (!runs.ok) notes.push(`check run 을 읽지 못했어요 - ${runs.message}`);
  else if (!isObj(runs.v) || !Array.isArray(runs.v.check_runs)) notes.push("check run 응답이 GitHub 모양이 아니에요");
  else {
    if (typeof runs.v.total_count === "number" && runs.v.total_count > runs.v.check_runs.length) notes.push(`check run ${runs.v.total_count}개 중 ${runs.v.check_runs.length}개만 읽었어요`);
    for (const c of runs.v.check_runs) {
      if (!isObj(c) || !posInt(c.id) || oidOf(c.head_sha) !== meta.head) continue; // 다른 커밋의 것은 이 head 의 근거가 아니다
      const name = S.name(c.name) ?? "(이름 없음)";
      const completedAt = isoOf(typeof c.completed_at === "string" ? c.completed_at : null);
      evidence.push({
        adapter: { host: "github", tool: "check-run", checkRunId: c.id, appId: isObj(c.app) && posInt(c.app.id) ? c.app.id : "unknown", name, conclusion: typeof c.conclusion === "string" ? S.name(c.conclusion, 40) ?? "unknown" : "unknown", completedAt: completedAt ?? "unknown" },
        result: ghRunResult(c.status, c.conclusion),
        at: completedAt,
        name,
      });
    }
  }
  const sts = await get(`repos/${repo}/commits/${meta.head}/status`, true);
  if (!sts.ok) notes.push(`commit status 를 읽지 못했어요 - ${sts.message}`);
  else if (!isObj(sts.v) || !Array.isArray(sts.v.statuses)) notes.push("commit status 응답이 GitHub 모양이 아니에요");
  else {
    if (typeof sts.v.total_count === "number" && sts.v.total_count > sts.v.statuses.length) notes.push(`commit status ${sts.v.total_count}개 중 ${sts.v.statuses.length}개만 읽었어요`);
    for (const c of sts.v.statuses) {
      if (!isObj(c)) continue;
      const name = S.name(c.context);
      if (name === null) continue;
      const updatedAt = isoOf(typeof c.updated_at === "string" ? c.updated_at : null);
      evidence.push({ adapter: { host: "github", tool: "commit-status", context: name, state: typeof c.state === "string" ? S.name(c.state, 40) ?? "unknown" : "unknown", updatedAt: updatedAt ?? "unknown" }, result: statusResult(c.state), at: updatedAt, name });
    }
  }
  return { ok: true, meta, evidence, notes };
}

async function readGitLab(t: Tracker, n: number, tok: TrackerAuthSnapshot, mask: (x: string) => string): Promise<HostRead> {
  if (t.lastProbe?.apiVersion === "v3")
    return { ok: false, status: "unavailable", message: "마지막 기능 확인에서 이 GitLab 은 API v3 판이었어요. 이 Orbit 은 v4 판 MR 만 읽어요. 검사와 카드, 머지 게이트는 git 범위 경로로 그대로 써요" };
  if (!tok.ok) return { ok: false, status: "unavailable", message: tok.message };
  const base = `${String(t.config.baseUrl)}/api/v4/projects/${encodeURIComponent(String(t.config.projectPath))}`;
  const get = (url: string) => request(url, tok.token, { allowPlainHttp: t.config.allowPlainHttp === true });
  const mr = await get(`${base}/merge_requests/${n}`);
  if (!mr.ok) return { ok: false, status: "failed", message: mask(mr.code === "HTTP_404" ? `MR !${n} 을 찾지 못했어요(404) - 번호·권한을 확인하세요` : `MR !${n} 을 읽지 못했어요 - ${mr.message}`) };
  let m: unknown;
  try {
    m = JSON.parse(mr.text);
  } catch {
    return { ok: false, status: "failed", message: "MR 응답을 JSON 으로 읽지 못했어요" };
  }
  if (!isObj(m) || m.iid !== n) return { ok: false, status: "failed", message: "MR 응답이 GitLab 모양이 아니에요" };
  const diff = isObj(m.diff_refs) ? m.diff_refs : {};
  const S = scrubber(mask);
  const meta: Meta = {
    title: S.title(m.title),
    author: isObj(m.author) ? S.name(m.author.username, 80) : null,
    state: m.state === "opened" ? "open" : m.state === "merged" ? "merged" : m.state === "closed" || m.state === "locked" ? "closed" : "unknown",
    url: S.url(m.web_url),
    crossRepo: posInt(m.source_project_id) && posInt(m.project_id) ? m.source_project_id !== m.project_id : null,
    head: oidOf(m.sha) ?? oidOf(diff.head_sha),
    hostBase: oidOf(diff.base_sha),
    baseRef: S.ref(m.target_branch),
  };
  const notes: string[] = [];
  const evidence: HostEvidence[] = [];
  if (meta.head === null) return { ok: true, meta, evidence, notes: ["head 커밋을 읽지 못해 호스트 검사를 묻지 않았어요"] };
  const list = async (url: string, what: string): Promise<unknown[] | null> => {
    const r = await get(url);
    if (!r.ok) {
      notes.push(mask(`${what}을 읽지 못했어요 - ${r.code === "HTTP_404" ? "없거나 권한이 없어요(404)" : r.message}`));
      return null;
    }
    try {
      const v = JSON.parse(r.text);
      if (Array.isArray(v)) {
        if (v.length >= LIST_MAX) notes.push(`${what} ${LIST_MAX}개까지만 읽었어요`);
        return v;
      }
    } catch {
      /* 아래 */
    }
    notes.push(`${what} 응답이 GitLab 목록 모양이 아니에요`);
    return null;
  };
  for (const c of (await list(`${base}/repository/commits/${meta.head}/statuses?per_page=${LIST_MAX}`, "커밋 상태")) ?? []) {
    if (!isObj(c) || !posInt(c.id)) continue;
    const name = S.name(c.name) ?? "(이름 없음)";
    const at = isoOf(typeof c.finished_at === "string" ? c.finished_at : typeof c.created_at === "string" ? c.created_at : null);
    evidence.push({ adapter: { host: "gitlab", tool: "commit-status", apiVersion: "v4", name, status: typeof c.status === "string" ? S.name(c.status, 40) ?? "unknown" : "unknown" }, result: statusResult(c.status), at, name });
  }
  for (const c of (await list(`${base}/pipelines?sha=${meta.head}&per_page=${LIST_MAX}`, "파이프라인")) ?? []) {
    if (!isObj(c) || !posInt(c.id) || oidOf(c.sha) !== meta.head) continue;
    const at = isoOf(typeof c.updated_at === "string" ? c.updated_at : null);
    evidence.push({ adapter: { host: "gitlab", tool: "pipeline", apiVersion: "v4", pipelineId: c.id, status: typeof c.status === "string" ? S.name(c.status, 40) ?? "unknown" : "unknown" }, result: statusResult(c.status), at, name: `파이프라인 #${c.id}` });
  }
  return { ok: true, meta, evidence, notes };
}

// ── 이 PC 저장소에 묶기(로컬 git 만) ─────────────────────────

/** 이 git 이 `--no-lazy-fetch` 를 아는가(이 프로세스에서 한 번만 묻는다, null = 아직). 시험이 옛 git 을 흉내 낼 때만 바꾼다. */
export const noLazyFetch: { supported: boolean | null } = { supported: null };

/**
 * 부분 복제(promisor 원격이 있는 저장소)인가 - 그런 저장소의 git 은 없는 객체를 원격에서 알아서 받아 온다.
 * 참 값(true·yes·on·1·값 없음)은 git 이 직접 읽게 하고(--bool), 설정을 못 읽으면 부분 복제로 본다(닫힘).
 */
async function isPartial(dir: string): Promise<boolean> {
  const ext = (await tryGit(dir, ["config", "--get-regexp", "^extensions\\.partialclone$"]));
  if (ext.status !== 1) return true; // 0 = 있음, 1 = 없음, 그 밖 = 모름
  const pro = (await tryGit(dir, ["config", "--bool", "--get-regexp", "^remote\\..*\\.promisor$"]));
  if (pro.status === 1) return false;
  return pro.status !== 0 || pro.stdout.split(/\r?\n/).some((l) => /\strue$/i.test(l.trim()));
}

/**
 * 이 PC 에 이미 있는 객체만 보는 git - 호스트가 알려 준 커밋 id 를 묻는 일이 원격에서 받아 오기가 되지 않게 한다.
 * `--no-lazy-fetch` 를 아는 git 이면 늘 붙이고(부분 복제 설정을 어떻게 적었든), 모르는 옛 git 은 부분 복제가 아닐 때만 그대로 묻는다.
 * 옛 git 의 부분 복제는 받아 오지 않고는 객체가 있는지 알 수 없다 - 묻지 않고 verifiable false("모름" → 묶지 않고 바깥 코드 쪽으로 닫힘, Codex r2).
 */
type LocalGit = { run: (args: string[]) => Promise<GitResult>; verifiable: boolean };
async function localGit(dir: string): Promise<LocalGit> {
  if (noLazyFetch.supported === null) noLazyFetch.supported = (await tryGit(dir, ["--no-lazy-fetch", "version"])).status === 0;
  if (noLazyFetch.supported) return { run: async (args) => (await tryGit(dir, ["--no-lazy-fetch", ...args])), verifiable: true };
  if (await isPartial(dir)) return { run: async () => ({ status: null, stdout: "", stderr: "부분 복제라 받아 오지 않고는 확인할 수 없어요" }), verifiable: false };
  return { run: async (args) => (await tryGit(dir, args)), verifiable: true };
}
/** 이 커밋이 이 PC 의 그 저장소에 있는가 - yes · no · unknown(옛 git 의 부분 복제). */
const hasCommit = async (g: LocalGit, oid: string): Promise<"yes" | "no" | "unknown"> => (!g.verifiable ? "unknown" : (await g.run(["cat-file", "-e", `${oid}^{commit}`])).status === 0 ? "yes" : "no");
const treeIn = async (g: LocalGit, oid: string): Promise<string | null> => {
  const r = await g.run(["rev-parse", "--verify", "--quiet", `${oid}^{tree}`]);
  return r.status === 0 ? oidOf(r.stdout.trim()) : null;
};
const OLD_GIT_PARTIAL = "이 저장소는 부분 복제(partial clone)예요. 그런데 이 PC 의 git 이 --no-lazy-fetch 를 몰라요. 그래서 받아 오지 않고는 그 커밋이 있는지 알 수 없어요. git 을 새 버전으로 올려 주세요";

// 원격 주소의 엄격한 꼴 - git 의 해석과 갈릴 수 있는 글자(%·@·: 가 사용자·경로에 섞임, 공백 등)는 아예 받지 않는다(그 원격을 믿지 않음 = 닫힘, Codex r3).
const R_USER = String.raw`[A-Za-z0-9._-]{1,64}`;
const R_HOST = String.raw`[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?|\[[0-9A-Fa-f:.]{2,45}\]`;
const R_PATH = String.raw`[A-Za-z0-9._~-]+(?:/[A-Za-z0-9._~-]+)*/?`;
const URL_FORM = new RegExp(`^(?:https?|ssh|git|git\\+ssh|ssh\\+git)://(?:${R_USER}@)?(${R_HOST})(?::\\d{1,5})?/(${R_PATH})$`, "i");
const SCP_FORM = new RegExp(`^(?:${R_USER}@)?(${R_HOST}):/?(${R_PATH})$`);
/** 호스트 이름 비교용 - URL 규칙으로 같은 꼴(소문자·IPv6 줄임·IPv4 표기)로 맞추고 IPv6 의 [ ] 를 뗀다. 못 읽으면 소문자만. */
export const hostKey = (h: string): string => {
  let k = h.toLowerCase();
  try {
    k = new URL(`http://${h}/`).hostname;
  } catch {
    /* 아래 */
  }
  return k.replace(/^\[(.*)\]$/, "$1");
};

/**
 * 원격 주소 → 호스트(소문자·[ ] 뗌, 포트 뺌)·경로(앞뒤 / 와 .git 뺌, 소문자). URL 꼴(방식://[사용자@]호스트[:포트]/경로)과 scp 꼴([사용자@]호스트:경로,
 * IPv6 는 [주소])만, 엄격한 글자로만 - 아니면 null(그 원격을 그 저장소로 치지 않는다).
 */
export function remoteParts(url: string): { host: string; path: string } | null {
  const m = URL_FORM.exec(url) ?? (url.includes("://") ? null : SCP_FORM.exec(url));
  if (m === null) return null;
  return { host: hostKey(m[1] as string), path: (m[2] as string).toLowerCase().replace(/^\/+|\/+$/g, "").replace(/\.git$/, "") };
}

/**
 * 그 호스트 저장소를 가리키는 원격 이름(설정만 읽는다 - 네트워크 없음). 없으면 null.
 * 호스트까지 같아야 한다 - 경로 끝만 같은 남의 서버(https://다른호스트/o/n.git)를 그 저장소로 치지 않는다(머지 확인·안내 명령이 그 원격을 믿는다, Codex r2).
 * 주소는 git 이 실제로 쓰는 것(`git remote get-url --all` - insteadOf 를 펼친 것)을 보고, 그 원격의 주소가 모두 맞아야 한다(Codex r3).
 */
async function remoteFor(dir: string, t: Tracker): Promise<string | null> {
  const r = (await tryGit(dir, ["remote"]));
  if (r.status !== 0) return null;
  let host: string;
  let wants: string[];
  if (t.kind === "github") {
    host = "github.com";
    wants = [String(t.config.repo).toLowerCase()];
  } else {
    let b: URL;
    try {
      b = new URL(String(t.config.baseUrl));
    } catch {
      return null;
    }
    host = hostKey(b.hostname);
    const proj = String(t.config.projectPath).toLowerCase();
    const prefix = b.pathname.toLowerCase().replace(/^\/+|\/+$/g, "");
    // http 주소는 GitLab 이 하위 경로에 있으면 그 경로가 붙고, ssh 주소는 붙지 않는다.
    wants = prefix === "" ? [proj] : [proj, `${prefix}/${proj}`];
  }
  for (const name of r.stdout.split(/\r?\n/).map((x) => x.trim())) {
    if (!/^[A-Za-z0-9._-]{1,60}$/.test(name) || name.startsWith("-")) continue;
    const u = (await tryGit(dir, ["remote", "get-url", "--all", name]));
    const urls = u.status === 0 ? u.stdout.split(/\r?\n/).map((x) => x.trim()).filter((x) => x !== "") : [];
    if (urls.length === 0) continue;
    if (
      urls.every((x) => {
        const parts = remoteParts(x);
        return parts !== null && parts.host === host && wants.includes(parts.path);
      })
    )
      return name;
  }
  return null;
}

/**
 * 묶기 결과 - local 은 head 커밋이 이 PC 의 프로젝트 저장소에 있으면 그 head tree 와 저장소 이름표(base 를 못 구해도 바깥 코드 판별에 쓴다).
 * 이름표가 다른 저장소 여럿에 있으면 repoRoot 는 null - 그 프로젝트의 어느 저장소에서든 바깥 코드로 본다.
 */
type Binding = { bound: HostChange["bound"]; unbound: string | null; fetchHint: string | null; identity: RepoIdentity; local: { repoRoot: string | null; headTree: string } | null; note: string | null };

/** base 가지 후보(원격 추적 가지 → 같은 이름의 로컬 가지) - 설정만 읽는다. */
const baseRefsOf = async (dir: string, t: Tracker, baseRef: string): Promise<string[]> => {
  const remote = (await remoteFor(dir, t));
  return [...(remote === null ? [] : [`refs/remotes/${remote}/${baseRef}`]), `refs/heads/${baseRef}`];
};

/** 이 PC 에 이미 있는 base 가지 - 받아 오지 않는다. */
async function localBaseRef(g: LocalGit, dir: string, t: Tracker, baseRef: string): Promise<{ ref: string; oid: string } | null> {
  for (const ref of (await baseRefsOf(dir, t, baseRef))) {
    const r = await g.run(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
    const oid = r.status === 0 ? oidOf(r.stdout.trim()) : null;
    if (oid !== null) return { ref, oid };
  }
  return null;
}

async function bindLocal(app: App, projectId: string, t: Tracker, n: number, meta: Meta): Promise<Binding> {
  const p = getProject(app, projectId);
  if (p.repos.length === 0) throw new OrbitError("BAD_INPUT", "이 프로젝트에 붙은 저장소가 없어요 - 먼저 저장소를 붙이세요");
  const first = p.repos[0] as (typeof p.repos)[number];
  const idOfRepo = (r: (typeof p.repos)[number]): RepoIdentity => ({ rootCommit: r.rootCommit, localName: r.name, hostUrl: null });
  const hintFor = async (dir: string): Promise<string> => {
    const remote = (await remoteFor(dir, t)) ?? "<원격 이름>";
    const ref = t.kind === "github" ? `pull/${n}/head` : `merge-requests/${n}/head`;
    return `git fetch ${remote} ${ref}${meta.baseRef === null ? "" : ` ${meta.baseRef}`}`;
  };
  const none = { bound: null, local: null, note: null } as const;
  if (meta.head === null) return { ...none, unbound: "호스트가 head 커밋을 알려 주지 않았어요", fetchHint: null, identity: idOfRepo(first) };
  const head = meta.head;
  const seen: { r: (typeof p.repos)[number]; g: LocalGit; has: "yes" | "no" | "unknown" }[] = [];
  for (const r of p.repos) {
    const g = await localGit(r.path);
    seen.push({ r, g, has: await hasCommit(g, head) });
  }
  const holders = seen.filter((x) => x.has === "yes");
  const top = holders[0];
  // 옛 git 의 부분 복제 저장소가 있으면 그 저장소에 head 가 있는지 모른다 - 묶지 않고, 아는 tree 가 있으면 그 프로젝트의 어느 저장소든 바깥으로(repoRoot null).
  if (seen.some((x) => x.has === "unknown")) {
    const tree = top === undefined ? null : (await treeIn(top.g, head));
    return { bound: null, local: tree === null ? null : { repoRoot: null, headTree: tree }, note: null, unbound: OLD_GIT_PARTIAL, fetchHint: null, identity: idOfRepo(top?.r ?? first) };
  }
  if (top === undefined) return { ...none, unbound: `head 커밋 ${head.slice(0, 12)} 이 이 PC 의 프로젝트 저장소에 없어요. Orbit 은 받아 오지 않으니 직접 받아 주세요`, fetchHint: (await hintFor(first.path)), identity: idOfRepo(first) };
  // 같은 커밋은 어느 저장소에서든 같은 tree 다(내용 주소). 이름표(첫 커밋)가 다른 저장소 여럿에 있으면 어느 저장소의 변경인지 모른다 -
  // 바깥 코드 판별은 그 프로젝트의 어느 저장소에서든 걸리게 하고(repoRoot null), 묶기는 그 호스트 저장소를 원격으로 둔 이름표가 하나일 때만 한다.
  const headTree = (await treeIn(top.g, head));
  if (headTree === null) return { ...none, unbound: `head 커밋 ${head.slice(0, 12)} 의 파일 내용을 읽지 못했어요`, fetchHint: null, identity: idOfRepo(top.r) };
  const roots = [...new Set(holders.map((x) => x.r.rootCommit))];
  const tracked: typeof holders = [];
  for (const x of holders) if (await remoteFor(x.r.path, t) !== null) tracked.push(x);
  const local = { repoRoot: roots.length === 1 ? (roots[0] as string) : null, headTree };
  const pick = roots.length === 1 ? (tracked[0] ?? top) : new Set(tracked.map((x) => x.r.rootCommit)).size === 1 ? tracked[0] : undefined;
  if (pick === undefined)
    return { bound: null, local, note: null, unbound: `head 커밋 ${head.slice(0, 12)} 이 이 프로젝트의 서로 다른 저장소 ${roots.length}곳에 있어 어느 저장소의 변경인지 몰라요 - 그 호스트 저장소를 원격으로 둔 저장소가 하나일 때만 묶어요`, fetchHint: null, identity: idOfRepo(top.r) };
  const holder = pick.r;
  const g = pick.g;
  const identity = idOfRepo(holder);
  // base 쪽 커밋: 호스트가 알려 준 것(GitLab diff_refs.base_sha 는 이미 갈라진 점, GitHub 은 base 가지 끝)만 쓴다 - 그것이 이 PC 에 없으면
  // 이 PC 의 가지로 대신하지 않는다(오래된 가지면 범위가 틀어진다). 호스트가 아예 알려 주지 않았을 때만(옛 GitLab 은 diff_refs 가 없다) 이 PC 의 base 가지로
  // 구하고 그렇게 했다고 적는다(baseFrom local). 어느 쪽이든 갈라진 점(merge-base)을 이 PC 에서 구한다.
  let from: string | null = null;
  let note: string | null = null;
  let baseFrom: "host" | "local" = "host";
  if (meta.hostBase !== null) {
    if ((await hasCommit(g, meta.hostBase)) !== "yes")
      return { bound: null, local, note: null, unbound: `호스트가 알려 준 base 쪽 커밋 ${meta.hostBase.slice(0, 12)} 이 이 PC 저장소에 없어요. 이 PC 의 branch 로 대신하면 범위가 틀어질 수 있어서 묶지 않아요. 직접 받아 주세요`, fetchHint: (await hintFor(holder.path)), identity };
    from = meta.hostBase;
  } else if (meta.baseRef !== null) {
    const lb = (await localBaseRef(g, holder.path, t, meta.baseRef));
    if (lb !== null) {
      from = lb.oid;
      baseFrom = "local";
      note = `base 는 호스트가 알려 주지 않아 이 PC 의 ${lb.ref} 로 구했어요 - 그 branch 가 오래됐으면 호스트의 범위와 달라요`;
    }
  }
  if (from === null) return { bound: null, local, note: null, unbound: "호스트가 base 커밋을 알려 주지 않았고 이 PC 에 base branch 도 없어요", fetchHint: (await hintFor(holder.path)), identity };
  const mb = await g.run(["merge-base", from, head]);
  const base = mb.status === 0 ? oidOf(mb.stdout.trim()) : null;
  if (base === null) return { bound: null, local, note, unbound: "base 와 head 의 갈라진 점(merge-base)을 찾지 못했어요", fetchHint: null, identity };
  return { bound: { repoRoot: holder.rootCommit, repoName: holder.name, base, headTree, baseFrom }, local, note, unbound: null, fetchHint: null, identity };
}

// ── 호스트 보고 → 계약 CheckReceipt ──────────────────────

function receiptOf(changeId: string, identity: RepoIdentity, head: string, tree: string | null, e: HostEvidence, fetchedAt: string): CheckReceipt {
  return parseCheckReceipt({
    schemaVersion: 0,
    id: `hr-${sha256(`${changeId}\n${head}\n${JSON.stringify(e.adapter)}`).slice(0, 16)}`,
    changeId,
    provenance: "host-reported",
    subject: { repo: identity, commit: head, tree: tree ?? "unknown" },
    // 호스트는 정책·실행 수·건너뜀·가려진 실패·실행 주체를 알려 주지 않는다 - 모두 unknown(계약 판정이 미입증 이유로 읽는다).
    policy: { fingerprint: "unknown", source: "unknown", protection: "unknown", minRun: 1, maxSkipped: 0 },
    scope: [e.name],
    commands: [],
    report: { format: "unknown", parsed: "unknown", sha256: null, counts: "unknown" },
    maskedFailures: "unknown",
    worktree: { clean: "unknown", strayPaths: [] },
    runner: { identityVerified: "unknown" },
    result: e.result,
    at: e.at ?? fetchedAt,
    adapter: e.adapter,
  });
}

// ── 표 ───────────────────────────────────────────────

function toHostChange(r: Record<string, unknown>): HostChange {
  const d = JSON.parse(String(r.data)) as Omit<HostChange, "id" | "projectId" | "trackerId" | "number" | "fetchedAt" | "createdBy" | "createdAt" | "updatedAt" | "version">;
  return {
    ...d,
    id: String(r.id),
    projectId: String(r.project_id),
    trackerId: String(r.tracker_id),
    number: Number(r.number),
    fetchedAt: String(r.fetched_at),
    createdBy: String(r.created_by),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
    version: Number(r.version),
  };
}

export function getHostChange(app: App, id: string): HostChange {
  ensureTracker(app);
  const r = one<Record<string, unknown>>(app.db, "SELECT * FROM host_changes WHERE id = ?", idOf(id, "바깥 변경"));
  if (r === undefined) throw new OrbitError("NOT_FOUND", `바깥 변경이 없어요: ${id}`);
  return toHostChange(r);
}

export function listHostChanges(app: App, f: { projectId?: string; trackerId?: string } = {}): HostChange[] {
  ensureTracker(app);
  const where: string[] = [];
  const args: string[] = [];
  if (f.projectId !== undefined) {
    where.push("project_id = ?");
    args.push(f.projectId);
  }
  if (f.trackerId !== undefined) {
    where.push("tracker_id = ?");
    args.push(f.trackerId);
  }
  return all<Record<string, unknown>>(app.db, `SELECT * FROM host_changes${where.length === 0 ? "" : ` WHERE ${where.join(" AND ")}`} ORDER BY created_at DESC, id`, ...args).map(toHostChange);
}

/** 읽고 묶어 한 줄로 쓴다(새로 받기·다시 읽기 둘 다). 알림·창구·검사·리뷰·카드는 하나도 만들지 않는다. */
async function readAndStore(app: App, t: Tracker, n: number, actor: string, prev: HostChange | null): Promise<HostChange> {
  const at = app.now().toISOString();
  const id = prev?.id ?? newId("hc", app.now());
  const auth = await readTrackerAuth(app, t);
  const mask = maskOf(app, auth.values);
  const read = t.kind === "github" ? await readGitHub(app, t, n, auth, mask) : await readGitLab(t, n, auth, mask);
  let data: Omit<HostChange, "id" | "projectId" | "trackerId" | "number" | "fetchedAt" | "createdBy" | "createdAt" | "updatedAt" | "version">;
  let local: Binding["local"] = null;
  if (!read.ok) {
    // 처음 받기에서 못 읽었으면 줄을 남기지 않는다(없는 번호·권한 없음이 빈 줄로 쌓이지 않게) - 까닭만 돌려준다.
    if (prev === null) throw new OrbitError("UNAVAILABLE", mask(read.message).slice(0, 500));
    // 못 읽었으면 지난번 내용은 그대로 두고 상태·이유만 바꾼다(한 번 실패로 묶인 근거를 지우지 않는다 - 다만 "지금 읽지 못함"을 보인다).
    data = {
      kind: t.kind,
      display: displayOf(t, n),
      url: prev?.url ?? null,
      title: prev?.title ?? "(아직 읽지 못함)",
      author: prev?.author ?? null,
      state: prev?.state ?? "unknown",
      crossRepo: prev?.crossRepo ?? null,
      head: prev?.head ?? null,
      baseRef: prev?.baseRef ?? null,
      hostBase: prev?.hostBase ?? null,
      bound: prev?.bound ?? null,
      unbound: prev?.unbound ?? "호스트에서 읽지 못했어요",
      fetchHint: prev?.fetchHint ?? null,
      evidence: prev?.evidence ?? [],
      notes: prev?.notes ?? [],
      headMoved: false,
      status: read.status,
      message: mask(read.message).slice(0, 500),
    };
  } else {
    const b = (await bindLocal(app, t.projectId, t, n, read.meta));
    const head = read.meta.head;
    local = b.local;
    data = {
      kind: t.kind,
      display: displayOf(t, n),
      ...read.meta,
      bound: b.bound,
      unbound: b.unbound,
      fetchHint: b.fetchHint,
      evidence: head === null ? [] : read.evidence.map((e) => receiptOf(id, b.identity, head, b.bound?.headTree ?? null, e, at)),
      notes: [...(b.note === null ? [] : [b.note]), ...read.notes].map((x) => mask(x).slice(0, 300)),
      headMoved: prev !== null && prev.head !== null && head !== null && prev.head !== head,
      status: "ok",
      message: "",
    };
  }
  return tx(app.db, () => {
    getTracker(app, t.id); // 그 사이 떼였으면 남기지 않는다
    if (prev === null) {
      if (one(app.db, "SELECT 1 FROM host_changes WHERE tracker_id = ? AND number = ?", t.id, n) !== undefined) throw new OrbitError("CONFLICT", `이미 받은 바깥 변경이에요: ${displayOf(t, n)}`);
      run(
        app.db,
        "INSERT INTO host_changes (id, project_id, tracker_id, number, head, head_tree, repo_root, data, fetched_at, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        id, t.projectId, t.id, n, data.head, local?.headTree ?? null, local?.repoRoot ?? null, JSON.stringify(data), at, actor, at, at,
      );
      audit(app, actor, "hostchange.add", id, { trackerId: t.id, number: n, status: data.status, head: data.head, bound: data.bound !== null });
    } else {
      run(
        app.db,
        "UPDATE host_changes SET head = ?, head_tree = ?, repo_root = ?, data = ?, fetched_at = ?, updated_at = ?, version = version + 1 WHERE id = ?",
        data.head, local?.headTree ?? (read.ok ? null : (prev.bound?.headTree ?? null)), local?.repoRoot ?? (read.ok ? null : (prev.bound?.repoRoot ?? null)), JSON.stringify(data), at, at, id,
      );
      audit(app, actor, "hostchange.refresh", id, { status: data.status, head: data.head, headMoved: data.headMoved, bound: data.bound !== null });
    }
    // 이 변경에서 본 head 는 모두 남긴다 - PR 이 움직여 밀려난 옛 head 가 이 PC 가지에 남아 있어도 바깥 코드로 알아본다.
    // 이번에 이 PC 에서 그 head 를 찾았으면 tree·저장소를 이번 값으로(여러 저장소면 repo_root null = 그 프로젝트의 어느 저장소든), 못 찾았으면 지난 값을 둔다.
    if (read.ok && data.head !== null)
      run(
        app.db,
        `INSERT INTO host_change_heads (change_id, head, head_tree, repo_root, seen_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(change_id, head) DO UPDATE SET seen_at = excluded.seen_at${local === null ? "" : ", head_tree = excluded.head_tree, repo_root = excluded.repo_root"}`,
        id, data.head, local?.headTree ?? null, local?.repoRoot ?? null, at,
      );
    app.bus.emit("tracker", { id: t.id, projectId: t.projectId });
    return getHostChange(app, id);
  });
}

/** 사람이 고른 PR·MR 을 받는다 - 그 트래커의 저장소 것만. 이미 받았으면 다시 읽는다. */
export async function importHostChange(app: App, trackerId: string, raw: unknown, actor: string): Promise<HostChange> {
  ensureTracker(app);
  const t = getTracker(app, trackerId);
  if (t.kind === "jira") throw new OrbitError("BAD_INPUT", "Jira 는 이슈만 읽어요 - PR·MR 저장소가 아니에요");
  const n = changeNumberOf(t, raw);
  const r = one<Record<string, unknown>>(app.db, "SELECT * FROM host_changes WHERE tracker_id = ? AND number = ?", t.id, n);
  return readAndStore(app, t, n, actor, r === undefined ? null : toHostChange(r));
}

/** 다시 읽기(사람이 누를 때만). */
export async function refreshHostChange(app: App, id: string, actor: string): Promise<HostChange> {
  const hc = getHostChange(app, id);
  return readAndStore(app, getTracker(app, hc.trackerId), hc.number, actor, hc);
}

export function removeHostChange(app: App, id: string, actor: string): void {
  const hc = getHostChange(app, id);
  tx(app.db, () => {
    run(app.db, "DELETE FROM host_change_heads WHERE change_id = ?", hc.id);
    run(app.db, "DELETE FROM host_changes WHERE id = ?", hc.id);
    audit(app, actor, "hostchange.remove", hc.id, { trackerId: hc.trackerId, number: hc.number });
    app.bus.emit("tracker", { id: hc.trackerId, projectId: hc.projectId });
  });
}

/** 이 head 를 가진 바깥 변경 하나 - current: 그 변경의 지금 head(커밋 또는 같은 tree)인가, 아니면 밀려난 옛 head 인가. */
export type HeadMatch = { change: HostChange; current: boolean };

/** 이 저장소(이름표 = 첫 커밋)의 이 head(커밋 또는 같은 tree)를 가진 바깥 변경 전부 - 지금 head 든 밀려난 옛 head 든, 머지됐든 아니든. */
/** tree 를 모르는 본 head 가 이 저장소에서 그 tree 인가 - 없으면 아니다, 있는지 모르거나 tree 를 못 읽으면 그렇다고 본다(닫힘). */
async function treeMatches(g: LocalGit, oid: string, tree: string): Promise<boolean> {
  const has = (await hasCommit(g, oid));
  if (has === "no") return false;
  if (has === "unknown") return true;
  const t = (await treeIn(g, oid));
  return t === null || t === tree;
}

export async function hostChangesOfHead(app: App, head: HeadRef): Promise<HeadMatch[]> {
  ensureTracker(app);
  // tree 를 모르는 줄(받을 때 이 PC 에 없던 head)도 함께 읽는다 - 그 사이 사용자가 받아 왔으면 아래에서 이 PC 의 tree 로 맞춰 본다.
  const rows = all<{ change_id: string; head: string; head_tree: string | null; repo_root: string | null }>(
    app.db,
    "SELECT change_id, head, head_tree, repo_root FROM host_change_heads WHERE head = ? OR head_tree = ? OR head_tree IS NULL ORDER BY seen_at, change_id",
    head.commit,
    head.tree,
  );
  const out = new Map<string, HeadMatch>();
  const projects = new Map<string, Project>();
  for (const r of rows) {
    const row = one<Record<string, unknown>>(app.db, "SELECT * FROM host_changes WHERE id = ?", r.change_id);
    if (row === undefined) continue;
    const hc = toHostChange(row);
    // 그 head 가 있던 저장소(모르면 그 프로젝트의 어느 저장소든)가 이 저장소여야 한다 - 이름표로 본다(같은 저장소의 다른 사본·worktree 도 같다).
    // 프로젝트를 못 읽으면 던진다(모른 채 이 PC 코드로 치지 않게).
    const p = projects.get(hc.projectId) ?? getProject(app, hc.projectId);
    projects.set(hc.projectId, p);
    // 이 저장소가 그 head 를 본 저장소(이름표)이거나 그 프로젝트의 저장소면 맞춰 본다 - 본 뒤에 프로젝트에 붙은 다른 이름표의 저장소도(Codex r2).
    const same = p.repos.filter((x) => x.rootCommit === head.repoRoot);
    if (r.repo_root !== head.repoRoot && same.length === 0) continue;
    // 커밋도 tree 도 같지 않으면: tree 를 모르는 줄만, 그 head 가 지금 이 저장소에 있으면 이 PC 에서 tree 를 구해 맞춰 본다(같은 tree 의 다른 커밋도 바깥 코드다).
    // 있는지 모르거나(옛 git 의 부분 복제) 있는데 tree 를 못 읽으면 바깥으로 본다(닫힘, Codex r2).
    if (r.head !== head.commit && r.head_tree !== head.tree) {
      if (r.head_tree !== null) continue;
      let matchesTree = false;
      for (const x of same) if (await treeMatches(await localGit(x.path), r.head, head.tree)) { matchesTree = true; break; }
      if (!matchesTree) continue;
    }
    out.set(hc.id, { change: hc, current: (out.get(hc.id)?.current ?? false) || r.head === hc.head });
  }
  return [...out.values()];
}

/**
 * 그 head 커밋이 이 PC 의 base 가지(원격 추적 가지·같은 이름의 로컬 가지)에 이미 들어 있는가 - 호스트가 "머지됨" 이라고만 해서는 이 PC 코드로 치지 않는다.
 * 받아 오지 않는다. base 가지 이름·트래커·저장소를 모르면 아니라고 본다(바깥 코드로 남는 쪽으로 닫힘).
 */
async function integrated(app: App, hc: HostChange, head: HeadRef): Promise<boolean> {
  if (hc.baseRef === null) return false;
  let t: Tracker;
  try {
    t = getTracker(app, hc.trackerId);
  } catch {
    return false;
  }
  const baseRef = hc.baseRef;
  for (const x of getProject(app, hc.projectId).repos.filter((x) => x.rootCommit === head.repoRoot)) {
    const g = await localGit(x.path);
    if (!g.verifiable) continue;
    for (const ref of await baseRefsOf(x.path, t, baseRef)) {
      if ((await g.run(["merge-base", "--is-ancestor", head.commit, ref])).status === 0) return true;
    }
  }
  return false;
}

/**
 * 검사가 묻는 "바깥 코드인가"(registerExternalHead) - 위 목록에서, 호스트가 머지됐다고 알린 변경의 지금 head 이면서 검사할 커밋이 이 PC 의 base 가지에
 * 이미 들어 있는 것만 뺀다(그 저장소 코드가 됐다 - 머지·스쿼시 뒤 받아 온 기본 가지가 같은 tree 여도 자동 검사가 막히지 않게).
 * 그 가지에 없는 커밋(PR 가지 그대로)과 밀려난 옛 head 는 그대로 바깥이다.
 */
export async function externalOfMatches(app: App, head: HeadRef, matches: readonly HeadMatch[]): Promise<HostChange | null> {
  for (const m of matches) {
    if (!(m.current && m.change.state === "merged" && await integrated(app, m.change, head))) return m.change;
  }
  return null;
}

export async function hostChangeOfHead(app: App, head: HeadRef): Promise<HostChange | null> {
  return (await externalOfMatches(app, head, (await hostChangesOfHead(app, head))));
}

registerExternalHead(async (app, head) => {
  const hc = (await hostChangeOfHead(app, head));
  return hc === null ? null : { id: hc.id, display: hc.display };
});
