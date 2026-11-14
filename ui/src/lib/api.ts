// API 부르기 — 옛 web/lib.js 의 api() 를 그대로 옮겼다.
// 바꾸는 요청은 늘 JSON 본문 + CSRF 머리(X-Orbit-CSRF). 401 이면 로그인 전 화면으로.
import { deployErrorText } from "./deploy-text.ts";

export class ApiError extends Error {
  status: number;
  code: string;
  detail: unknown;
  constructor(status: number, err?: { message?: string; code?: string; detail?: unknown }) {
    // 배포 오류 코드는 여기서 한 번에 번역한다(토스트·ErrorState·카드 적용 오류가 모두 지난다). code 필드는 그대로.
    super(err?.message !== undefined ? deployErrorText(err.message) : `요청 실패(${status})`);
    this.status = status;
    this.code = err?.code ?? "ERROR";
    this.detail = err?.detail;
  }
}

export const NETWORK_ERROR_TEXT = "Orbit 에 연결하지 못했어요 — 다시 연결되면 한 번 더 해 주세요";
/** fetch 가 응답 없이 던진 오류(브라우저의 TypeError "Failed to fetch" 등)를 사람이 읽을 글로(ORB-208). 다른 오류는 그대로. */
export function networkErrorOf(e: unknown): unknown {
  return e instanceof TypeError ? new Error(NETWORK_ERROR_TEXT) : e;
}

let csrf: string | null = null;
export const setCsrf = (t: string) => {
  csrf = t;
};
let onUnauthed = () => {};
let onSessionChanged = () => {};
/** 서버가 SESSION_CHANGED(다른 탭에서 로그인이 바뀜)로 막았을 때 부를 함수(ORB-245) — main.tsx 가 정한다. */
export const setOnSessionChanged = (f: () => void) => {
  onSessionChanged = f;
};
export const setOnUnauthed = (f: () => void) => {
  onUnauthed = f;
};

export async function api<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  const mutating = method !== "GET";
  const headers: Record<string, string> = { Accept: "application/json" };
  if (mutating) {
    headers["Content-Type"] = "application/json";
    headers["X-Orbit-CSRF"] = csrf ?? "";
  }
  let r: Response;
  try {
    r = await fetch(path, { method, headers, credentials: "same-origin", body: mutating ? JSON.stringify(body ?? {}) : undefined });
  } catch (e) {
    throw networkErrorOf(e);
  }
  let v: { error?: { message?: string; code?: string; detail?: unknown } } | null = null;
  try {
    v = await r.json();
  } catch {
    v = null;
  }
  if (r.status === 401) {
    onUnauthed();
    throw new ApiError(401, v?.error);
  }
  if (r.status === 403 && v?.error?.code === "SESSION_CHANGED") onSessionChanged();
  if (!r.ok) throw new ApiError(r.status, v?.error);
  return v as T;
}

export const get = <T = unknown>(p: string) => api<T>("GET", p);
export const post = <T = unknown>(p: string, b?: unknown) => api<T>("POST", p, b);
export const put = <T = unknown>(p: string, b?: unknown) => api<T>("PUT", p, b);
export const del = <T = unknown>(p: string) => api<T>("DELETE", p, {});
export const enc = encodeURIComponent;
