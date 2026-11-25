// GitLab 어댑터 - REST v4 를 Node fetch 로 부른다(자식 프로세스 없음). 구버전 GitLab 도 읽는다: 없는 칸은 기본값.
// 토큰은 부르는 쪽이 환경변수에서 읽어 넘긴 값을 PRIVATE-TOKEN 머리로만 쓴다 - 주소·로그·오류 문장에 넣지 않는다.
// 다른 주소로 넘기는 응답(3xx)은 따라가지 않는다(따라가면 토큰 머리가 다른 서버로 간다).
// 이 PC 밖 평문 http 기준 주소는 트래커 설정 allowPlainHttp 가 있어야 부른다(core/url.ts - 토큰이 암호화 없이 나간다).
import { PLAIN_HTTP_BLOCKED, sendBlockReason } from "../core/url.ts";
import { workSignal } from "../core/drain.ts";
import { retryTrackerRead } from "./http.ts";
import type { ExtIssue, FetchOutcome, WriteOutcome } from "./types.ts";

export const PER_PAGE = 100;
/** 한 번 가져오기에서 읽는 페이지 수 상한(넘으면 truncated - 다음 가져오기가 이어 읽는다). */
export const MAX_PAGES = 10;
/**
 * 지난 가져오기가 끝까지 읽었을 때 다음 가져오기는 cursor 보다 이만큼 앞에서 다시 읽는다(겹침). 같은 iid 는 한 번만 쓴다.
 * 이유: updated_at 은 고친 순간에 찍히고 저장(커밋)은 조금 뒤라, 우리가 읽은 뒤에야 보이는 "더 이른 시각"의 이슈가 있을 수 있다.
 */
export const OVERLAP_MS = 5 * 60_000;
const TIMEOUT_MS = 20_000;
const MAX_BODY = 16 * 1024 * 1024;

/** 그룹/하위그룹/프로젝트 경로(최대 10단) 또는 숫자 프로젝트 id. */
const PROJECT_PATH = /^(?:[0-9]{1,12}|[A-Za-z0-9_.][A-Za-z0-9_.-]{0,99}(?:\/[A-Za-z0-9_.][A-Za-z0-9_.-]{0,99}){1,9})$/;
export const isProjectPath = (v: string): boolean => v.length <= 150 && PROJECT_PATH.test(v) && !v.split("/").some((s) => s === "." || s === "..");

/** 기준 주소 - http(s), 자격 정보·질의·조각 없음. 끝 / 를 뗀 모양을 돌려준다(틀리면 null). 하위 경로(https://host/gitlab)도 된다. */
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

/**
 * GitLab 이슈 JSON 하나 → 이슈. 옛 판에 없는 칸은 기본값(본문 null → "", 라벨 없음 → []).
 * 번호는 프로젝트 안 번호 iid 만 쓴다 - 전역 id 로 대신하면 그 숫자로 댓글(notes)을 달 때 다른 이슈에 달린다(6단 #41). iid 가 없으면 건너뛴다.
 */
export function glIssueOf(v: unknown, webBase: string): ExtIssue | null {
  if (!isObj(v)) return null;
  const n = v.iid;
  if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 1) return null;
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

