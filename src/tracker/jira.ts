// Jira Cloud - 사용자가 붙인 사이트에 GET 만 보낸다. 인증 값은 머리에만, 넘김은 따라가지 않는다.
import { workSignal } from "../core/drain.ts";
import { isLoopbackHost } from "../core/url.ts";
import { retryTrackerRead } from "./http.ts";
import type { ExtIssue, FetchOutcome, WriteOutcome } from "./types.ts";

export const PROJECT_KEY = /^[A-Z][A-Z0-9_]{0,49}$/;
const ISSUE_KEY = /^[A-Z][A-Z0-9_]{0,49}-[1-9][0-9]{0,14}$/;
export const MAX_PAGES = 20;
const MAX_BODY = 16 * 1024 * 1024;
const FIELDS = "summary,description,status,labels,updated,assignee";
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Cloud 사이트 루트만. 로컬 모의 서버는 기존 트래커와 같이 loopback http 로 시험한다. */
export function normalizeJiraUrl(v: string): string | null {
  if (v.length > 200) return null;
  try {
    const u = new URL(v);
    if (u.username || u.password || u.search || u.hash || v.includes("?") || v.includes("#") || u.pathname !== "/") return null;
    const cloud = u.protocol === "https:" && u.port === "" && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.atlassian\.net$/.test(u.hostname);
    const local = u.protocol === "http:" && isLoopbackHost(u.hostname);
    return cloud || local ? u.origin : null;
  } catch {
    return null;
  }
}

export type JiraAuth = { email: string; token: string };
/** 쓰기 경로는 이것 하나(ORB-236 - 새 일감 이슈 만들기). 댓글·상태 바꾸기는 보내지 않는다. */
const CREATE_PATH = "/rest/api/3/issue";
type Reply = { ok: true; value: unknown } | { ok: false; code: string; message: string };

/** 경로도 고정된 읽기 목록과 쓰기 하나(새 이슈 만들기 POST /rest/api/3/issue, ORB-236)만 - 잘못 연결한 댓글·상태 변경 호출은 네트워크 전에 막는다. */
export async function jiraRequest(baseUrl: string, path: string, auth: JiraAuth, o: { method?: string; json?: unknown } = {}): Promise<Reply> {
  const write = o.method === "POST";
  if (write ? path !== CREATE_PATH || o.json === undefined : (o.method ?? "GET") !== "GET" || !/^\/rest\/api\/3\/(?:(?:myself|serverInfo|search\/jql)(?:\?|$)|project\/[A-Z][A-Z0-9_]{0,49}$)/.test(path))
    return { ok: false, code: "READ_ONLY", message: "Jira 는 정해진 읽기 요청과 새 이슈 만들기만 보내요" };
  if (normalizeJiraUrl(baseUrl) !== baseUrl) return { ok: false, code: "SITE", message: "Jira Cloud 사이트 주소를 확인하세요" };
  const stop = workSignal();
  if (stop?.aborted) return { ok: false, code: "ABORTED", message: "종료 중이라 Jira 요청을 시작하지 않았어요" };
  try {
    const timeout = AbortSignal.timeout(20_000);
    const res = await retryTrackerRead((init) => fetch(`${baseUrl}${path}`, init), {
      method: o.method ?? "GET",
      headers: { accept: "application/json", authorization: `Basic ${Buffer.from(`${auth.email}:${auth.token}`).toString("base64")}`, ...(write ? { "content-type": "application/json" } : {}) },
      ...(write ? { body: JSON.stringify(o.json) } : {}),
      redirect: "manual",
      signal: stop === undefined ? timeout : AbortSignal.any([timeout, stop]),
    });
    if (res.status !== (write ? 201 : 200)) {
      await res.body?.cancel().catch(() => {});
      const code = String(res.status);
      const retry = res.headers.get("retry-after");
      // 서버가 준 오류 본문·상태 문구·머리를 그대로 돌려주지 않는다.
      const wait = retry !== null && /^\d{1,9}$/.test(retry) ? ` - Retry-After ${Number(retry)}초 뒤 다시 시도하세요` : retry !== null && Number.isFinite(Date.parse(retry)) ? " - Retry-After 에 지정된 시각 뒤 다시 시도하세요" : "";
      const message = res.status === 401 ? "Jira 인증 실패(401) - 이메일·API 토큰 환경변수를 확인하세요"
        : res.status === 403 ? `Jira 권한 없음(403) - 계정의 이슈 ${write ? "만들기" : "읽기"} 권한을 확인하세요`
        : res.status === 404 ? "Jira 사이트 또는 API 경로를 찾지 못했어요(404) - 사이트 주소를 확인하세요"
        : res.status === 429 ? `Jira 속도 제한(429)${wait}`
        : res.status >= 300 && res.status < 400 ? "Jira 가 다른 주소로 넘기려 했어요 - 인증 값이 새지 않게 따라가지 않아요"
        : res.status >= 500 ? `Jira 서버 오류(${res.status}) - 나중에 다시 시도하세요`
        : write ? `Jira 가 이슈 만들기를 거절했어요(${res.status}) - 프로젝트 키와 이슈 종류(Task)를 확인하세요`
        : `Jira 요청 거절(${res.status}) - 프로젝트 키·JQL 을 확인하세요`;
      return { ok: false, code, message };
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = res.body?.getReader();
    if (reader !== undefined) for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY) {
        await reader.cancel().catch(() => {});
        return { ok: false, code: "TOO_BIG", message: "Jira 응답이 너무 커요" };
      }
      chunks.push(value);
    }
    try {
      return { ok: true, value: JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown };
    } catch {
      return { ok: false, code: "BAD_JSON", message: "Jira 응답을 JSON 으로 읽지 못했어요" };
    }
  } catch {
    return { ok: false, code: "NETWORK", message: stop?.aborted ? "종료 신호로 Jira 요청을 중단했어요" : "Jira 에 연결하지 못했거나 시간 안에 응답을 끝까지 읽지 못했어요 - 사이트 주소·연결을 확인하세요" };
  }
}

