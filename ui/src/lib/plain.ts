// 서버 글을 화면 글로(ORB-260) - React 없는 순수 함수, 시험이 직접 부른다.
// 서버는 거절·막힘을 "<코드>: <이유>" 로 남긴다. 화면에는 이유만 보이고 코드는 작은 보조 표지로, 코드로 다음 길을 고른다.
import { localizeDayStarts } from "./format.ts";

/**
 * diff 는 자료다. 방향·폭·제어 문자는 사람이 실제 순서를 읽을 수 있게 표시한다.
 * 여러 줄(diff 본문)에서는 줄바꿈·탭은 그대로, 줄 끝 CR(CRLF 파일)은 그리지 않는다. 줄 가운데 CR·줄 구분 문자(U+2028·U+2029)는 표시한다 -
 * <pre> 안에서 줄바꿈처럼 보여 가짜 +/- 줄을 흉내 내지 않게. 한 줄(경로)은 탭·줄바꿈까지 모두 표시한다.
 * 보이지 않는 글자는 코드 포인트 이스케이프 없이(ui-bundle 금지 규칙) 유니코드 속성으로 고른다 - 기본 무시 글자(DI)는 소프트 하이픈·채움 문자·변형 선택자를 모두 담는다.
 */
export function visibleDiffText(text: string, multiline = true): string {
  return (multiline ? text.replace(/\r(?=\n|$)/g, "") : text).replace(/[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}]/gu, c =>
    multiline && (c === "\n" || c === "\t") ? c : `<U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}>`);
}

/** 앞의 코드 접두 - 대문자 코드(ESTOP·BUDGET_HARD) 또는 밑줄 든 소문자 코드(no_isolated_executor). */
const CODE_PREFIX = /^([A-Z][A-Z0-9_]{2,59}|[a-z]+(?:_[a-z]+)+): /;

/**
 * "<코드>: <이유>" → { code, text }. 접두가 없으면 code 는 null. 글 속 예산 창 끝 "YYYY-MM-DD 0시(UTC)" 는 이 PC 시각 한 꼴로 -
 * 같은 기한이 알림·기록 줄·예산 카드에서 서로 다른 꼴로 보이지 않게(ORB-314 재확인 3·4).
 */
export function splitCode(message: string): { code: string | null; text: string } {
  const m = CODE_PREFIX.exec(message);
  if (m === null || message.length === m[0].length) return { code: null, text: localizeDayStarts(message) };
  return { code: m[1]!, text: localizeDayStarts(message.slice(m[0].length)) };
}

/** 화면에 보일 글 - 코드 접두만 뗀다. */
export const plainText = (message: string): string => splitCode(message).text;

/** 저장된 스킬 요약 사유의 결과 코드와 예산 계산식을 본문에서 떼어 낸다. */
export function skillSummaryReason(message: string): { code: string | null; text: string; detail?: string } {
  const { code, text } = splitCode(message);
  if (code === "BUDGET_SPARE") {
    const budget = /^(실행 횟수 한도 직전이라 자동 일을 건너뛰었어요)\((.+?: 사용 \d+ \+ 도는 \d+ \/ \d+)\)(.*)$/.exec(text);
    if (budget) return { code, text: budget[1]! + budget[3]!, detail: budget[2]! };
  }
  const outcome = /^모델 결과가 완료가 아니에요\(([a-z][a-z0-9_-]*)\)(?:: ([\s\S]*))?$/.exec(text);
  if (outcome) {
    const reason = outcome[2];
    return { code: code ?? outcome[1]!, text: reason ? `모델이 요약을 끝내지 못했어요. ${reason}` : "모델이 요약을 끝내지 못했어요." };
  }
  return { code, text };
}

export type NextStep = { text: string; href: string };

