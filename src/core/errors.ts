// 거절 오류 — 규칙상 못 하는 일을 코드와 함께 알린다. 웹은 code 로 HTTP 상태를, CLI 는 종료 코드를 고른다.
export type ErrorCode =
  | "BAD_INPUT" // 입력 모양이 틀림(400)
  | "NOT_FOUND" // 없음(404)
  | "CONFLICT" // 지금 상태와 부딪힘 — 버전 불일치·이미 집힘·전이 불가(409)
  | "FORBIDDEN" // 권한·정책이 막음(403)
  | "HOLD" // 증거가 모자라 보류(409) — fail-closed
  | "UNAVAILABLE"; // 도구·두뇌·창구를 쓸 수 없음(503)

export class OrbitError extends Error {
  readonly code: ErrorCode;
  readonly detail: Record<string, unknown>;
  constructor(code: ErrorCode, message: string, detail: Record<string, unknown> = {}) {
    super(message);
    this.code = code;
    this.detail = detail;
  }
}

export const HTTP_OF: Readonly<Record<ErrorCode, number>> = { BAD_INPUT: 400, NOT_FOUND: 404, CONFLICT: 409, FORBIDDEN: 403, HOLD: 409, UNAVAILABLE: 503 };

const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/;
/**
 * 글의 보이는 순서를 뒤집거나(방향 제어) 보이지 않게 끼는 글자 — 결정 카드 제목을 눈속임하는 데 쓰인다.
 * 폭 없는 공백·단어 이음(U+200B·U+2060~U+2064)·소프트 하이픈(U+00AD)·방향 표시·BOM·한글 채움 문자. 이모지·일부 문자의 이음(U+200C·U+200D)은 허용.
 */
const INVISIBLE = /[\u00ad\u115f\u1160\u180e\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\u3164\ufeff\uffa0]/;

/** 사람이 적는 글 칸 검사 — 길이·제어 문자. 여러 줄(본문)은 multiline 으로 줄바꿈을 허용한다. */
export function text(v: unknown, what: string, o: { min?: number; max?: number; multiline?: boolean } = {}): string {
  if (typeof v !== "string") throw new OrbitError("BAD_INPUT", `${what}: 글로 적어 주세요`);
  const s = o.multiline === true ? v.replace(/\r\n/g, "\n") : v.trim();
  const min = o.min ?? 1;
  const max = o.max ?? 200;
  if (s.length < min || s.length > max) throw new OrbitError("BAD_INPUT", `${what}: ${min}~${max}자로 적어 주세요`);
  if (CONTROL.test(s) || (o.multiline !== true && /[\r\n\t]/.test(s))) throw new OrbitError("BAD_INPUT", `${what} 에 제어 문자가 있어요`);
  if (INVISIBLE.test(s)) throw new OrbitError("BAD_INPUT", `${what} 에 보이지 않는 방향·폭 문자가 있어요`);
  return s;
}

export function optText(v: unknown, what: string, o: { max?: number; multiline?: boolean } = {}): string | null {
  if (v === undefined || v === null || v === "") return null;
  return text(v, what, { ...o, min: 1 });
}

export function oneOfValue<T extends string>(v: unknown, xs: readonly T[], what: string): T {
  if (typeof v !== "string" || !(xs as readonly string[]).includes(v)) throw new OrbitError("BAD_INPUT", `${what}: ${xs.join("·")} 중에서 골라 주세요`);
  return v as T;
}

export function intIn(v: unknown, what: string, min: number, max: number): number {
  const n = typeof v === "string" && /^-?\d+$/.test(v) ? Number(v) : v;
  if (typeof n !== "number" || !Number.isInteger(n) || n < min || n > max) throw new OrbitError("BAD_INPUT", `${what}: ${min}~${max} 사이 정수로 적어 주세요`);
  return n;
}

export function numIn(v: unknown, what: string, min: number, max: number): number {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  if (typeof n !== "number" || !Number.isFinite(n) || n < min || n > max) throw new OrbitError("BAD_INPUT", `${what}: ${min}~${max} 사이 숫자로 적어 주세요`);
  return n;
}

export const isId = (v: unknown): v is string => typeof v === "string" && /^[a-z]{1,12}-[0-9a-z]{1,12}-[0-9a-f]{8}$/.test(v);

export function idOf(v: unknown, what: string): string {
  if (!isId(v)) throw new OrbitError("BAD_INPUT", `${what} 주소가 올바르지 않아요`);
  return v;
}
