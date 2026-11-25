// GitLab 기능 확인(ORB-16) - 버전·API 판(v3/v4)·기능별(이슈·MR·MR 댓글·커밋 상태·파이프라인) 사용 가능 여부를 읽기 요청(GET)으로만 본다.
// 기능마다 available·unavailable·unknown 과 이유. 모르는 것(인증 실패·연결 실패·모양이 다른 응답·앞 단계 실패)은 unknown - 있다고도 없다고도 치지 않는다.
// 쓰기 권한(댓글·상태 남기기)은 써 보지 않는다 - 써 보면 서버에 흔적이 남는다. 그래서 write 는 늘 unknown.
// 호스트 없이 도는 git 범위 경로(검사·카드·적용·머지 게이트)는 이 결과를 보지 않는다 - 8.11 미만(합의안 v0.5 7장)이면 그 경로만 약속한다.
import type { GitLabApiVersion } from "../contract/adapter.ts";
import { request } from "./gitlab.ts";

export const GITLAB_CAPS = ["issues", "mergeRequests", "mrNotes", "commitStatus", "pipelines"] as const;
export type GitLabCap = (typeof GITLAB_CAPS)[number];
export type CapState = "available" | "unavailable" | "unknown";
export type CapResult = { state: CapState; reason: string };
export type GitLabProbe = {
  at: string;
  apiVersion: GitLabApiVersion;
  /** 서버가 /version 으로 알려 준 버전(다듬은 글자). /version 이 없거나 못 읽으면 null. */
  serverVersion: string | null;
  /** true = 8.11 미만이거나 그럴 수 있다(v3 인데 버전 모름) - MR·파이프라인 연동을 약속하지 않고 git 범위 경로로. null = API 를 몰라 판단 못 함. */
  gitRangeOnly: boolean | null;
  project: CapResult;
  caps: Record<GitLabCap, CapResult>;
  /** 쓰기 권한 - 써 보지 않는다. */
  write: "unknown";
  notes: string[];
};

type Http = Awaited<ReturnType<typeof request>>;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
function parsed(r: Http): unknown {
  if (!r.ok) return undefined;
  try {
    return JSON.parse(r.text);
  } catch {
    return undefined;
  }
}

/** 서버가 준 버전 글자 - 숫자.숫자 로 시작하는 것만, 쓸 수 있는 글자만 40자까지. */
function versionText(v: unknown): string | null {
  if (!isObj(v) || typeof v.version !== "string") return null;
  const t = v.version.trim();
  return /^\d{1,3}\.\d{1,3}[0-9A-Za-z.+-]{0,34}$/.test(t) ? t : null;
}

/** 8.11 미만이면 git 범위 경로만(합의안 v0.5 7장). v3 인데 버전을 모르면(8.13 전에는 /version 이 없다) 그럴 수 있어 true. v4 는 9.0 부터. API 를 모르면 null. */
export function gitRangeOnlyOf(api: GitLabApiVersion, version: string | null): boolean | null {
  if (api === "unknown") return null;
  const m = version === null ? null : /^(\d+)\.(\d+)/.exec(version);
  if (m === null) return api === "v3";
  const major = Number(m[1]);
  const minor = Number(m[2]);
  return major < 8 || (major === 8 && minor < 11);
}

/** 실패한 요청의 이유 - 상태 코드와 종류만(주소·토큰 없음). */
function failReason(r: Http): string {
  if (r.ok) return "";
  if (r.code === "PLAIN_HTTP") return r.message;
  if (r.status === 401) return "인증 실패(401) - 토큰 환경변수를 확인하세요";
  if (r.code === "REDIRECT") return `다른 주소로 넘기려 했어요(${r.status}) - 따라가지 않아요`;
  if (r.code === "TIMEOUT") return "시간 안에 답하지 않았어요";
  if (r.code === "NETWORK") return "연결하지 못했어요";
  return `${r.code}${r.status === undefined ? "" : `(${r.status})`}`;
}

