// 서버 글을 화면 글로(ORB-260) — React 없는 순수 함수, 시험이 직접 부른다.
// 서버는 거절·막힘을 "<코드>: <이유>" 로 남긴다. 화면에는 이유만 보이고 코드는 작은 보조 표지로, 코드로 다음 길을 고른다.

/** 앞의 코드 접두 — 대문자 코드(ESTOP·BUDGET_HARD) 또는 밑줄 든 소문자 코드(no_isolated_executor). */
const CODE_PREFIX = /^([A-Z][A-Z0-9_]{2,59}|[a-z]+(?:_[a-z]+)+): /;

/** "<코드>: <이유>" → { code, text }. 접두가 없으면 code 는 null, 글은 그대로. */
export function splitCode(message: string): { code: string | null; text: string } {
  const m = CODE_PREFIX.exec(message);
  if (m === null || message.length === m[0].length) return { code: null, text: message };
  return { code: m[1]!, text: message.slice(m[0].length) };
}

/** 화면에 보일 글 — 코드 접두만 뗀다. */
export const plainText = (message: string): string => splitCode(message).text;

export type NextStep = { text: string; href: string };

/** 막힘 코드 → 사람이 풀러 갈 곳. 모르는 코드는 길을 지어내지 않는다(빈 목록). */
export function nextSteps(code: string | null | undefined, projectId?: string | null): NextStep[] {
  if (!code) return [];
  if (code === "no_isolated_executor") {
    const links: NextStep[] = [{ text: "실행 장소 정하기", href: "#/exec" }];
    if (projectId) links.push({ text: "프로젝트에서 무인 실행 허용 요청", href: `#/projects/${encodeURIComponent(projectId)}` });
    return links;
  }
  if (code === "ESTOP") return [{ text: "하트비트에서 모두 멈춤 풀기", href: "#/heartbeat" }];
  if (code === "BUDGET_UNSET") return [{ text: "예산 정하러 가기", href: "#/budget" }];
  if (code.startsWith("BUDGET_")) return [{ text: "예산 보기", href: "#/budget" }];
  return [];
}

/** 마지막 글자에 받침이 있는가 — 한글이 아니면(영문·숫자 등) null(모름). */
function finalConsonant(word: string | null | undefined): number | null {
  const ch = (word ?? "").trim().replace(/['"’”)\]」』]+$/, "").slice(-1);
  const c = ch.charCodeAt(0) - 0xac00;
  if (ch === "" || c < 0 || c > 11171) return null;
  return c % 28;
}

/** 조사 고르기 — 받침 있으면 withFinal(이·을·은·과), 없으면 without(가·를·는·와). 모르면 둘을 함께 "이(가)". */
export function josa(word: string | null | undefined, withFinal: string, without: string): string {
  const f = finalConsonant(word);
  return f === null ? `${withFinal}(${without})` : f === 0 ? without : withFinal;
}

/** '(으)로' — 받침 없거나 ㄹ 받침이면 '로', 다른 받침이면 '으로'. 모르면 '(으)로'. */
export function ro(word: string | null | undefined): string {
  const f = finalConsonant(word);
  return f === null ? "(으)로" : f === 0 || f === 8 ? "로" : "으로";
}

/** 오류 상자(ErrorState)에 보일 것 — 없는 대상(404)은 '찾지 못했어요', 막힘 코드는 작은 표지와 다음 길. */
export function errorView(error: Error): { title: string; text: string; code: string | null; steps: NextStep[]; notFound: boolean } {
  const e = error as Error & { status?: unknown; hint?: unknown };
  const split = splitCode(error.message);
  const code = typeof e.hint === "string" ? e.hint : split.code;
  // 모양이 틀린 주소(서버 idOf — '<무엇> 주소가 올바르지 않아요', 400)도 그 대상은 없다 — 목록으로 가는 단추를 같이 준다(ORB-292 Z-27).
  const notFound = e.status === 404 || (e.status === 400 && /주소가 올바르지 않아요$/.test(split.text));
  return { title: notFound ? "찾지 못했어요" : "읽지 못했어요", text: split.text, code, steps: nextSteps(code), notFound };
}

/** 보류 알림 — 코드 접두를 떼고, 막힘 코드면 그 화면으로 가는 단추를 붙인다(ESTOP·BUDGET_·no_isolated_executor). */
export function heldToast(hold: string | null | undefined, lead = "보류됐어요"): { text: string; tone: "warn"; action?: { label: string; run: () => void } } {
  const { code, text } = splitCode(hold ?? "");
  const out = { text: text === "" ? lead : `${lead}: ${text}`, tone: "warn" as const };
  const step = nextSteps(code)[0];
  return step === undefined ? out : { ...out, action: { label: step.text, run: () => void (globalThis.location.hash = step.href) } };
}

/** 글 속 `코드` 조각(ORB-292 S25) — 알림이 역따옴표를 글자 그대로 보이지 않고 코드 모양으로 그린다. 짝이 없으면 그대로 글. */
export function codeParts(text: string): { text: string; code: boolean }[] {
  const out: { text: string; code: boolean }[] = [];
  let at = 0;
  for (const m of text.matchAll(/`([^`\r\n]+)`/g)) {
    if (m.index > at) out.push({ text: text.slice(at, m.index), code: false });
    out.push({ text: m[1]!, code: true });
    at = m.index + m[0].length;
  }
  if (at < text.length || out.length === 0) out.push({ text: text.slice(at), code: false });
  return out;
}
