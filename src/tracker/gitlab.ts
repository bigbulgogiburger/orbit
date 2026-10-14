// GitLab 어댑터 — REST v4 를 Node fetch 로 부른다(자식 프로세스 없음). 구버전 GitLab 도 읽는다: 없는 칸은 기본값.
// 토큰은 부르는 쪽이 환경변수에서 읽어 넘긴 값을 PRIVATE-TOKEN 머리로만 쓴다 — 주소·로그·오류 문장에 넣지 않는다.
// 다른 주소로 넘기는 응답(3xx)은 따라가지 않는다(따라가면 토큰 머리가 다른 서버로 간다).
import type { ExtIssue, FetchOutcome } from "./types.ts";

export const PER_PAGE = 100;
export const MAX_PAGES = 10;
const TIMEOUT_MS = 20_000;
const MAX_BODY = 16 * 1024 * 1024;

/** 그룹/하위그룹/프로젝트 경로(최대 10단) 또는 숫자 프로젝트 id. */
const PROJECT_PATH = /^(?:[0-9]{1,12}|[A-Za-z0-9_.][A-Za-z0-9_.-]{0,99}(?:\/[A-Za-z0-9_.][A-Za-z0-9_.-]{0,99}){1,9})$/;
export const isProjectPath = (v: string): boolean => v.length <= 150 && PROJECT_PATH.test(v) && !v.split("/").some((s) => s === "." || s === "..");