/** 평문 http 규칙·시간 상한·크기 상한·넘김 거절. 실패 문장에는 주소·토큰을 넣지 않는다(상태 코드와 종류만). 기능 확인(gitlab-probe.ts)도 이 길로만 부른다. */
export async function request(url: string, token: string | null, o: { method?: "GET" | "POST"; json?: unknown; allowPlainHttp?: boolean } = {}): Promise<Http> {
  const stop = workSignal();
  if (stop?.aborted) return { ok: false, code: "ABORTED", message: "종료 중이라 GitLab 요청을 시작하지 않았어요" };
  if (sendBlockReason(url, o.allowPlainHttp === true) !== null) return { ok: false, code: "PLAIN_HTTP", message: `GitLab 기준 주소가 ${PLAIN_HTTP_BLOCKED}` };
  const headers: Record<string, string> = { accept: "application/json" };
  if (token !== null) headers["PRIVATE-TOKEN"] = token;
  if (o.json !== undefined) headers["content-type"] = "application/json";
  let res: Response;
  try {
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    res = await retryTrackerRead((init) => fetch(url, init), {
      method: o.method ?? "GET", headers, body: o.json === undefined ? undefined : JSON.stringify(o.json),
      redirect: "manual", signal: stop === undefined ? timeout : AbortSignal.any([timeout, stop]),
    });
  } catch (e) {
    if (stop?.aborted) return { ok: false, code: "ABORTED", message: "종료 신호로 GitLab 요청을 중단했어요" };
    const name = (e as Error).name;
    return name === "TimeoutError" || name === "AbortError" ? { ok: false, code: "TIMEOUT", message: "GitLab 이 시간 안에 답하지 않았어요" } : { ok: false, code: "NETWORK", message: "GitLab에 연결하지 못했어요. 트래커 화면에서 주소와 연결 상태를 확인해 주세요." };
  }
  if (res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400)) {
    await res.body?.cancel().catch(() => {});
    return { ok: false, code: "REDIRECT", status: res.status, message: `GitLab 이 다른 주소로 넘기려 했어요(${res.status}) - 토큰이 새지 않게 따라가지 않아요. 기준 주소를 확인하세요` };
  }
  let text: string | null;
  try {
    text = await readCapped(res, MAX_BODY);
  } catch {
    return { ok: false, code: "NETWORK", status: res.status, message: "GitLab 응답을 끝까지 읽지 못했어요" };
  }
  if (text === null) return { ok: false, code: "TOO_BIG", status: res.status, message: "GitLab 응답이 너무 커요" };
  if (res.status === 401 || res.status === 403) return { ok: false, code: `HTTP_${res.status}`, status: res.status, message: `GitLab 이 토큰을 받지 않았어요(${res.status}). 트래커 화면에서 토큰 환경변수 이름과 토큰 권한을 확인해 주세요.` }; // ORB-432 F11
  if (res.status === 404) return { ok: false, code: "HTTP_404", status: 404, message: "GitLab 프로젝트를 찾지 못했어요(404). 트래커 화면에서 프로젝트 경로와 토큰 권한을 확인해 주세요." };
  if (res.status < 200 || res.status >= 300) return { ok: false, code: `HTTP_${res.status}`, status: res.status, message: `GitLab 이 오류로 답했어요(${res.status})` };
  return { ok: true, status: res.status, text };
}

const issuesUrl = (baseUrl: string, projectPath: string): string => `${baseUrl}/api/v4/projects/${encodeURIComponent(projectPath)}/issues`;
const msOf = (v: unknown): number => (typeof v === "string" && v.length <= 64 ? Date.parse(v) : Number.NaN);
const isoOf = (ms: number): string => new Date(ms).toISOString();

/**
 * 창(한 순간 묶음) 안에서 요청 상한에 닿아 멈췄을 때의 cursor - `<창 시작 ISO>|c=<created_after ISO 또는 ->|p=<쪽>`.
 * 창 시작만 저장하면 다음 가져오기가 창을 처음부터 다시 읽어, 창이 한 번의 상한보다 크면 영영 그 창을 못 벗어난다(리뷰 r1).
 * 우리만 쓰고 읽는 값이다. 모양이 틀리면 창 정보 없이 읽는다(시각을 못 읽으면 처음부터 - 더 읽을 뿐 놓치지 않는다).
 */
const ISO_MS = String.raw`\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z`;
const WIN_CURSOR = new RegExp(String.raw`^(${ISO_MS})\|c=(${ISO_MS}|-)\|p=([1-9]\d{0,8})$`);
const PLAIN_CURSOR = new RegExp(`^${ISO_MS}$`);
type WinPos = { created: number | null; page: number };
function cursorOf(cursor: string): { start: number; win: WinPos | null } {
  const m = WIN_CURSOR.exec(cursor);
  if (m === null) return { start: PLAIN_CURSOR.test(cursor) ? Date.parse(cursor) : Number.NaN, win: null }; // Date.parse 는 엉뚱한 글도 시각으로 읽는다 - 우리가 쓴 모양만
  const start = Date.parse(m[1] as string);
  const created = m[2] === "-" ? null : Date.parse(m[2] as string);
  if (!Number.isFinite(start) || (created !== null && !Number.isFinite(created))) return { start: Number.NaN, win: null };
  return { start, win: { created, page: Number(m[3]) } };
}
const winCursor = (from: number, w: WinPos): string => `${isoOf(from)}|c=${w.created === null ? "-" : isoOf(w.created)}|p=${w.page}`;

