// 해시 길(#/projects/…) 해석 — React 없는 순수 함수(test/web 이 직접 읽는다). 확장자 있는 id 가 서버에서 404 나지 않게 해시로 다닌다.
// 잘못 인코딩된 길(%·%E0 …)은 던지지 않는다 — 길은 '없는 화면', 바깥에서 온 링크(알림 ref)는 링크 없이 카드만.

export type RouteMatch = { name: string; params: Record<string, string>; query: URLSearchParams; path: string };

const ROUTES: [string, string][] = [
  ["home", "/"],
  ["home", "/now"],
  ["approvals", "/approvals"],
  ["approval", "/approvals/:id"],
  ["projects", "/projects"],
  ["project", "/projects/:id"],
  ["repo", "/projects/:id/repos/:root"],
  ["work", "/work"],
  ["workItem", "/work/:id"],
  ["goals", "/goals"],
  ["sism", "/sism"],
  ["org", "/org"],
  ["agent", "/agents/:id"],
  ["runs", "/runs"],
  ["heartbeat", "/heartbeat"],
  ["brains", "/brains"],
  ["settings", "/settings"],
  ["budget", "/budget"],
  ["memory", "/memory"],
  ["skills", "/skills"],
  ["skillDraft", "/skills/drafts/:id"],
  ["exec", "/exec"],
  ["execAdd", "/exec/new"],
  ["channels", "/channels"],
  ["trackers", "/trackers"],
  ["observe", "/observe"],
  ["observeAdd", "/observe/new"],
];

/** decodeURIComponent 가 못 읽으면(URIError) null. */
export function safeDecode(s: string): string | null {
  try {
    return decodeURIComponent(s);
  } catch {
    return null;
  }
}

/** "#/agents/abc?x=1" → 길 이름·매개변수. #/ 와 빈 해시는 홈, 맞는 길이 없거나 못 읽으면 notFound. 던지지 않는다. */
export function parseHash(hash: string): RouteMatch {
  const raw = hash.replace(/^#/, "");
  const [pathPart = "", q = ""] = raw.split("?");
  const path = pathPart === "" ? "/" : pathPart;
  const query = new URLSearchParams(q);
  const segs: string[] = [];
  for (const s of path.split("/").filter(Boolean)) {
    const d = safeDecode(s);
    if (d === null) return { name: "notFound", params: {}, query, path };
    segs.push(d);
  }
  for (const [name, pattern] of ROUTES) {
    const parts = pattern.split("/").filter(Boolean);
    if (parts.length !== segs.length) continue;
    const params: Record<string, string> = {};
    let ok = true;
    parts.forEach((p, i) => {
      if (!ok) return;
      const s = segs[i] as string;
      if (p.startsWith(":")) params[p.slice(1)] = s;
      else if (p !== s) ok = false;
    });
    if (ok) return { name, params, query, path };
  }
  return { name: "notFound", params: {}, query, path };
}

/** run id 모양 — 승인 요청의 근거 run 링크와 실행 화면이 같은 검사를 쓴다. */
export const RUN_ID_RE = /^run-[A-Za-z0-9-]{1,80}$/;
/** 실행 화면이 가리킬 run(#/runs?run=<id>, ORB-200 R1). asked = 주소에 run 이 있음, id = 모양이 맞을 때만(틀리면 null — 서버에 묻지 않는다). */
export type RunFocus = { asked: boolean; id: string | null };
export function runFocusOf(query: URLSearchParams): RunFocus {
  const v = query.get("run");
  return { asked: v !== null, id: v !== null && RUN_ID_RE.test(v) ? v : null };
}

/** 바깥에서 온 링크(알림 ref·주의 항목) → 앱 안 링크. "#/" 로 시작하고 아는 길로 읽히는 것만, 아니면 null. */
export function inAppHref(ref: string | null | undefined): string | null {
  if (typeof ref !== "string" || !ref.startsWith("#/")) return null;
  return parseHash(ref).name === "notFound" ? null : ref;
}

/** "#/agents/<id>" 의 에이전트 id. 다른 길이거나 못 읽으면 null. */
export function agentIdOfHref(href: string | null | undefined): string | null {
  if (typeof href !== "string") return null;
  const r = parseHash(href);
  return r.name === "agent" ? (r.params.id ?? null) : null;
}

/**
 * 지금 해시의 질의 칸만 바꾼 새 해시(ORB-262) — 화면에서 고른 값(프로젝트·검색어·탭·달)을 주소에 남겨 뒤로가기로 돌아와도 그대로.
 * 값이 null·빈 글이면 그 칸을 뺀다. 길(경로)은 그대로.
 */
export function withQuery(hash: string, patch: Record<string, string | null>): string {
  const raw = hash.replace(/^#/, "");
  const i = raw.indexOf("?");
  const path = (i < 0 ? raw : raw.slice(0, i)) || "/";
  const query = new URLSearchParams(i < 0 ? "" : raw.slice(i + 1));
  for (const [k, v] of Object.entries(patch)) {
    if (v === null || v === "") query.delete(k);
    else query.set(k, v);
  }
  const q = query.toString();
  return `#${path}${q ? `?${q}` : ""}`;
}