const posInt = (v: unknown): boolean => typeof v === "number" && Number.isSafeInteger(v) && v > 0;
/** 기능별 목록 한 줄의 최소 모양 - v3·v4 둘 다 있는 칸만(id 와 그 기능의 고유 칸). 빈 목록은 GitLab 이 정상으로 돌려줄 수 있어 모양을 묻지 않는다. */
const ROW_SHAPE: Record<GitLabCap, (x: Record<string, unknown>) => boolean> = {
  issues: (x) => posInt(x.id) && typeof x.title === "string",
  mergeRequests: (x) => posInt(x.id) && typeof x.title === "string",
  mrNotes: (x) => posInt(x.id) && typeof x.body === "string",
  commitStatus: (x) => posInt(x.id) && typeof x.status === "string",
  pipelines: (x) => posInt(x.id) && typeof x.status === "string",
};

/** 목록을 돌려줘야 하는 GET 의 결과 → 기능 상태. 배열이어도 줄이 그 기능의 모양이 아니면(오류를 배열로 감싼 프록시 등) 모름. 프로젝트를 읽었을 때만 404 를 "엔드포인트 없음"으로 본다. */
function listCap(r: Http, cap: GitLabCap): { cap: CapResult; rows: unknown[] | null } {
  if (r.ok) {
    const v = parsed(r);
    if (!Array.isArray(v)) return { cap: { state: "unknown", reason: "응답이 GitLab 목록 모양이 아니에요" }, rows: null };
    if (!v.every((x) => isObj(x) && ROW_SHAPE[cap](x))) return { cap: { state: "unknown", reason: "목록의 줄이 GitLab 모양이 아니에요" }, rows: null };
    return { cap: { state: "available", reason: `읽힘(${r.status})` }, rows: v };
  }
  if (r.status === 404) return { cap: { state: "unavailable", reason: "엔드포인트가 없어요(404)" }, rows: null };
  if (r.status === 403) return { cap: { state: "unavailable", reason: "권한이 없거나 기능이 꺼져 있어요(403)" }, rows: null };
  return { cap: { state: "unknown", reason: failReason(r) }, rows: null };
}

const unknownAll = (reason: string): Record<GitLabCap, CapResult> =>
  Object.fromEntries(GITLAB_CAPS.map((k) => [k, { state: "unknown", reason }])) as Record<GitLabCap, CapResult>;