/** 막힘 코드 → 사람이 풀러 갈 곳. 모르는 코드는 길을 지어내지 않는다(빈 목록). */
export function nextSteps(code: string | null | undefined, projectId?: string | null): NextStep[] {
  if (!code) return [];
  if (code === "no_isolated_executor") {
    const links: NextStep[] = [{ text: "실행 환경 정하기", href: "#/exec" }];
    if (projectId) links.push({ text: "이 PC 무인 실행 허용 요청", href: `#/projects/${encodeURIComponent(projectId)}` });
    return links;
  }
  if (code === "ESTOP") return [{ text: "하트비트에서 모두 멈춤 풀기", href: "#/heartbeat" }];
  if (code === "BUDGET_UNSET") return [{ text: "예산 정하러 가기", href: "#/budget" }];
  if (code.startsWith("BUDGET_")) return [{ text: "예산 보기", href: "#/budget" }];
  return [];
}

/**
 * 모두 멈춤 맥락(ORB-324) - now: 지금 모두 멈춤인지(모르면 undefined), canLift: 풀 수 있는 사람(전체 owner)인지.
 * 지난 멈춤(now === false)이나 풀 수 없는 사람에게는 「하트비트에서 모두 멈춤 풀기」 길을 보이지 않는다.
 */
export type EstopCtx = { now?: boolean; canLift: boolean };
export function liftSteps(steps: readonly NextStep[], ctx: EstopCtx | undefined): NextStep[] {
  if (ctx === undefined) return [...steps];
  return steps.filter((x) => x.href !== "#/heartbeat" || (ctx.now !== false && ctx.canLift)); // GUARD:orb324-lift-steps
}
/** 지난 모두 멈춤 - 지금은 풀렸을 때 그때 일로 말하는 꼬리. */
export const ESTOP_PAST_TAIL = "지금은 풀렸어요. 같은 일을 다시 시작해 주세요"; // ORB-432 F11: 무엇을 다시 할지

// 조사 고르기(ORB-293) - 서버 src/core/josa.ts 와 같은 규칙 한 벌(화면은 서버 소스를 가져오지 않는다). 두 쪽이 같은 답을 내는지 시험(test/web/orb293-josa)이 본다.
// 한글 끝 글자는 받침을 그대로, 영문·숫자로 끝나면 읽는 소리(Codex=코덱스·v5=오·origin=오리진·json=제이슨·고객사A=에이)로.

/** 받침 번호(0 = 없음, 8 = ㄹ) - 한글 음절의 (코드 − 가) % 28 과 같은 번호. */
const NONE = 0;
const G = 1; // ㄱ
const N = 4; // ㄴ
const L = 8; // ㄹ
const M = 16; // ㅁ
const B = 17; // ㅂ
const S = 19; // ㅅ
const NG = 21; // ㅇ

/** 숫자 끝 소리 - 영·일·이·삼·사·오·육·칠·팔·구. */
const DIGIT = [NG, L, NONE, M, NONE, NONE, G, L, L, NONE];
/** 알파벳 이름(대문자 줄임말·한 글자) - 엘·알 = ㄹ, 엠 = ㅁ, 엔 = ㄴ, 나머지는 받침 없음(에이·비·씨·…·엑스·제트). */
const LETTER: Readonly<Record<string, number>> = { l: L, r: L, m: M, n: N };
/** 받침 규칙에 안 맞는 자주 쓰는 낱말. */
const WORD: Readonly<Record<string, number>> = { hub: NONE, github: NONE, check: NONE, type: B };

/** 숫자 묶음 끝 소리 - 끝의 0 개수로 십·백·천·만·억·조. */
function numberFinal(digits: string): number {
  const t = digits.replace(/^0+(?=\d)/, "");
  if (/^0+$/.test(t)) return NG;
  const zeros = t.length - t.replace(/0+$/, "").length;
  if (zeros === 0) return DIGIT[Number(t.at(-1))]!;
  return zeros === 1 ? B : zeros === 2 ? G : zeros <= 7 ? N : zeros <= 11 ? G : NONE;
}