/**
 * 이슈를 가져온다. 처음(cursor 없음)은 열린 것만, 그다음은 cursor 근처부터 바뀐 것을 상태 무관하게 - 닫힌 것도 보여야 닫힘을 안다.
 *
 * 페이지 넘김(6단 #41 - GitLab 문서 직접 대조, docs/research/gateway-api-check-2026-10-15.md): `updated_after` 는 "on or after"(같은 시각 포함),
 * 이슈 목록의 keyset 페이지(`pagination=keyset`)는 GitLab 18.3 부터라 옛 판에는 없다. 그래서 page 오프셋 대신 **우리가 updated_at 으로 keyset** 을 한다:
 *  · 한 묶음(100개)을 읽으면 다음 요청은 page=1 · updated_after=(그 묶음의 가장 늦은 시각 − 1ms) - 읽는 사이 앞쪽 이슈가 갱신돼 뒤로 가도
 *    오프셋처럼 한 칸 밀려 다른 이슈를 건너뛰지 않는다. 경계(같은 시각)의 이슈는 다시 오고 iid 로 한 번만 쓴다.
 *  · 한 묶음이 모두 1ms 안이라 앞으로 못 가면(100개 넘게 같은 순간에 바뀜) 그 1~2ms 창(updated_after·updated_before)만 created_at 으로 keyset 한다.
 *    created_at 까지 100개 넘게 같으면 그 작은 창 안에서만 오프셋으로 넘긴다(남은 한계 - 아래 truncated 와 별개로 결과 note 에 적는다).
 *  · 서버가 updated_after 를 무시하면(아주 옛 판 - 거른 결과에 더 이른 이슈가 섞임) 오프셋으로 넘긴다.
 *  · 끝까지 읽으면 cursor = 본 가장 늦은 시각. 요청 상한에 닿으면(truncated) cursor = 다 읽은 경계(그보다 이른 것은 모두 읽음) - 다음은 겹침 없이 거기서 잇는다.
 *    창 안에서 멈췄으면 창 안 위치(created_after·쪽)까지 cursor 에 적어 다음 번이 그 자리에서 잇는다(창 cursor - 겹침 없이).
 *    끝까지 읽은 다음 번은 cursor − OVERLAP_MS 부터(늦게 저장된 이슈를 놓치지 않게).
 */