/** 기준 주소 — http(s), 자격 정보·질의·조각 없음. 끝 / 를 뗀 모양을 돌려준다(틀리면 null). 하위 경로(https://host/gitlab)도 된다. */
export function normalizeBaseUrl(v: string): string | null {
  if (v.length > 200) return null;
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  if (u.username !== "" || u.password !== "" || u.search !== "" || u.hash !== "" || v.includes("?") || v.includes("#")) return null;
  if (!/^[A-Za-z0-9._~/-]*$/.test(u.pathname)) return null;
  return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, "")}`;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** GitLab 이슈 JSON 하나 → 이슈. 옛 판에 없는 칸은 기본값(iid 없으면 id, 본문 null → "", 라벨 없음 → []). */
export function glIssueOf(v: unknown, webBase: string): ExtIssue | null {
  if (!isObj(v)) return null;
  const n = typeof v.iid === "number" ? v.iid : typeof v.id === "number" ? v.id : NaN;
  if (!Number.isSafeInteger(n) || n < 1) return null;
  if (typeof v.title !== "string") return null;
  const labels = Array.isArray(v.labels) ? v.labels.map((l) => (typeof l === "string" ? l : isObj(l) && typeof l.name === "string" ? l.name : null)).filter((x): x is string => x !== null) : [];
  return {
    number: n,
    title: v.title,
    body: typeof v.description === "string" ? v.description : "",
    labels,
    url: typeof v.web_url === "string" ? v.web_url : `${webBase}/issues/${n}`,
    updatedAt: typeof v.updated_at === "string" ? v.updated_at : null,
    state: v.state === "closed" ? "closed" : "open",
  };
}

type Http = { ok: true; status: number; text: string } | { ok: false; code: string; message: string; status?: number };

async function readCapped(res: Response, max: number): Promise<string | null> {
  if (res.body === null) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** 한 번 부른다 — 시간 상한·크기 상한·넘김 거절. 실패 문장에는 주소·토큰을 넣지 않는다(상태 코드와 종류만). */
async function request(url: string, token: string | null, o: { method?: "GET" | "POST"; json?: unknown } = {}): Promise<Http> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (token !== null) headers["PRIVATE-TOKEN"] = token;
  if (o.json !== undefined) headers["content-type"] = "application/json";
  let res: Response;
  try {
    res = await fetch(url, { method: o.method ?? "GET", headers, body: o.json === undefined ? undefined : JSON.stringify(o.json), redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    const name = (e as Error).name;
    return name === "TimeoutError" || name === "AbortError" ? { ok: false, code: "TIMEOUT", message: "GitLab 이 시간 안에 답하지 않았다" } : { ok: false, code: "NETWORK", message: "GitLab 에 연결하지 못했다" };
  }
  if (res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400)) {
    await res.body?.cancel().catch(() => {});
    return { ok: false, code: "REDIRECT", status: res.status, message: `GitLab 이 다른 주소로 넘기려 했다(${res.status}) — 토큰이 새지 않게 따라가지 않는다. 기준 주소를 확인하세요` };
  }
  let text: string | null;
  try {
    text = await readCapped(res, MAX_BODY);
  } catch {
    return { ok: false, code: "NETWORK", status: res.status, message: "GitLab 응답을 끝까지 읽지 못했다" };
  }
  if (text === null) return { ok: false, code: "TOO_BIG", status: res.status, message: "GitLab 응답이 너무 크다" };
  if (res.status === 401 || res.status === 403) return { ok: false, code: `HTTP_${res.status}`, status: res.status, message: `GitLab 인증 실패(${res.status}) — 토큰 환경변수와 권한을 확인하세요` };
  if (res.status === 404) return { ok: false, code: "HTTP_404", status: 404, message: "GitLab 프로젝트를 찾지 못했다(404) — 경로·권한을 확인하세요" };
  if (res.status < 200 || res.status >= 300) return { ok: false, code: `HTTP_${res.status}`, status: res.status, message: `GitLab 이 오류로 답했다(${res.status})` };
  return { ok: true, status: res.status, text };
}

const issuesUrl = (baseUrl: string, projectPath: string): string => `${baseUrl}/api/v4/projects/${encodeURIComponent(projectPath)}/issues`;

/**
 * 이슈를 가져온다. 처음(cursor 없음)은 열린 것만, 그다음은 cursor(마지막으로 본 updated_at) 뒤에 바뀐 것을 상태 무관하게 — 닫힌 것도 보여야 닫힘을 안다.
 * 갱신 순(오름차순)으로 받아 페이지 상한에 닿아도 cursor 가 앞으로 가서 다음 번에 이어 읽는다.
 */
export async function fetchIssues(o: { baseUrl: string; projectPath: string; token: string | null; cursor: string | null }): Promise<FetchOutcome> {
  const webBase = `${o.baseUrl}/${o.projectPath}`;
  const issues: ExtIssue[] = [];
  let skipped = 0;
  let cursor = o.cursor;
  let maxAt = o.cursor === null ? Number.NEGATIVE_INFINITY : Date.parse(o.cursor);
  let truncated = false;
  for (let page = 1; ; page++) {
    if (page > MAX_PAGES) {
      truncated = true;
      break;
    }
    const q = new URLSearchParams({ per_page: String(PER_PAGE), page: String(page), order_by: "updated_at", sort: "asc" });
    if (o.cursor === null) q.set("state", "opened");
    else q.set("updated_after", o.cursor);
    const r = await request(`${issuesUrl(o.baseUrl, o.projectPath)}?${q.toString()}`, o.token);
    if (!r.ok) return { ok: false, status: "failed", code: r.code, message: r.message };
    let v: unknown;
    try {
      v = JSON.parse(r.text);
    } catch {
      return { ok: false, status: "failed", code: "BAD_OUTPUT", message: "GitLab 응답을 JSON 으로 읽지 못했다" };
    }
    if (!Array.isArray(v)) return { ok: false, status: "failed", code: "BAD_OUTPUT", message: "GitLab 응답이 목록이 아니다" };
    for (const x of v) {
      const i = glIssueOf(x, webBase);
      if (i === null) {
        skipped++;
        continue;
      }
      issues.push(i);
      const t = i.updatedAt === null ? NaN : Date.parse(i.updatedAt);
      if (Number.isFinite(t) && t > maxAt) {
        maxAt = t;
        cursor = new Date(t).toISOString(); // 서버가 준 글을 그대로 저장·질의에 쓰지 않고 ISO 로 맞춘다
      }
    }
    if (v.length < PER_PAGE) break;
  }
  return { ok: true, issues, cursor, truncated, skipped };
}

/** 외부 이슈에 메모(댓글) 남기기 — 사람이 누를 때만. */
export async function postNote(o: { baseUrl: string; projectPath: string; token: string | null; iid: number; body: string }): Promise<{ ok: true } | { ok: false; message: string }> {
  const r = await request(`${issuesUrl(o.baseUrl, o.projectPath)}/${o.iid}/notes`, o.token, { method: "POST", json: { body: o.body } });
  return r.ok ? { ok: true } : { ok: false, message: r.message };
}