/** ADF 의 글자만 읽는다. 링크·미디어 주소·marks 는 실행하거나 가져오지 않는다. 깊이·노드 수·글 길이 상한. */
export function adfText(v: unknown): string | null {
  if (v === null) return "";
  if (!isObj(v) || v.type !== "doc" || v.version !== 1 || !Array.isArray(v.content)) return null;
  let nodes = 0;
  let out = "";
  const walk = (node: unknown, depth: number): boolean => {
    if (!isObj(node) || typeof node.type !== "string" || depth > 40 || ++nodes > 20_000) return false;
    if (node.type === "text") {
      if (typeof node.text !== "string") return false;
      out += node.text;
    } else if (node.type === "hardBreak") out += "\n";
    else if ((node.type === "mention" || node.type === "emoji") && isObj(node.attrs)) {
      const t = node.attrs.text ?? node.attrs.shortName;
      if (typeof t === "string") out += t;
    }
    if (node.content !== undefined) {
      if (!Array.isArray(node.content)) return false;
      for (const child of node.content) if (!walk(child, depth + 1)) return false;
    }
    if (["paragraph", "heading", "listItem", "codeBlock", "blockquote", "tableRow"].includes(node.type)) out += "\n";
    // 기존 cleanBody 가 64KB 로 자르기 전에 비밀 전체를 가릴 수 있도록 여기서는 자르지 않는다.
    return out.length <= MAX_BODY;
  };
  return walk(v, 0) ? out.replace(/\n{3,}/g, "\n\n").trimEnd() : null;
}

export function jiraIssueOf(v: unknown, baseUrl: string): ExtIssue | null {
  if (!isObj(v) || typeof v.id !== "string" || v.id.length > 16 || !/^[1-9][0-9]*$/.test(v.id) || !Number.isSafeInteger(Number(v.id))) return null;
  if (typeof v.key !== "string" || !ISSUE_KEY.test(v.key) || !isObj(v.fields)) return null;
  const f = v.fields;
  if (typeof f.summary !== "string" || typeof f.updated !== "string" || f.updated.length > 64 || !Number.isFinite(Date.parse(f.updated))) return null;
  if (!isObj(f.status) || !isObj(f.status.statusCategory)) return null;
  const category = f.status.statusCategory.key;
  if (typeof category !== "string" || !["new", "indeterminate", "done"].includes(category)) return null;
  if (!Array.isArray(f.labels) || !f.labels.every((x) => typeof x === "string")) return null;
  if (f.assignee !== null && (!isObj(f.assignee) || typeof f.assignee.displayName !== "string")) return null;
  const body = adfText(f.description);
  if (body === null) return null;
  return { number: Number(v.id), key: v.key, title: f.summary, body, labels: f.labels as string[], url: `${baseUrl}/browse/${v.key}`, updatedAt: f.updated,
    state: category === "done" ? "closed" : "open", assignee: isObj(f.assignee) ? f.assignee.displayName as string : null };
}

