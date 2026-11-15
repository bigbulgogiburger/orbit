// 일감 목록 줄의 제목 보이기(ORB-295 S18) — React 없는 순수 함수(시험이 직접 import).

/**
 * 관측 일감 제목은 '관측: ERROR request failed method=GET path=/api/…' 처럼 앞부분이 같아, 좁은 화면에서 두 줄로 잘리면 서로 구별되지 않는다.
 * 경로(path=·url=·첫 /경로)가 있으면 그것을 맨 앞으로 뺀다. 원문 제목은 바꾸지 않는다(툴팁·상세는 그대로).
 */
export function workTitleView(title: string): string {
  if (!title.startsWith("관측: ")) return title;
  const body = title.slice("관측: ".length);
  const m = /\b(?:path|url|uri|route|endpoint)=["']?([^\s"',]+)/i.exec(body) ?? /(?:^|\s)(\/[^\s"',]+)/.exec(body);
  return m ? `관측 ${m[1]} · ${body}` : title;
}