export async function fetchIssues(o: { baseUrl: string; projectPath: string; token: string | null; cursor: string | null; overlapMs?: number; allowPlainHttp?: boolean }): Promise<FetchOutcome> {
  const webBase = `${o.baseUrl}/${o.projectPath}`;
  const first = o.cursor === null;
  const parsed = first ? { start: Number.NaN, win: null } : cursorOf(o.cursor as string);
  const start = parsed.start;
  /** 이보다 이른 updated_at 은 모두 읽었다(포함 경계). null 이면 처음부터. 창 cursor 면 겹침 없이 그 창에서 잇는다. */
  let lower: number | null = Number.isFinite(start) ? start - (parsed.win !== null ? 0 : Math.max(0, o.overlapMs ?? OVERLAP_MS)) : null;
  let maxAt = Number.isFinite(start) ? start : Number.NEGATIVE_INFINITY;
  const byIid = new Map<number, ExtIssue>();
  const badIds = new Set<number>();
  let badAnon = 0;
  let mode: "keyset" | "window" | "offset" = "keyset";
  let page = 1;
  /** created_at keyset 창(한 순간에 100개 넘게 바뀐 때). */
  let win: { from: number; to: number; created: number | null; page: number } | null = null;
  let crowded = false;
  if (parsed.win !== null && Number.isFinite(start)) {
    mode = "window";
    win = { from: start, to: start + 2, created: parsed.win.created, page: parsed.win.page };
    crowded = parsed.win.page > 1; // 지난번에 창 안 오프셋으로 넘기던 중
  }
  let requests = 0;
  let complete = false;

  /** 한 묶음을 받아 iid 로 합친다. 돌려주는 값: 묶음 안 가장 늦은 updated·created, 거른 범위보다 이른 것이 섞였는가. */
  const take = (rows: unknown[], floorUpdated: number | null, floorCreated: number | null): { top: number; topCreated: number; ignored: boolean } => {
    let top = Number.NEGATIVE_INFINITY;
    let topCreated = Number.NEGATIVE_INFINITY;
    let ignored = false;
    for (const x of rows) {
      const i = glIssueOf(x, webBase);
      if (i === null) {
        // 겹쳐 읽어 같은 줄이 다시 와도 한 번만 센다(전역 id 가 있으면 그것으로 - 번호로는 쓰지 않는다).
        if (isObj(x) && typeof x.id === "number") badIds.add(x.id);
        else badAnon++;
        continue;
      }
      const t = msOf(i.updatedAt);
      const c = isObj(x) ? msOf(x.created_at) : Number.NaN;
      if (Number.isFinite(t)) {
        top = Math.max(top, t);
        maxAt = Math.max(maxAt, t);
        if (floorUpdated !== null && t < floorUpdated - 1) ignored = true;
      }
      if (Number.isFinite(c)) {
        topCreated = Math.max(topCreated, c);
        if (floorCreated !== null && c < floorCreated - 1) ignored = true;
      }
      const prev = byIid.get(i.number);
      if (prev === undefined || !(msOf(prev.updatedAt) > t)) byIid.set(i.number, i); // 같은 이슈는 더 늦게 바뀐 모양으로
    }
    return { top, topCreated, ignored };
  };

  while (requests < MAX_PAGES) {
    const q = new URLSearchParams({ per_page: String(PER_PAGE), sort: "asc" });
    if (first) q.set("state", "opened");
    if (mode === "window" && win !== null) {
      q.set("order_by", "created_at");
      q.set("updated_after", isoOf(win.from));
      q.set("updated_before", isoOf(win.to));
      if (win.created !== null) q.set("created_after", isoOf(win.created));
      q.set("page", String(win.page));
    } else {
      q.set("order_by", "updated_at");
      if (lower !== null) q.set("updated_after", isoOf(lower));
      q.set("page", String(page));
    }
    requests++;
    const r = await request(`${issuesUrl(o.baseUrl, o.projectPath)}?${q.toString()}`, o.token, { allowPlainHttp: o.allowPlainHttp });
    if (!r.ok) return { ok: false, status: "failed", code: r.code, message: r.message };
    let v: unknown;
    try {
      v = JSON.parse(r.text);
    } catch {
      return { ok: false, status: "failed", code: "BAD_OUTPUT", message: "GitLab 응답을 JSON 으로 읽지 못했어요" };
    }
    if (!Array.isArray(v)) return { ok: false, status: "failed", code: "BAD_OUTPUT", message: "GitLab 응답이 목록이 아니에요" };
    const full = v.length >= PER_PAGE;

    if (mode === "window" && win !== null) {
      const got = take(v, win.from, win.page === 1 ? win.created : null);
      if (!full) {
        // 이 창(한 순간)은 다 읽었다 - 창 끝 다음부터 다시 updated_at keyset.
        lower = win.to;
        win = null;
        mode = "keyset";
        page = 1;
        continue;
      }
      if (!got.ignored && Number.isFinite(got.topCreated) && (win.created === null || got.topCreated - 1 > win.created)) {
        win.created = got.topCreated - 1;
        win.page = 1;
      } else {
        crowded = true; // 만든 시각까지 100개 넘게 같다(또는 서버가 created_after 를 모른다) - 이 작은 창 안에서만 오프셋
        win.page++;
      }
      continue;
    }

    const got = take(v, mode === "keyset" && page === 1 ? lower : null, null);
    if (!full) {
      complete = true;
      break;
    }
    if (mode === "offset") {
      page++;
      continue;
    }
    if (got.ignored || !Number.isFinite(got.top)) {
      // 서버가 updated_after 를 모르거나(아주 옛 판) 시각 칸이 없다 - 시각으로 넘길 수 없으니 오프셋으로(예전 방식).
      mode = "offset";
      page = 2;
      continue;
    }
    if (lower === null || got.top - 1 > lower) {
      lower = got.top - 1; // keyset 한 걸음: 경계(같은 시각)는 다시 오고 iid 로 한 번만 쓴다
      page = 1;
      continue;
    }
    // 한 묶음이 모두 [lower, lower+1ms] 안 - 그 창을 created_at 으로 읽는다(창 끝은 넉넉히 +2ms, 겹친 것은 iid 로 한 번만).
    mode = "window";
    win = { from: lower, to: lower + 2, created: null, page: 1 };
  }

  const truncated = !complete;
  let cursor: string | null;
  if (complete) cursor = Number.isFinite(maxAt) ? isoOf(maxAt) : o.cursor;
  else {
    // 다 읽은 경계 - 창 안에서 멈췄으면 창 시작 + 창 안 위치(다음 번이 그 자리에서 잇는다), 아니면 지금 lower.
    // 이미 지난번에 지나간 곳보다 뒤로 가지 않는다(겹침 구간만 읽다 멈춘 경우 - 그때 창 위치는 버리고 지난 cursor 시각에서 잇는다).
    const frontier = mode === "window" && win !== null ? win.from : mode === "keyset" ? lower : null;
    if (frontier === null) cursor = o.cursor;
    else if (mode === "window" && win !== null && !(Number.isFinite(start) && win.from < start)) cursor = winCursor(win.from, win);
    else cursor = isoOf(Number.isFinite(start) ? Math.max(frontier, start) : frontier);
  }
  const issues = [...byIid.values()];
  const out: FetchOutcome = { ok: true, issues, cursor, truncated, skipped: badIds.size + badAnon };
  if (crowded) out.note = "같은 순간에 바뀌고 만들어진 이슈가 100개를 넘어서 그 부분은 차례로 넘겨 읽었어요. 읽는 사이에 그중 하나가 바뀌면 한 개를 놓칠 수 있어요";
  return out;
}