type Check = { ok: true } | { ok: false; code: string; message: string };

/** 로그인된 계정인지 - Jira Cloud 는 틀린 인증을 익명으로 보고 검색에 200 빈 결과를 줄 수 있다(UAT35). */
async function checkAccount(baseUrl: string, auth: JiraAuth): Promise<Check> {
  const me = await jiraRequest(baseUrl, "/rest/api/3/myself", auth);
  if (!me.ok) return me;
  if (!isObj(me.value) || typeof me.value.accountId !== "string" || me.value.accountId === "" || me.value.active !== true)
    return { ok: false, code: "BAD_OUTPUT", message: "Jira 인증 확인 응답의 계정 정보가 없거나 비활성이에요" };
  return { ok: true };
}

/** 프로젝트가 있고 이 계정이 볼 수 있는지 - 없는 프로젝트의 검색도 200 빈 결과라 "가져올 것 없음"과 구분하지 못한다(UAT35). */
async function checkProject(baseUrl: string, auth: JiraAuth, key: string): Promise<Check> {
  const p = await jiraRequest(baseUrl, `/rest/api/3/project/${key}`, auth);
  if (!p.ok) return p.code === "404" ? { ok: false, code: "404", message: `Jira 프로젝트 ${key} 를 찾지 못했거나 이 계정에 볼 권한이 없어요 - 프로젝트 키를 확인하세요` } : p;
  if (!isObj(p.value) || p.value.key !== key) return { ok: false, code: "BAD_OUTPUT", message: `Jira 프로젝트 ${key} 확인 응답의 모양이 잘못됐어요` };
  return { ok: true };
}

/** 모든 페이지를 검증한 뒤에만 성공. 중간 실패·상한·토큰 반복이면 부분 목록도 반영하지 않는다. 매번 전체 필터를 읽어 닫힘도 본다.
 * 검색 전에 계정(그리고 프로젝트 키 방식이면 프로젝트)을 확인한다 - 익명·없는 프로젝트의 빈 결과를 성공으로 치지 않는다. */
export async function fetchJiraIssues(o: { baseUrl: string; jql: string; auth: JiraAuth; projectKey?: string }): Promise<FetchOutcome> {
  const account = await checkAccount(o.baseUrl, o.auth);
  if (!account.ok) return { ...account, status: "failed" };
  if (o.projectKey !== undefined) {
    const project = await checkProject(o.baseUrl, o.auth, o.projectKey);
    if (!project.ok) return { ...project, status: "failed" };
  }
  const issues = new Map<number, ExtIssue>();
  const keys = new Set<string>();
  const tokens = new Set<string>();
  let next: string | null = null;
  const bad = (message: string): FetchOutcome => ({ ok: false, status: "failed", code: "BAD_OUTPUT", message });
  for (let page = 0; page < MAX_PAGES; page++) {
    const q = new URLSearchParams({ jql: o.jql, maxResults: "100", fields: FIELDS });
    if (next !== null) q.set("nextPageToken", next);
    const r = await jiraRequest(o.baseUrl, `/rest/api/3/search/jql?${q}`, o.auth);
    if (!r.ok) return { ...r, status: "failed" };
    const v = r.value;
    if (!isObj(v) || !Array.isArray(v.issues) || v.issues.length > 100 || typeof v.isLast !== "boolean") return bad("Jira 검색 응답에 이슈 목록·마지막 페이지 표시가 없거나 페이지 크기가 잘못됐어요");
    for (const row of v.issues) {
      const i = jiraIssueOf(row, o.baseUrl);
      if (i === null || issues.has(i.number) || keys.has(i.key as string)) return bad("Jira 이슈의 필수 칸이 없거나 모양·중복 키가 잘못됐어요 - 이슈를 그대로 둬요");
      issues.set(i.number, i);
      keys.add(i.key as string);
    }
    if (v.isLast) return { ok: true, issues: [...issues.values()], cursor: null, truncated: false, skipped: 0 };
    if (typeof v.nextPageToken !== "string" || v.nextPageToken.length === 0 || v.nextPageToken.length > 4096 || tokens.has(v.nextPageToken)) return bad("Jira 다음 페이지 표시가 없거나 반복돼요");
    next = v.nextPageToken;
    tokens.add(next);
  }
  return bad("Jira 페이지 상한(20쪽)에 닿았어요 - 프로젝트나 JQL 범위를 줄이세요. 이슈를 그대로 둬요");
}

