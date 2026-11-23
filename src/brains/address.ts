export const MODEL_ADDRESS_FORMAT = "주소는 http:// 또는 https:// 로 시작하는 300자 이하 주소를 써 주세요";
export const MODEL_ADDRESS_SECRET = "주소는 사용자 정보·질의·조각 없이 적어 주세요 - API 키는 시크릿 저장소에 넣어 주세요";

export function modelAddress(raw: string): URL | null {
  if (raw.length > 300) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" || url.protocol === "http:" ? url : null;
  } catch { return null; }
}

export function hasModelAddressSecrets(raw: string, url: URL): boolean {
  // URL drops an empty user-info marker, so check the original authority too.
  const authority = /^[\x00-\x20]*https?:[/\\]*([^/\\?#]*)/i.exec(raw.replace(/[\t\r\n]/g, ""))?.[1];
  return url.search !== "" || url.hash !== "" || url.username !== "" || url.password !== "" || authority?.includes("@") === true;
}

type AddressWarning = "query" | "hidden";
type AddressProfile = { kind: string; options: Record<string, unknown> };

/** 공개 응답의 주소는 표시용이다. 실행과 키 목적지는 저장된 주소로 확인한다. */
export function publicBrainProfile<P extends AddressProfile>(p: P): P & { baseUrlWarning?: AddressWarning } {
  const raw = p.options?.baseUrl;
  if (raw == null) return p;
  const url = typeof raw === "string" ? modelAddress(raw) : null;
  const options = { ...p.options };
  if (typeof raw !== "string" || url === null) {
    delete options.baseUrl;
    return { ...p, options, baseUrlWarning: "hidden" };
  }
  if (!hasModelAddressSecrets(raw, url)) return p;
  options.baseUrl = url.origin + url.pathname;
  return { ...p, options, baseUrlWarning: url.search !== "" ? "query" : "hidden" };
}

/** An edit can echo the public address. Only restore the server's own stored value. */
export function keepDisplayedAddress<P extends AddressProfile>(p: P, before: AddressProfile | undefined): P {
  if (!before || before.kind !== p.kind) return p;
  const displayed = publicBrainProfile(before);
  if (!displayed.baseUrlWarning || (p.options.baseUrl ?? undefined) !== displayed.options.baseUrl) return p;
  return { ...p, options: { ...p.options, baseUrl: before.options.baseUrl } };
}