/** 외부 이슈에 메모(댓글) 남기기 - 사람이 누를 때만. iid 는 프로젝트 안 번호다(전역 id 가 아니다). */
export async function postNote(o: { baseUrl: string; projectPath: string; token: string | null; iid: number; body: string; allowPlainHttp?: boolean }): Promise<{ ok: true } | { ok: false; message: string }> {
  const r = await request(`${issuesUrl(o.baseUrl, o.projectPath)}/${o.iid}/notes`, o.token, { method: "POST", json: { body: o.body }, allowPlainHttp: o.allowPlainHttp });
  return r.ok ? { ok: true } : { ok: false, message: r.message };
}

/** 새 이슈 하나(ORB-236) - 쓰기 경로는 POST /api/v4/projects/<path>/issues 하나. */
export async function createGitLabIssue(o: { baseUrl: string; projectPath: string; token: string | null; title: string; description: string; allowPlainHttp?: boolean }): Promise<WriteOutcome> {
  if (!isProjectPath(o.projectPath)) return { ok: false, sent: false, message: "GitLab 프로젝트 경로 모양을 확인하세요" };
  // 종료 신호를 요청 전에 직접 본다 - request 의 ABORTED 는 보내기 전·중을 가리지 못한다(Codex r2).
  if (workSignal()?.aborted) return { ok: false, sent: false, message: "종료 중이라 GitLab 이슈를 만들지 않았어요" };
  const r = await request(issuesUrl(o.baseUrl, o.projectPath), o.token, { method: "POST", json: { title: o.title, description: o.description }, allowPlainHttp: o.allowPlainHttp });
  // 분명히 안 만들어진 것만 failed: 평문 http 막힘(보내기 전)·넘김 응답·4xx. 연결 끊김·시간 초과·5xx·201 뒤 본문 끊김은 모름.
  if (!r.ok) return { ok: false, sent: !(r.code === "PLAIN_HTTP" || r.code === "REDIRECT" || (r.status !== undefined && r.status >= 400 && r.status < 500)), message: r.message };
  let v: unknown;
  try { v = JSON.parse(r.text); } catch { v = null; }
  const n = isObj(v) ? v.iid : undefined;
  if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 1) return { ok: false, sent: true, message: "GitLab 이 만든 이슈 번호를 읽지 못했어요 - GitLab 에서 확인하세요" };
  return { ok: true, number: n, key: `#${n}`, url: isObj(v) && typeof v.web_url === "string" ? v.web_url : null };
}