/** 영문 낱말 끝 소리. 대문자 셋 이하·한 글자는 알파벳 이름으로, 나머지는 끝 철자로. */
function wordFinal(word: string): number {
  if (word.length === 1 || (word.length <= 3 && word === word.toUpperCase())) return LETTER[word.at(-1)!.toLowerCase()] ?? NONE;
  const w = word.toLowerCase();
  for (const [k, v] of Object.entries(WORD)) if (w === k || w.endsWith(k)) return v;
  if (w.endsWith("ng")) return NG;
  const last = w.at(-1)!;
  const prev = w.at(-2) ?? "";
  if (last === "l") return L;
  if (last === "m") return M;
  if (last === "n") return N;
  if (last === "e") return prev === "l" ? L : prev === "m" ? M : prev === "n" ? N : NONE; // file·name·line
  if (!"kcpbt".includes(last)) return NONE; // d·s·x·r·g·f·h·v·w·y·z·모음 - lead·Codex·server·policy
  // 짧은 모음 + k·c·p·b·t 는 받침(mac·web·git·app·lock), 자음 뒤는 없음(task·help·test). 겹모음 뒤는 몇 꼴만 받침(book·group·out·keep).
  const stem = prev === last || (last === "k" && prev === "c") ? w.slice(0, -2) : w.slice(0, -1);
  const v1 = stem.at(-1) ?? "";
  if (!/[aeiouy]/.test(v1)) return NONE;
  if (/[aeiou]/.test(stem.at(-2) ?? "")) return /(ook|oup|out|eep)$/.test(w) ? (last === "k" ? G : last === "t" ? S : B) : NONE; // root·seat·loop
  return last === "k" || last === "c" ? G : last === "t" ? S : B;
}

