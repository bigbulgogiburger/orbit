import type { BrainProfile } from "./types.ts";

export const MODEL_ADDRESS_FORMAT = "주소는 http:// 또는 https:// 로 시작하는 300자 이하 주소를 써 주세요";
export const MODEL_ADDRESS_SECRET = "주소는 사용자 정보·질의·조각 없이 적어 주세요 - API 키는 시크릿 저장소에 넣어 주세요";

export function modelAddress(raw: string): URL | null {
  if (raw.length > 300 || !/^https?:\/\/[^/?#\s\\][^\s\\]*$/i.test(raw)) return null;
  try { return new URL(raw); } catch { return null; }
}

export function hasModelAddressSecrets(raw: string, url: URL): boolean {
  // URL의 search/hash와 username은 빈 구분자를 숨긴다.
  return /[?#]/.test(raw) || /^https?:\/\/[^/\\]*@/i.test(raw) || url.username !== "" || url.password !== "";
}

/** 옛 설정의 주소는 공개 목록에서만 정리한다. 실행과 키 목적지는 저장된 주소로 확인한다. */
export function publicBrainProfile(p: BrainProfile): BrainProfile {
  const raw = p.options?.baseUrl;
  if (p.kind !== "orbit" || raw === undefined) return p;
  const url = typeof raw === "string" ? modelAddress(raw) : null;
  const options = { ...p.options };
  if (typeof raw !== "string" || url === null) delete options.baseUrl;
  else if (hasModelAddressSecrets(raw, url)) options.baseUrl = url.origin + url.pathname;
  return { ...p, options };
}