export async function probeGitLab(o: { baseUrl: string; projectPath: string; token: string | null; allowPlainHttp?: boolean; now?: () => Date }): Promise<GitLabProbe> {
  const at = (o.now ?? (() => new Date()))().toISOString();
  const get = (url: string): Promise<Http> => request(url, o.token, { allowPlainHttp: o.allowPlainHttp });
  const root = (v: "v3" | "v4"): string => `${o.baseUrl}/api/${v}`;
  const proj = (v: "v3" | "v4"): string => `${root(v)}/projects/${encodeURIComponent(o.projectPath)}`;
  const notes: string[] = [];

  // ── 판·버전: /api/v4/version → /api/v3/version → (8.13 전이라 /version 이 없으면) 프로젝트가 열리는 판
  let api: GitLabApiVersion = "unknown";
  let serverVersion: string | null = null;
  let project: Record<string, unknown> | null = null;
  let projectWhy = "";
  const v4 = await get(`${root("v4")}/version`);
  if (!v4.ok && v4.code === "PLAIN_HTTP") {
    const why = failReason(v4);
    return { at, apiVersion: "unknown", serverVersion: null, gitRangeOnly: null, project: { state: "unknown", reason: why }, caps: unknownAll(why), write: "unknown", notes };
  }
  const v4Version = versionText(parsed(v4));
  if (v4Version !== null) {
    api = "v4";
    serverVersion = v4Version;
  } else if (!v4.ok && v4.status === 404) {
    const v3Version = versionText(parsed(await get(`${root("v3")}/version`)));
    if (v3Version !== null) {
      api = "v3";
      serverVersion = v3Version;
    }
  }
  const tryProject = async (v: "v3" | "v4"): Promise<boolean> => {
    const r = await get(proj(v));
    const p = parsed(r);
    if (isObj(p) && typeof p.id === "number") {
      project = p;
      return true;
    }
    // 판을 몰라 v4 → v3 를 차례로 물을 때, 앞 판의 인증 실패(401) 같은 이유를 뒤 판의 404(그 판이 없음)가 덮지 않게 한다.
    const why = r.ok ? "응답이 GitLab 프로젝트 모양이 아니에요" : r.status === 404 ? "프로젝트를 찾지 못했어요(404) - 경로·권한을 확인하세요" : failReason(r);
    if (projectWhy === "" || r.ok || r.status !== 404) projectWhy = why;
    return false;
  };
  if (api !== "unknown") await tryProject(api);
  else {
    for (const v of ["v4", "v3"] as const) {
      if (await tryProject(v)) {
        api = v;
        break;
      }
    }
  }
  const gitRangeOnly = gitRangeOnlyOf(api, serverVersion);
  if (api === "v3") notes.push("이 Orbit 의 이슈 가져오기와 댓글은 v4 경로만 불러요. 그래서 이 서버에서는 가져오기가 안 돼요. 호스트 없이 도는 git 범위 경로는 그대로 써요");
  if (gitRangeOnly === true) notes.push(`GitLab 8.11 미만${serverVersion === null ? "일 수 있어요. 서버가 버전을 알려 주지 않아요" : "이에요"}. MR 과 파이프라인 연동은 약속하지 않아요. 검사와 카드, 머지 게이트는 git 범위 경로로 써요`);
  notes.push("댓글이나 상태를 남기는 쓰기 권한은 써 보지 않았어요. 써 보면 서버에 흔적이 남아요");
  const p = project as Record<string, unknown> | null;
  if (api === "unknown" || p === null) {
    const why = `프로젝트를 읽지 못해 확인하지 못했어요${projectWhy === "" ? "" : ` - ${projectWhy}`}`;
    return { at, apiVersion: api, serverVersion, gitRangeOnly, project: { state: "unknown", reason: projectWhy === "" ? "API 판을 알 수 없어요" : projectWhy }, caps: unknownAll(why), write: "unknown", notes };
  }

  // ── 기능별(프로젝트를 읽은 뒤라 404 는 "엔드포인트 없음")
  const base = proj(api);
  const issues = listCap(await get(`${base}/issues?per_page=1`), "issues").cap;
  const mr = listCap(await get(`${base}/merge_requests?per_page=1`), "mergeRequests");
  let mrNotes: CapResult;
  if (mr.cap.state !== "available") mrNotes = mr.cap.state === "unavailable" ? { state: "unavailable", reason: "MR 을 쓸 수 없어요" } : { state: "unknown", reason: "MR 목록을 읽지 못해 확인하지 못했어요" };
  else {
    // v4 는 프로젝트 안 번호(iid), v3 는 전역 id 로 MR 을 가리킨다.
    const first = mr.rows?.[0];
    const key = isObj(first) ? (api === "v4" ? first.iid : first.id) : undefined;
    mrNotes = typeof key === "number" && Number.isSafeInteger(key) && key > 0 ? listCap(await get(`${base}/merge_requests/${key}/notes?per_page=1`), "mrNotes").cap : { state: "unknown", reason: "MR 이 하나도 없어 확인하지 못했어요" };
  }
  let commitStatus: CapResult;
  const branch = typeof p.default_branch === "string" && p.default_branch !== "" ? p.default_branch : null;
  if (branch === null) commitStatus = { state: "unknown", reason: "기본 branch 가 없어(빈 저장소) 확인하지 못했어요" };
  else {
    const b = await get(`${base}/repository/branches/${encodeURIComponent(branch)}`);
    const bv = parsed(b);
    const sha = isObj(bv) && isObj(bv.commit) && typeof bv.commit.id === "string" && /^[0-9a-f]{40}$/.test(bv.commit.id) ? bv.commit.id : null;
    commitStatus = sha === null ? { state: "unknown", reason: `기본 branch 머리 커밋을 읽지 못해 확인하지 못했어요${b.ok ? "" : ` - ${failReason(b)}`}` } : listCap(await get(`${base}/repository/commits/${sha}/statuses?per_page=1`), "commitStatus").cap;
  }
  const pipelines = listCap(await get(`${base}/pipelines?per_page=1`), "pipelines").cap;
  return {
    at,
    apiVersion: api,
    serverVersion,
    gitRangeOnly,
    project: { state: "available", reason: "읽힘" },
    caps: { issues, mergeRequests: mr.cap, mrNotes, commitStatus, pipelines },
    write: "unknown",
    notes,
  };
}