/** 끝 소리의 받침 번호 - 한글·영문·숫자로 끝나지 않으면(빈 글·기호·이모지·한자) null(모름). 끝의 따옴표·괄호·별표·마침표는 건너뛴다. */
export function finalSound(text: string | null | undefined): number | null {
  const t = (text ?? "").replace(/[\s'"`’”)\]}」』>*.,!?:;~-]+$/u, "");
  const ch = t.at(-1);
  if (ch === undefined) return null;
  const c = ch.charCodeAt(0) - 0xac00;
  if (c >= 0 && c <= 11171) return c % 28;
  if (/[0-9]/.test(ch)) return numberFinal(/[0-9]+$/.exec(t)![0]);
  if (/[A-Za-z]/.test(ch)) return wordFinal(/[A-Za-z]+$/.exec(t)![0]);
  return null;
}

/** 받침이 있으면 withFinal(이·을·은·과), 없으면 without(가·를·는·와). 모르는 끝(기호·이모지)은 받침 없는 쪽. */
export function josa(word: string | null | undefined, withFinal: string, without: string): string {
  const f = finalSound(word);
  return f === null || f === NONE ? without : withFinal;
}

/** 받침이 없거나 ㄹ 이면 '로', 다른 받침이면 '으로'. 모르는 끝은 '로'. */
export function ro(word: string | null | undefined): string {
  const f = finalSound(word);
  return f === null || f === NONE || f === L ? "로" : "으로";
}

/**
 * 코드마다 오류 상자에 보일 쉬운 글(ORB-523) - 서버 글 · 코드 · HTTP 상태는 그대로 두고 화면에서만 바꾼다(#436). 표에 없는 코드는 서버 글 그대로.
 * 코드는 작은 표지로 계속 보인다.
 */
const CODE_TEXT: Readonly<Record<string, string>> = {
  WORKER_STOP_UNCONFIRMED: "저장소를 읽는 일꾼이 멈췄어요. 잠시 뒤 다시 읽어 주세요.", // GUARD:orb523-copy
};

/** 오류 상자(ErrorState)에 보일 것 - 없는 대상(404)은 '찾지 못했어요', 막힘 코드는 작은 표지와 다음 길, 표(CODE_TEXT)에 있는 코드는 그 글. */
export function errorView(error: Error): { title: string; text: string; code: string | null; steps: NextStep[]; notFound: boolean } {
  const e = error as Error & { status?: unknown; hint?: unknown };
  const split = splitCode(error.message);
  const code = typeof e.hint === "string" ? e.hint : split.code;
  // 모양이 틀린 주소(서버 idOf - '<무엇> 주소가 올바르지 않아요', 400)도 그 대상은 없다 - 목록으로 가는 버튼을 같이 준다(ORB-292 Z-27).
  const notFound = e.status === 404 || (e.status === 400 && /주소가 올바르지 않아요$/.test(split.text));
  const text = code !== null && Object.hasOwn(CODE_TEXT, code) ? CODE_TEXT[code]! : split.text;
  return { title: notFound ? "찾지 못했어요" : "읽지 못했어요", text, code, steps: nextSteps(code), notFound };
}

/** 보류 알림 - 코드 접두를 떼고, 막힘 코드면 그 화면으로 가는 버튼을 붙인다(ESTOP·BUDGET_·no_isolated_executor). sep 은 앞말과 이유 사이(ORB-314). */
export function heldToast(hold: string | null | undefined, lead = "보류됐어요", sep = ": "): { text: string; tone: "warn"; action?: { label: string; run: () => void } } {
  const { code, text } = splitCode(hold ?? "");
  const out = { text: text === "" ? lead : `${lead}${sep}${text}`, tone: "warn" as const };
  const step = nextSteps(code)[0];
  return step === undefined ? out : { ...out, action: { label: step.text, run: () => void (globalThis.location.hash = step.href) } };
}

/** 글 속 `코드` 조각(ORB-292 S25) - 알림이 역따옴표를 글자 그대로 보이지 않고 코드 모양으로 그린다. 짝이 없으면 그대로 글. */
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

/**
 * 제목이 카드 위 프로젝트 표지와 같은 이름이면(빈틈·결정 카드) 같은 이름을 두 번 보이지 않고 무엇이 문제인지를 제목으로(ORB-320 9) -
 * 이유의 첫 마디가 제목, 나머지가 본문. 이름이 다르거나 이유가 없으면 그대로.
 */
export function titledByWhy(title: string, body: string, projectName: string | undefined): { title: string; body: string } {
  if (projectName === undefined || title !== projectName || body === "") return { title, body };
  const at = body.search(/ [—-] /);
  return at < 0 ? { title: body, body: "" } : { title: body.slice(0, at), body: body.slice(at + 3) };
}

/**
 * 기억 본문의 '결과: admission:BUDGET_HARD'(맡기기)·'결과: BUDGET_HARD'(스킬 요약 등 - 서버가 실행 결과 코드를 그대로 적은 줄, ORB-314 K-50)
 * → '결과: 입장 검사에서 막혔어요' + 코드 하나. 접두 없는 꼴은 다음 길이 있는 막힘 코드(ESTOP·BUDGET_·no_isolated_executor)만 바꾼다.
 * 저장된 본문(찾기 대상)은 그대로 두고 화면에서만 바꾼다. 코드는 작은 표지·다음 길에 쓴다. 다른 결과 낱말(completed 등)은 그대로.
 */
export function memoryBodyView(body: string): { text: string; code: string | null } {
  let code: string | null = null;
  // 결정 기억의 저장 형식 표지('[orbit:decision-summary:v1]')는 사람에게 뜻이 없다 - 저장은 그대로, 보일 때만 뗀다(ORB-327) GUARD:orb327-decision-marker
  const shown = body.replace(/^\[orbit:decision-summary:v\d+\]\n?/, "")
    // '오류: ESTOP: 모두 멈춤 중이에요…' - 앞머리 코드는 작은 표지로, 본문은 이유만(ORB-327) GUARD:orb327-error-code
    .replace(/^오류: ([A-Z][A-Z0-9_]{2,59}|[a-z]+(?:_[a-z]+)+): /m, (_all, c: string) => {
      code ??= c;
      return "오류: ";
    })
    // 서버가 남긴 '코드: BUDGET_HARD' 줄(ORB-327 - 결과는 이름으로 적고 코드는 따로) - 줄은 감추고 작은 표지·길로
    .replace(/^코드: ([A-Za-z][A-Za-z0-9_]{1,59})\n?/m, (_all, c: string) => {
      code ??= c;
      return "";
    }).replace(/\n$/, "");
  const text = shown.replace(/결과: (admission:)?([A-Za-z][A-Za-z0-9_]{1,59})(?![A-Za-z0-9_:-])/g, (all, adm: string | undefined, c: string) => {
    if (adm === undefined && nextSteps(c).length === 0) return all;
    code ??= c;
    return "결과: 시작 전 확인에서 멈췄어요";
  });
  return { text, code };
}
