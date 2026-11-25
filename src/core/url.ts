// 바깥으로 보내는 주소의 평문 http 규칙 - 알림 창구(telegram·slack·webhook)·트래커(GitLab)·orbit 두뇌 다섯 곳이 함께 쓴다.
// 모듈끼리 import 하지 않으니 코어에 하나만 둔다(6단 #41). https 가 기본이다. http 는
//  (a) 이 PC 안(loopback: 127.0.0.0/8·::1·localhost)이면 허용하고,
//  (b) 그 밖은 그 항목에 allowPlainHttp: true 를 명시했을 때만 허용한다(폐쇄망 옛 GitLab 등 - 호스트 독립 제약 때문에 막아 버리지 않는다).
// 켜는 권한은 부르는 쪽(API)이 본다. 여기서 만드는 문장에는 주소를 넣지 않는다(경로·주소 자체에 토큰이 들어 있을 수 있다).

/** https · 이 PC 안 http · 명시로 허용한 평문 http · 막힌 평문 http. */
export type PlainHttp = "https" | "loopback" | "allowed" | "blocked";

/** 이 PC 안 주소인가 - URL 파서가 맞춘 호스트 이름만 본다(127.1·0x7f.1 같은 표기는 파서가 127.0.0.1 로 맞춘다). */
export function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (h === "localhost" || h === "[::1]" || h === "::1") return true;
  const m = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  return m !== null && m.slice(1).every((x) => Number(x) <= 255);
}

/** 주소 → 평문 여부. http(s) 가 아니면 null(부르는 쪽이 다른 스킴을 거절한다). */
export function plainHttpOf(u: URL, allowPlainHttp: boolean): PlainHttp | null {
  if (u.protocol === "https:") return "https";
  if (u.protocol !== "http:") return null;
  if (isLoopbackHost(u.hostname)) return "loopback";
  return allowPlainHttp ? "allowed" : "blocked";
}

/** 주소 글 → 평문 여부(주소가 아니거나 http(s) 가 아니면 null). */
export function plainHttpOfText(raw: string, allowPlainHttp: boolean): PlainHttp | null {
  try {
    return plainHttpOf(new URL(raw), allowPlainHttp);
  } catch {
    return null;
  }
}

/** 막힌 평문 http 를 사람에게 보이는 이유. */
export const PLAIN_HTTP_BLOCKED = "평문 http 주소라 보내지 않았어요. 토큰·내용이 암호화 없이 나가요. https 로 바꿔 주세요. 폐쇄망 등 꼭 필요할 때만 그 설정의 allowPlainHttp 를 켜요. 켜는 일은 owner 만 할 수 있어요";
/** 명시로 허용한 평문 http 경고(목록·검진·감사에 쓴다). */
export const PLAIN_HTTP_WARNING = "평문 http - 토큰·내용이 암호화 없이 나가요(allowPlainHttp 켜짐)";

/** 보내기 직전 검사 - 보내도 되면 null, 아니면 이유(주소는 넣지 않는다). */
export function sendBlockReason(raw: string, allowPlainHttp: boolean): string | null {
  const p = plainHttpOfText(raw, allowPlainHttp);
  if (p === null) return "http(s) 주소가 아니에요";
  return p === "blocked" ? PLAIN_HTTP_BLOCKED : null;
}
