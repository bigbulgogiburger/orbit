// API 부르기 — 옛 web/lib.js 의 api() 를 그대로 옮겼다.
// 바꾸는 요청은 늘 JSON 본문 + CSRF 머리(X-Orbit-CSRF). 401 이면 로그인 전 화면으로.
import { deployErrorText } from "./deploy-text.ts";
import { splitCode } from "./plain.ts";

export class ApiError extends Error {
  status: number;
  code: string;
  detail: unknown;
  /** 번역 전 서버 메시지 — 화면이 거절 종류(예: STALE_JOB_CONFIG)를 알아야 다음 길 버튼을 그린다(ORB-232). 보이는 글은 message. */
  raw: string;
  /** 서버 글 앞에 붙어 있던 막힘 코드(ESTOP·BUDGET_HARD 등) — 보이는 글에서는 떼고, 다음 길을 고를 때 쓴다(ORB-260). */
  hint: string | null;
  constructor(status: number, err?: { message?: string; code?: string; detail?: unknown }) {
    // 배포 오류 코드는 여기서 한 번에 번역한다(토스트·ErrorState·카드 적용 오류가 모두 지난다). code 필드는 그대로.
    // 남은 "<코드>: <이유>" 의 코드는 화면 글에서 뗀다(ORB-260) — 원문은 raw 에.
    super(err?.message !== undefined ? splitCode(deployErrorText(err.message)).text : `요청 실패(${status})`);
    // 코드만 온 글("ESTOP" — 배포 입장 거절)도 막힘 코드로 친다. 아니면 다음 길(하트비트) 단추가 빠진다(ORB-314 재확인 9·10).
    this.hint = err?.message !== undefined ? (splitCode(err.message).code ?? (/^[A-Z][A-Z0-9_]{2,59}$/.test(err.message) ? err.message : null)) : null;
    this.raw = err?.message ?? "";
    this.status = status;
    this.code = err?.code ?? "ERROR";
    this.detail = err?.detail;
  }
}

export const NETWORK_ERROR_TEXT = "Orbit 에 연결하지 못했어요 - 다시 연결되면 한 번 더 해 주세요";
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
/** 읽은 응답이 다른 사람 것이었다 — 로그인이 바뀌었는지 다시 확인한다(띠는 main.tsx 가 판정). */
export const recheckSession = () => onSessionChanged();
let mutationBlock: () => string | null = () => null;
/**
 * 바꾸는 요청을 보내기 전에 막을 이유(묶음 1) — main.tsx 가 "다른 탭에서 로그인이 바뀌었으면 막는다" 로 정한다.
 * 화면 단추 하나하나가 놓쳐도(이미 열린 확인창·서버 권한 값으로 켠 단추) 옛 탭의 바꾸는 요청은 여기서 보내지 않는다. 읽기는 막지 않는다.
 */
export const setMutationBlock = (f: () => string | null) => {
  mutationBlock = f;
};
export const setOnUnauthed = (f: () => void) => {
  onUnauthed = f;
};
let readerBlock: (reader: string | null) => string | null = () => null;
/**
 * 응답을 받기 전에 버릴 이유(ORB-276) — 서버가 응답마다 누구 기준으로 만들었는지(X-Orbit-Person)를 싣는다.
 * main.tsx 가 "이 탭 사람 것이 아니면 띠를 먼저 띄우고 버린다" 로 정한다. 띠가 먼저 뜨므로 읽기 훅도 결과를 넣지 않는다 —
 * 다른 사람 기준의 권한 값·403 때문에 작성 중인 폼이 사라지지 않게. 세션 다시 읽기(readSession)만 이 검사를 건너뛴다.
 */
export const setReaderBlock = (f: (reader: string | null) => string | null) => {
  readerBlock = f;
};

export async function api<T = unknown>(method: string, path: string, body?: unknown, opts?: { anyReader?: boolean; signal?: AbortSignal }): Promise<T> {
  const mutating = method !== "GET";
  const blocked = mutating ? mutationBlock() : null;
  if (blocked !== null) throw new ApiError(403, { code: "SESSION_CHANGED", message: blocked });
  const headers: Record<string, string> = { Accept: "application/json" };
  if (mutating) {
    headers["Content-Type"] = "application/json";
    headers["X-Orbit-CSRF"] = csrf ?? "";
  }
  let r: Response;
  try {
    r = await fetch(path, { method, headers, credentials: "same-origin", body: mutating ? JSON.stringify(body ?? {}) : undefined, signal: opts?.signal });
  } catch (e) {
    throw networkErrorOf(e);
  }
  const foreign = opts?.anyReader === true ? null : readerBlock(r.headers.get("X-Orbit-Person"));
  if (foreign !== null) throw new ApiError(403, { code: "SESSION_CHANGED", message: foreign });
  let v: { error?: { message?: string; code?: string; detail?: unknown } } | null = null;
  try {
    v = await r.json();
  } catch {
    if (r.ok) opts?.signal?.throwIfAborted();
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

export const get = <T = unknown>(p: string, signal?: AbortSignal) => api<T>("GET", p, undefined, { signal });
/** 지금 이 브라우저 쿠키의 세션 — 다른 탭에서 로그인이 바뀌었는지 보려고 읽으니 응답 주인 검사를 건너뛴다(ORB-276). */
export const readSession = <T = unknown>() => api<T>("GET", "/api/session", undefined, { anyReader: true });
export const post = <T = unknown>(p: string, b?: unknown) => api<T>("POST", p, b);
export const put = <T = unknown>(p: string, b?: unknown) => api<T>("PUT", p, b);
export const del = <T = unknown>(p: string) => api<T>("DELETE", p, {});
export const enc = encodeURIComponent;
