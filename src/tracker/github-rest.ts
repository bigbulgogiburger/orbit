// 토큰 인증은 고정 GitHub API 에 직접 보낸다. gh 자식·넘김·서버 오류 본문은 사용하지 않는다.
import { workSignal } from "../core/drain.ts";
import { ghIssueOf, isRepo, LIST_LIMIT } from "./github.ts";
import { retryTrackerRead } from "./http.ts";
import type { ExtIssue, FetchOutcome, WriteOutcome } from "./types.ts";
import { githubIssueUrl } from "./web-links.ts";

/** 토큰 거절(401·403) 문장 하나 - 가져오기 실패와 연결 확인이 같은 말을 해 트래커 줄에 한 줄로 보인다(ORB-292 S67).
 * 버튼 이름(넣기·바꾸기)은 토큰 유무에 따라 바뀌니 박지 않는다(S68). */
export const githubTokenRejected = (status: number): string => `GitHub 이 토큰을 받아들이지 않았어요(HTTP ${status}) - 트래커 줄의 토큰 칸에서 새 토큰을 넣어 주세요`;

type Reply = { ok: true; v: unknown } | { ok: false; message: string; status?: number };
export async function githubRequest(path: string, token: string, body?: unknown): Promise<Reply> {
  if (!/^repos\/[A-Za-z0-9-]+\/[A-Za-z0-9._-]+(?:\/(?:issues|pulls|commits)(?:[/?][A-Za-z0-9._~/?=&-]*)?)?$/.test(path))
    return { ok: false, message: "허용되지 않은 GitHub API 경로예요" };
  const stop = workSignal();
  if (stop?.aborted) return { ok: false, message: "종료 중이라 GitHub 요청을 시작하지 않았어요" };
  try {
    const timeout = AbortSignal.timeout(20_000);
    const res = await retryTrackerRead((init) => fetch(`https://api.github.com/${path}`, init), {
      method: body === undefined ? "GET" : "POST",
      headers: { accept: "application/vnd.github+json", authorization: `Bearer ${token}`, "x-github-api-version": "2022-11-28", ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: "manual", signal: stop === undefined ? timeout : AbortSignal.any([timeout, stop]),
    });
    if (!res.ok) { await res.body?.cancel().catch(() => {}); return { ok: false, status: res.status, message: res.status === 401 || res.status === 403 ? githubTokenRejected(res.status) : `GitHub 요청 실패(HTTP ${res.status}) - 저장소·토큰 권한을 확인하세요` }; }
    const reader = res.body?.getReader();
    if (!reader) return { ok: false, message: "GitHub 응답이 비어 있어요" };
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const r = await reader.read();
        if (r.done) break;
        size += r.value.byteLength;
        if (size > 16 * 1024 * 1024) { await reader.cancel(); return { ok: false, message: "GitHub 응답이 너무 커요" }; }
        chunks.push(r.value);
      }
    } finally { reader.releaseLock(); }
    return { ok: true, v: JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown };
  } catch { return { ok: false, message: "GitHub 연결·응답을 읽지 못했어요" }; }
}
const restIssue = (v: unknown): ExtIssue | null => {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  const r = v as Record<string, unknown>;
  if (r.pull_request !== undefined) return null;
  return ghIssueOf({ ...r, url: r.html_url, updatedAt: r.updated_at });
};
export async function githubList(repo: string, token: string): Promise<FetchOutcome> {
  if (!isRepo(repo)) return { ok: false, status: "failed", code: "REPO", message: "GitHub 저장소 모양을 확인하세요" };
  // issues REST 는 PR 도 섞는다. 최대 10쪽을 읽어 실제 이슈 100개까지 채운다.
  const issues: ExtIssue[] = [];
  let skipped = 0;
  for (let page = 1; page <= 10; page++) {
    const r = await githubRequest(`repos/${repo}/issues?state=open&per_page=100&page=${page}`, token);
    if (!r.ok) return { ok: false, status: "failed", code: "GITHUB", message: r.message };
    if (!Array.isArray(r.v)) return { ok: false, status: "failed", code: "OUTPUT", message: "GitHub 이슈 응답이 목록이 아니에요" };
    for (const x of r.v) {
      const i = restIssue(x);
      if (i === null) { if (!(typeof x === "object" && x !== null && "pull_request" in x)) skipped++; }
      else issues.push(i);
      if (issues.length >= LIST_LIMIT) return { ok: true, issues, skipped, cursor: null, truncated: true };
    }
    if (r.v.length < 100) return { ok: true, issues, skipped, cursor: null, truncated: false };
  }
  return { ok: true, issues, skipped, cursor: null, truncated: true };
}
export async function githubView(repo: string, n: number, token: string): Promise<{ ok: true; issue: ExtIssue } | { ok: false; message: string }> {
  const r = await githubRequest(`repos/${repo}/issues/${n}`, token);
  if (!r.ok) return r;
  const issue = restIssue(r.v);
  return issue !== null && issue.number === n ? { ok: true, issue } : { ok: false, message: "GitHub 이슈 응답 모양이 틀려요" };
}
export async function githubComment(repo: string, n: number, token: string, body: string): Promise<{ ok: true } | { ok: false; message: string }> {
  const r = await githubRequest(`repos/${repo}/issues/${n}/comments`, token, { body });
  return r.ok ? { ok: true } : r;
}
/** 새 이슈 하나(ORB-236) - 쓰기 경로는 POST repos/<repo>/issues 하나. */
export async function githubCreate(repo: string, token: string, title: string, body: string): Promise<WriteOutcome> {
  if (!isRepo(repo)) return { ok: false, sent: false, message: "GitHub 저장소 모양을 확인하세요" };
  const r = await githubRequest(`repos/${repo}/issues`, token, { title, body });
  if (!r.ok) return { ok: false, sent: r.status === undefined || r.status >= 500, message: r.message };
  const v = r.v as Record<string, unknown> | null;
  const n = v?.number;
  if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 1) return { ok: false, sent: true, message: "GitHub 가 만든 이슈 번호를 읽지 못했어요 - GitHub 에서 확인하세요" };
  return { ok: true, number: n, key: `#${n}`, url: typeof v?.html_url === "string" ? v.html_url : githubIssueUrl(repo, n) };
}
