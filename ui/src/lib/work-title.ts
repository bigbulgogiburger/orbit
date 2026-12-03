// 일감 목록 줄의 제목 보이기(ORB-295 S18) - React 없는 순수 함수(시험이 직접 import).

/** 모니터링 이슈의 연속 지문 자리표만 접어요. 저장 제목과 다른 이슈 제목은 그대로예요. */
export function collapseWorkTitle(title: string): string {
  return /^(?:관측|모니터링): /.test(title) ? title.replace(/…(?:[ \t]+…)+/g, "…") : title;
}

/**
 * 관측 일감 제목은 '관측: ERROR request failed method=GET path=/api/…' 처럼 앞부분이 같아, 좁은 화면에서 두 줄로 잘리면 서로 구별되지 않는다.
 * 경로(path=·url=·첫 /경로)가 있으면 목록의 맨 앞으로 뺀다. 저장 제목은 그대로 둔다.
 */
export function workTitleView(title: string): string {
  const head = /^(?:관측|모니터링): /.exec(title)?.[0];
  if (head === undefined) return title;
  const body = collapseWorkTitle(title).slice(head.length).replace(/(^|\s)([\w.-]+)=…(?=$|[\s,;)])/g, "$1$2: …");
  const m = /\b(?:path|url|uri|route|endpoint)=["']?([^\s"',]+)/i.exec(body) ?? /(?:^|\s)(\/[^\s"',]+)/.exec(body);
  return m ? `모니터링 ${m[1]} · ${body}` : head + body;
}

/** 관측 일감의 원천 이름표(ssh …·CloudWatch …) - 없으면 '관측'. 목록 칩·상세 출처가 같은 말을 쓴다. */
export function observeSourceLabel(labels: readonly string[]): string {
  return labels.find((l) => l.startsWith("ssh ") || l.startsWith("CloudWatch ")) ?? "모니터링";
}

/**
 * 일감 상세 '출처' 줄(ORB-302 1) - 관측 일감의 내부 지문(`observe:<64자 hex>`)은 사람이 읽을 수 없어 '관측 원천 <이름> · 같은 에러 묶음'으로 보이고,
 * 원문은 `raw` 로 따로 돌려 '자세히' 안에 둔다. 관측이 아니면 지금처럼 출처·참조 그대로(raw 없음).
 */
export function workOriginView(w: { source: string; externalRef: string | null; labels: readonly string[] }): { text: string; raw: string | null } {
  if (w.externalRef?.startsWith("observe:")) return { text: `모니터링 소스 ${observeSourceLabel(w.labels)} · 같은 에러 묶음`, raw: w.externalRef };
  // 출처 원값(local·github…) 대신 이름(ORB-327 댓글 3) - 사람·대화로 만든 일감은 'Orbit 에서 만든 일감'. 모르는 값은 그대로(지어내지 않는다)
  const name = Object.hasOwn(WORK_SOURCE_NAME, w.source) ? WORK_SOURCE_NAME[w.source]! : w.source; // GUARD:orb327-work-source
  return { text: `${name}${w.externalRef ? ` · ${w.externalRef}` : ""}`, raw: null };
}
/** 일감 출처 원값 → 이름(서버 src/delegate/start-card.ts 의 착수 카드 '출처' 줄과 같은 표). */
export const WORK_SOURCE_NAME: Readonly<Record<string, string>> = { local: "Orbit 에서 만든 이슈", github: "GitHub", gitlab: "GitLab", jira: "Jira" };