export type JiraProbe = { at: string; ok: boolean; code: string; message: string; serverVersion: string | null; readOnly: true };

export async function probeJira(o: { baseUrl: string; auth: JiraAuth; now: () => Date; projectKey?: string }): Promise<JiraProbe> {
  const result = (ok: boolean, code: string, message: string, serverVersion: string | null = null): JiraProbe => ({ at: o.now().toISOString(), ok, code, message, serverVersion, readOnly: true });
  const account = await checkAccount(o.baseUrl, o.auth);
  if (!account.ok) return result(false, account.code, account.message);
  const server = await jiraRequest(o.baseUrl, "/rest/api/3/serverInfo", o.auth);
  if (!server.ok) return result(false, server.code, server.message);
  if (!isObj(server.value) || server.value.deploymentType !== "Cloud" || typeof server.value.version !== "string") return result(false, "BAD_OUTPUT", "Jira Cloud 서버 정보의 모양이 잘못됐어요 - 사이트 주소를 확인하세요");
  if (o.projectKey !== undefined) {
    const project = await checkProject(o.baseUrl, o.auth, o.projectKey);
    if (!project.ok) return result(false, project.code, project.message, server.value.version);
  }
  return result(true, "OK", `Jira Cloud 인증·서버 정보${o.projectKey === undefined ? "" : "·프로젝트"} 확인 완료(읽기만)`, server.value.version);
}

/** 새 이슈 하나 만들기(ORB-236). 본문은 글자 문단만(ADF). 결과: created(키·주소) · failed(분명히 안 만들어짐 - 4xx·보내기 전 거절) · unknown(보냈는지·만들어졌는지 모름 - 연결 끊김·5xx·응답 모양). */
export async function createJiraIssue(o: { baseUrl: string; auth: JiraAuth; projectKey: string; summary: string; text: string; link?: string | null }): Promise<WriteOutcome> {
  if (!PROJECT_KEY.test(o.projectKey)) return { ok: false, sent: false, message: "Jira 프로젝트 키 모양이 아니에요" };
  // 줄마다 문단. Orbit 링크가 든 줄은 그 주소 부분만 눌러지는 링크(link mark)로 - 글자 주소는 ADF 에서 링크가 되지 않는다.
  const para = (l: string) => {
    const at = o.link ? l.indexOf(o.link) : -1;
    if (o.link == null || at < 0) return { type: "paragraph", content: [{ type: "text", text: l }] };
    return { type: "paragraph", content: [...(at > 0 ? [{ type: "text", text: l.slice(0, at) }] : []), { type: "text", text: o.link, marks: [{ type: "link", attrs: { href: o.link } }] }] };
  };
  const doc = { type: "doc", version: 1, content: o.text.split("\n").filter((l) => l !== "").map(para) };
  const r = await jiraRequest(o.baseUrl, CREATE_PATH, o.auth, { method: "POST", json: { fields: { project: { key: o.projectKey }, summary: o.summary, description: doc, issuetype: { name: "Task" } } } });
  if (!r.ok) return { ok: false, sent: ["NETWORK", "BAD_JSON", "TOO_BIG"].includes(r.code) || /^5\d\d$/.test(r.code), message: r.message };
  const v = r.value;
  if (!isObj(v) || typeof v.key !== "string" || !ISSUE_KEY.test(v.key) || typeof v.id !== "string" || !/^[1-9][0-9]{0,15}$/.test(v.id)) return { ok: false, sent: true, message: "Jira 가 만든 이슈의 키를 읽지 못했어요 - Jira 에서 확인하세요" };
  return { ok: true, number: Number(v.id), key: v.key, url: `${o.baseUrl}/browse/${v.key}` };
}
