// 결정 카드(git 변경)·승인 카드의 답·적용·효력 규칙 - React 없는 순수 함수(test/web 이 직접 읽는다).
// 1) 확인창을 여는 순간 본 카드를 얼려 두고 그것으로만 보낸다. 열린 사이 카드가 바뀌면 확인을 막는다.
// 2) "효력 있음"은 적용됐고 지금도 최신(fresh)이고 답한 사람의 신원이 확인됐을 때만. 아니면 상태와 무관하게 "효력 없음".
import { ANSWER } from "./labels.ts";
import { applyResultText } from "./card-text.ts";
import { WHY_DECIDE, WHY_UNKNOWN, WHY_VIEWER } from "./permissions.ts";
import { josa, ro } from "./plain.ts";

// ── 0. 변경 범위 ──

/** 저장소 화면이 보는 변경 범위. 비면 기본 변경(지금 HEAD 대 기본 base). 하트비트 카드(이전 머리 → 새 커밋)·바깥 변경(ORB-5)은 주소의 ?head=&base= 로 연다. */
export type RepoRange = { head?: string; base?: string };

const REV = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

/** 주소 글자에서 범위 - 커밋 id(소문자 16진 40·64자)가 둘 다 있을 때만. 아니면 기본 변경. */
export function repoRangeOf(head: string | null, base: string | null): RepoRange {
  return head !== null && base !== null && REV.test(head) && REV.test(base) ? { head, base } : {};
}

/**
 * 주소의 범위를 쓰지 못한 이유(ORB-252) - head·base 중 하나라도 적혔는데 커밋 id(40·64자)가 아니거나 하나만 있으면 한 줄. 없으면 null.
 * 그때 화면은 기본 범위를 보이므로, 주소와 다르다는 것을 말없이 넘기지 않는다(가지 이름은 풀지 않는다 - 움직이는 이름으로 결정하지 않게).
 */
export function rangeProblemOf(head: string | null, base: string | null): string | null {
  if (head === null && base === null) return null;
  const bad = [["head", head], ["base", base]].filter(([, v]) => v === null || !REV.test(v as string)).map(([k]) => k);
  if (bad.length === 0) return null;
  // 하나만 틀려도 범위 전체(head·base 둘 다)를 버린다 - 맞게 적은 쪽도 쓰지 않았다고 말한다(ORB-290 S58).
  const good = [["head", head], ["base", base]].filter(([k, v]) => v !== null && !bad.includes(k as string)).map(([k]) => k);
  const dropped = good.length > 0 ? ` 범위는 둘이 함께 있어야 해서 주소의 ${good.join("·")} 도 쓰지 않았어요.` : "";
  return `주소의 ${bad.join("·")} 를 읽지 못했어요 - 커밋 id(40자)여야 해요. branch 이름은 쓸 수 없어요.${dropped} 지금은 기본 범위(지금 HEAD)를 보여요`;
}

/** 읽기 주소에 범위를 붙인다(이미 ? 가 있으면 &). */
export function rangeUrl(url: string, r: RepoRange): string {
  if (r.head === undefined || r.base === undefined) return url;
  return `${url}${url.includes("?") ? "&" : "?"}head=${r.head}&base=${r.base}`;
}

/** 위임 후보의 카드 주소 - 그 후보 범위로 연다. 범위를 모르면 null(기본 변경을 그 카드인 척 열지 않는다). */
export function candidateCardHref(repoHref: string, head: string | null, base: string | null): string | null {
  const r = repoRangeOf(head, base);
  return r.head === undefined ? null : rangeUrl(repoHref, r);
}

// ── 1. 얼리기 ──

/** 확인창을 여는 순간 사람이 본 카드(카드 id + 화면 해시 + 버전). 다른 tree 의 카드는 id 가 다르다. */
export type Seen = { cardId: string; viewHash: string; version: number };

export function seenOf(cardId: string | null | undefined, viewHash: string | null | undefined, version: number | null | undefined): Seen | null {
  if (typeof cardId !== "string" || cardId === "") return null;
  if (typeof viewHash !== "string" || viewHash === "") return null;
  if (typeof version !== "number" || !Number.isInteger(version)) return null;
  return { cardId, viewHash, version };
}

/** 얼린 값과 지금 값이 다르면 true - 지금 값을 못 읽어도(null) true. 확인 버튼을 막는 데 쓴다. */
export function changedSince<T>(frozen: T | null, now: T | null): boolean {
  return frozen === null || now === null || JSON.stringify(frozen) !== JSON.stringify(now);
}

/** git 결정 카드 답 - 본문은 얼린 카드에서만 만든다(서버는 카드 id·화면 해시·버전이 지금 카드와 다르면 409). */
export function gitAnswerBody(answer: string, seen: Seen): { answer: string; cardId: string; seenViewHash: string; version: number } {
  return { answer, cardId: seen.cardId, seenViewHash: seen.viewHash, version: seen.version };
}

/** 승인 카드 답 - 본문은 얼린 카드에서만 만든다(서버는 화면 해시로 묶는다). */
export function approvalAnswerBody(answer: string, seen: Seen): { answer: string; seenViewHash: string } {
  return { answer, seenViewHash: seen.viewHash };
}

// ── 2. git 결정 카드의 효력 ──

export type VersionLike = {
  version: number;
  state: string;
  answer: string | null;
  answeredBy: string | null;
  identityVerified: boolean | null;
  applied: boolean;
  fresh: boolean;
  staleReason: string | null;
  expiredReason: string | null;
  issuedViewHash: string | null;
};

const STALE_TEXT: Record<string, string> = {
  STALE_TREE: "새 커밋이 와서 변경 내용(tree)이 바뀌었어요",
  STALE_POLICY: "검사 정책이 바뀌었어요",
  STALE_DIFF: "비교한 변경(diff)이 바뀌었어요",
  STALE_INSTRUCTIONS: "리뷰 지침이 바뀌었어요",
  STALE_PATCH: "변경 패치가 바뀌었어요",
  STALE_CARD: "더 새 카드 버전이 나왔어요",
  STALE_UNKNOWN: "지금도 최신인지 확인할 수 없어요",
};

/** 표에 있는 낡은 이유만 쉬운 말로, 없으면 null(경보 카드 - 코드를 본문에 두지 않는다, ORB-255). */
export const staleTextKnown = (code: string | null | undefined): string | null => (code ? (STALE_TEXT[code] ?? null) : null);

/** 낡은 이유 코드 → 쉬운 말. 모르는 코드는 코드를 괄호로 붙인다. */
export function staleText(code: string | null | undefined): string {
  if (code === null || code === undefined || code === "") return "지금도 최신인지 확인할 수 없어요";
  return STALE_TEXT[code] ?? `변경이 바뀌었어요(${code})`;
}

type Applied = Pick<VersionLike, "state" | "applied" | "fresh" | "answer" | "identityVerified">;
const appliedFresh = (v: Applied | undefined): v is Applied => v !== undefined && v.state === "APPLIED" && v.applied === true && v.fresh === true;

/**
 * 효력 있음 - 머지 게이트가 효력으로 치는 조건과 같다: 적용됐고, 적용 기록이 있고, 지금도 최신이고, 거절이거나 신원이 확인된 승인.
 * 승인은 신원 값이 없거나 모르면 효력 없음(게이트가 IDENTITY_UNVERIFIED 로 막는다). 거절은 신원과 무관하게 게이트가 막는다(막는 쪽이라 fail-closed). 보류는 적용돼도 효력이 없다.
 */
export function isEffective(v: Applied | undefined): boolean {
  return appliedFresh(v) && (v.answer === "reject" || (v.answer === "approve" && v.identityVerified === true));
}

/** 적용됐고 최신이지만 신원을 확인하지 못한 승인. */
function isUnverified(v: Applied | undefined): boolean {
  return appliedFresh(v) && v.answer === "approve" && v.identityVerified !== true;
}

/** 적용됐지만 기록만 - 보류(승인도 거절도 아님)는 적용해도 효력이 없다. */
export function isRecordOnly(v: Applied | undefined): boolean {
  return appliedFresh(v) && v.answer !== "approve" && v.answer !== "reject";
}

/** 새 판에서 답할 수 있도록 이전에 적용한 승인이 모두 대체됐는지 본다. */
export function hasSupersededApproval(versions: readonly VersionLike[] | undefined, nextVersion: number): boolean {
  const applied = versions?.filter(v => v.applied === true) ?? [];
  return applied.some(v => v.answer === "approve")
    && applied.every(v => v.state === "SUPERSEDED" && v.version < nextVersion);
}

export type CardStatus =
  | { kind: "none" }
  | { kind: "void"; reason: string; answered: boolean }
  | { kind: "answered"; version: number; answer: string | null; answeredBy: string | null; identityVerified: boolean }
  | { kind: "effective"; version: number; answer: string | null; identityVerified: boolean }
  | { kind: "unverified"; version: number; answer: string | null }
  | { kind: "recorded"; version: number; answer: string | null }
  | { kind: "view-changed" }
  | { kind: "open"; version: number };

/** 최신 카드 버전 + 지금 화면 해시 → 화면에 보일 상태. 최신이 아니면(fresh:false) 상태와 무관하게 void. */
export function cardStatusOf(latest: VersionLike | undefined, viewHash: string | null | undefined): CardStatus {
  if (latest === undefined) return { kind: "none" };
  const answered = latest.answer !== null;
  if (latest.fresh !== true) return { kind: "void", reason: staleText(latest.staleReason ?? latest.expiredReason), answered };
  if (latest.state === "EXPIRED") return { kind: "void", reason: staleText(latest.expiredReason), answered };
  if (latest.state === "APPLIED") {
    if (isEffective(latest)) return { kind: "effective", version: latest.version, answer: latest.answer, identityVerified: latest.identityVerified === true };
    if (isUnverified(latest)) return { kind: "unverified", version: latest.version, answer: latest.answer };
    if (isRecordOnly(latest)) return { kind: "recorded", version: latest.version, answer: latest.answer };
    return { kind: "void", reason: staleText(null), answered };
  }
  if (latest.state === "ANSWERED") return { kind: "answered", version: latest.version, answer: latest.answer, answeredBy: latest.answeredBy, identityVerified: latest.identityVerified === true };
  if (latest.state === "OPEN") return latest.issuedViewHash === viewHash ? { kind: "open", version: latest.version } : { kind: "view-changed" };
  return { kind: "void", reason: staleText(null), answered };
}

export type StatusText = { tone: "info" | "warn" | "ok" | "brand"; title: string; detail: string };

/** 신원 미확인 승인의 이유 한 줄 - 게이트가 IDENTITY_UNVERIFIED 로 막는 것과 같은 말. */
const UNVERIFIED_APPROVE = "신원을 확인하지 못한 답이라 적용해도 merge 게이트가 '사람 승인'으로 세지 않아요.";

const answerName = (a: string | null) => (a === null ? "?" : (ANSWER[a] ?? a));

export function cardStatusText(s: CardStatus): StatusText {
  switch (s.kind) {
    case "none":
      return { tone: "info", title: "아직 결정 카드가 없어요", detail: "아래 근거가 맞으면 카드를 받으세요." };
    case "void":
      return { tone: "warn", title: "효력 없음", detail: `${s.reason}. ${s.answered ? "예전 답은 이 변경에 쓰이지 않아요. " : ""}새 카드를 받아 다시 정해 주세요.` };
    case "answered":
      return { tone: "warn", title: "접수됨 · 적용 대기", detail: `${s.answeredBy ?? "?"} 님이 '${answerName(s.answer)}'${ro(answerName(s.answer))} 답했어요. ${s.answer === "approve" && !s.identityVerified ? UNVERIFIED_APPROVE : "아직 효력은 없어요 - 적용해야 생겨요."}` };
    case "effective":
      return {
        tone: "ok",
        title: "적용됨 · 효력 있음",
        detail:
          s.answer === "reject"
            ? `'${answerName(s.answer)}' (v${s.version}). 지금 변경·정책 그대로라 merge 게이트가 이 변경의 merge를 막아요.${s.identityVerified ? "" : " 신원을 확인하지 못한 답이지만 거절은 안전을 위해 그대로 막아요."}`
            : `'${answerName(s.answer)}' (v${s.version}). 지금 변경·정책 그대로라 이 변경의 '사람 승인' 조건이 채워졌어요. merge 할 수 있는지는 merge 게이트가 따로 봐요.`,
      };
    case "unverified":
      return { tone: "warn", title: "적용됨 · 효력 없음", detail: `'${answerName(s.answer)}' (v${s.version})은 ${UNVERIFIED_APPROVE} 다시 정하려면 새 카드를 받아 화면에서 답해 주세요.` };
    case "recorded":
      return { tone: "info", title: "적용됨 · 기록만", detail: `'${answerName(s.answer)}' (v${s.version})는 승인도 거절도 아니라 효력이 없어요. 다시 정하려면 새 카드를 받으세요.` };
    case "view-changed":
      return { tone: "warn", title: "근거가 바뀌었어요", detail: "카드를 받은 뒤 화면 근거가 바뀌었어요. 새 버전을 받아야 답할 수 있어요." };
    case "open":
      return { tone: "brand", title: "결정 대기", detail: `v${s.version}` };
  }
}

/** 답 선택지를 보일까 - 최신 버전이 열린(OPEN) 동안. 답할 수 있는지는 cardStatusOf(...).kind === "open" 으로 따로 본다
 *  (근거가 바뀌거나 새 버전이 나와도 열려 있던 확인창이 사라지지 않고 "바뀌었어요"를 보이게). */
export function optionsVisible(latest: VersionLike | undefined): boolean {
  return latest !== undefined && latest.state === "OPEN";
}

/**
 * 추천을 보일까(ORB-252) - 아직 정할 것이 있을 때만(카드 없음·열림·효력 없음·근거 바뀜). 이미 답·적용된 카드에서는 숨긴다:
 * 카드 화면은 제 답을 보지 않으므로(순환 방지) 답한 뒤의 추천은 게이트와 엇갈려 보일 수 있다.
 */
export function recommendVisible(s: CardStatus): boolean {
  return s.kind === "none" || s.kind === "open" || s.kind === "void" || s.kind === "view-changed";
}

/** 카드를 새로 받아야 하는가(없음·효력 없음·근거 바뀜·이미 적용). */
export function needIssue(s: CardStatus): boolean {
  return s.kind === "none" || s.kind === "void" || s.kind === "view-changed" || s.kind === "effective" || s.kind === "unverified" || s.kind === "recorded";
}

/** 지난 버전 줄의 이름표 키(labels STATE). 효력 있음(APPLIED)은 isEffective 일 때만. */
export function versionBadgeKey(v: VersionLike): string {
  if (isEffective(v)) return "APPLIED";
  if (isRecordOnly(v)) return "RECORDED";
  if (v.fresh !== true || v.state === "EXPIRED" || v.state === "APPLIED") return v.answer !== null ? "VOID" : "EXPIRED";
  return v.state;
}

/** 지난 버전 줄의 설명. */
export function versionLine(v: VersionLike): string {
  const ans = v.answer !== null ? `답: ${answerName(v.answer)} · ${v.answeredBy ?? "?"}` : "답 없음";
  const applied = !v.applied ? "" : isEffective(v) ? " · 적용됨(효력 있음)" : isRecordOnly(v) ? " · 적용됨(기록만 · 효력 없음)" : isUnverified(v) ? " · 적용됨(신원 미확인 · 효력 없음)" : " · 적용됐지만 지금은 효력 없음";
  const stale = v.fresh !== true ? ` · ${staleText(v.staleReason ?? v.expiredReason)}` : "";
  return `${ans}${applied}${stale}`;
}

/**
 * 이 변경에 카드가 아직 없을 때, 바로 앞 변경(다른 tree)에 답한 카드가 있으면 그 답이 왜 여기 쓰이지 않는지 한 줄(ORB-252 E-09). 없으면 null.
 * others 는 서버가 최신 발급 순으로 준다. 같은 base 에서 갈라진 카드(같은 가지의 앞 커밋)만 본다 - 관계없는 다른 가지의 답으로 안내하지 않는다(ORB-290 S37).
 */
export function priorAnswerNote(others: readonly { answer: string | null; state: string; base?: string }[] | undefined, base: string | null): string | null {
  if (base === null) return null;
  const o = (others ?? []).find((x) => x.answer !== null && x.base === base);
  if (o === undefined) return null;
  return `이전 변경에 '${answerName(o.answer)}'${ro(answerName(o.answer))} 답한 카드가 있지만, 그 뒤 새 커밋으로 변경 내용(tree)이 바뀌어 그 답은 이 변경에 쓰이지 않아요. 이 변경으로 카드를 받아 다시 정해 주세요.`;
}

/**
 * 아직 사람의 답이나 적용을 기다리는 다른 변경의 카드(열림·접수됨) - 저장소 화면의 '결정을 기다리는 변경' 묶음.
 * 카드 상태 비교는 화면이 아니라 여기서만 한다(화면이 효력·적용 표시를 스스로 정하지 않게 - ui-bundle 고정).
 */
export function waitingCards<T extends { state: string }>(others: readonly T[] | null | undefined): T[] {
  return (others ?? []).filter((o) => o.state === "OPEN" || o.state === "ANSWERED");
}

/**
 * 열린 카드의 상태 줄 한 문장 - 검사가 통과했고 AI 리뷰가 '지적 없음'이어도 승인이 아니다. 사람의 결정이 필요하다고 말한다.
 * 그 밖(검사 미통과·안 돌림·AI 지적 있음·모름)에는 읽고 고르라는 말만 한다 - 모르는 상태를 통과처럼 말하지 않는다.
 */
export function openCardLead(checksState: string | null | undefined, aiState: string | null | undefined): string {
  return checksState === "PASS" && aiState === "NO_FINDINGS" ? "검사는 통과했고 AI 리뷰는 지적이 없어요. 사람의 결정이 필요해요." : "파일과 검사 기록을 읽고 답을 골라 주세요.";
}

/**
 * 결정할 변경이 없는가(ORB-252) - 이미 합친 변경이거나 base 와 head 가 같은 빈 변경. 그때는 카드 받기·답·적용을 보이지 않는다.
 * 모르면(병합 기록을 못 읽음) 결정할 변경이 있다고 본다 - 버튼이 남을 뿐 서버가 다시 막는다.
 */
export function noDecisionOf(card: { head: string; base: string }, merged: boolean): "merged" | "empty" | null {
  if (merged) return "merged";
  return card.head === card.base ? "empty" : null;
}

export const NO_DECISION_TEXT: Record<"merged" | "empty", { title: string; detail: string }> = {
  merged: { title: "결정할 변경이 없어요", detail: "이미 합친 변경이에요. 새 커밋이 오면 그 변경으로 다시 물어요." },
  empty: { title: "결정할 변경이 없어요", detail: "base 와 head 가 같아서 바뀐 것이 없어요. 새 커밋이 오면 그 변경으로 물어요." },
};

/**
 * 다른 곳(다른 탭·터미널)에서 먼저 답했는가(ORB-252 E-10) - 답이 없던 같은 카드 버전에 내가 보내지 않은 답이 생겼으면 true.
 * 그때 열려 있던 확인창이 말없이 닫히므로 알림 한 줄을 띄운다. 답 없이 근거만 바뀐 것(화면 해시)·새 버전·다른 카드는 답이 아니다.
 */
export type AnswerMark = { cardId: string | null; version: number | null; answered: boolean };
export function answeredElsewhere(prev: AnswerMark | null, now: AnswerMark, sentByMe: boolean): boolean {
  return prev !== null && prev.version !== null && !prev.answered && now.answered && !sentByMe && prev.cardId === now.cardId && prev.version === now.version;
}
export const ANSWERED_ELSEWHERE = "다른 곳에서 먼저 답했어요 - 카드를 새로 읽었어요";

/** 같은 저장소의 다른 변경(다른 tree) 카드 - 이 변경에는 효력이 없으니 '적용됨'으로 보이지 않는다. */
export function otherBadgeKey(state: string): string {
  return state === "APPLIED" ? "ELSEWHERE" : state;
}

// ── 3. 적용 ──

/** git 카드 적용 대상 - 접수됐고 최신인 버전만. 확인창을 열 때 얼린다(카드 id 포함 - 다른 tree 의 카드로 바뀌면 다르다). */
export type GitApplyTarget = { cardId: string; version: number; answer: string | null; answeredBy: string | null; identityVerified: boolean };

export function gitApplyTargetOf(cardId: string | null | undefined, latest: VersionLike | undefined): GitApplyTarget | null {
  if (typeof cardId !== "string" || cardId === "") return null;
  if (latest === undefined || latest.state !== "ANSWERED" || latest.applied || latest.fresh !== true) return null;
  return { cardId, version: latest.version, answer: latest.answer, answeredBy: latest.answeredBy, identityVerified: latest.identityVerified === true };
}

/** 서버는 카드 id·버전이 지금 카드와 다르면 409. */
export function gitApplyBody(t: GitApplyTarget): { cardId: string; version: number } {
  return { cardId: t.cardId, version: t.version };
}

export function gitApplyText(t: GitApplyTarget): string {
  const who = `${t.answeredBy ?? "?"} 님이 '${answerName(t.answer)}'${ro(answerName(t.answer))} 접수한 v${t.version} 답을 적용해요.`;
  const what =
    t.answer === "approve"
      ? t.identityVerified
        ? "적용하면 이 변경의 '사람 승인' 조건이 채워져요. merge 할 수 있는지는 merge 게이트가 따로 봐요."
        : UNVERIFIED_APPROVE
      : t.answer === "reject"
        ? "적용하면 merge 게이트가 이 변경의 merge를 막아요."
        : "보류는 승인도 거절도 아니라 효력 없이 기록만 남아요.";
  return `${who} ${what} 적용할 때 변경·정책이 그대로인지 다시 확인해요.`;
}

// ── 4. 접수·적용 알림 - 글과 색만 정한다. 효력 판정은 위 isEffective 가 그대로 맡는다. ──

/** 접수는 효력이 없어 초록으로 보이지 않는다(§5.12). */
export const RECEIPT_TONE = "warn";
export type ToastLine = { text: string; tone: "ok" | "warn" | "info" };

export function receiptToast(label: string): ToastLine {
  return { text: `'${label}'${ro(label)} 접수했어요 - 적용해야 효력이 생겨요`, tone: RECEIPT_TONE };
}

/** 적용 알림 - 승인만 ok. 보류·거절·모르는 답은 초록으로 가지 않는다(fail-closed). */
export function applyToast(answer: string | null | undefined, label: string, already = false): ToastLine {
  if (already) return { text: "이미 적용돼 있었어요", tone: "info" };
  return answer === "approve"
    ? { text: `'${label}' 적용했어요 - 이제 효력이 있어요`, tone: "ok" }
    : { text: `'${label}' 적용했어요 - 승인 효력은 없어요`, tone: "warn" };
}

/** git 카드 적용 알림 - 신원을 확인하지 못한 승인은 적용해도 효력이 없다고 말한다. */
export function gitApplyToast(t: GitApplyTarget, label: string, already = false): ToastLine {
  if (!already && t.answer === "approve" && !t.identityVerified) return { text: `'${label}' 적용했어요 - 신원을 확인하지 못한 답이라 승인 효력은 없어요`, tone: "warn" };
  return applyToast(t.answer, label, already);
}

/** 선택지 이름의 끝 괄호 덧말을 뗀 짧은 이름 - "한도 올리고 재개(새 한도: 5회)" → "한도 올리고 재개". 표지·확인창 제목용. */
export const shortLabel = (label: string): string => label.replace(/\s*\([^()]*\)$/, "") || label;

/** 누른 선택지 낱말('시작'·'켜기'·'확정') - 없으면 승인·거절·보류 사전. */
export function chosenLabel(a: { options?: readonly { answer: string; label: string }[] | null; answer: string | null }): string {
  return a.options?.find((o) => o.answer === a.answer)?.label ?? answerName(a.answer);
}

/** AI 리뷰 버튼 설명 - '지적 없음' 안내는 실제로 지적이 없을 때만 붙인다. */
export function aiReviewTitle(state: string | null | undefined): string {
  const base = "고정한 diff 만 AI 에게 읽혀요(저장소·토큰은 주지 않아요)";
  return state === "NO_FINDINGS" ? `${base}. 지적 없음은 승인이 아니에요` : base;
}

/** 승인 카드 적용 대상 - 접수된 카드만. 확인창을 열 때 얼린다. */
export type ApprovalLike = {
  id: string;
  version: number;
  kind: string;
  title: string;
  status: string;
  answer: string | null;
  answeredByName: string | null;
  answeredAt: string | null;
  payload?: Record<string, unknown> | null;
  options?: readonly { answer: string; label: string }[] | null;
};
export type ApprovalApplyTarget = { id: string; version: number; answer: string | null; answeredByName: string | null; answeredAt: string | null };

export function approvalApplyTargetOf(a: ApprovalLike | undefined): ApprovalApplyTarget | null {
  if (a === undefined || a.status !== "answered") return null;
  return { id: a.id, version: a.version, answer: a.answer, answeredByName: a.answeredByName, answeredAt: a.answeredAt };
}

/** 무엇이 켜지는지(무인 로컬 실행 등)와 누가 접수했는지. */
/**
 * 적용된 카드 결과 줄의 글 - 상태 표지(✓ 적용됨 · 켜기/한도 올리고 재개/거절 …)가 이미 답 이름을 말하므로 되풀이하지 않는다(ORB-317 T015 · ORB-326 8).
 * 표지가 떼어 낸 끝 괄호 덧말(새 한도: 1회)만 남긴다.
 */
export function appliedLineText(a: { kind?: string; answer: string | null; options?: readonly { answer: string; label: string }[]; applyResult?: string | null }, showResult: boolean): string {
  const extra = /\(([^()]*)\)$/.exec(chosenLabel(a))?.[1]?.trim() || null; // GUARD:orb326-applied-once
  const parts = [extra, showResult && a.applyResult ? applyResultText(a.kind, a.applyResult) : null].filter((x): x is string => x !== null);
  return parts.join(" · ");
}

export function approvalApplyText(a: ApprovalLike): { title: string; text: string } {
  const who = `${a.answeredByName ?? "?"} 님이 '${chosenLabel(a)}'${ro(chosenLabel(a))} 접수한 답을 적용해요.`; // 누른 선택지 낱말(한도 올리고 재개·확정·켜기 …)
  const tail = "적용할 때 서버가 기한·권한과 카드가 최신인지를 다시 확인해요.";
  // 제목은 누른 답 이름으로 - '켜기'·'한도 올리고 재개'로 답한 것을 제목에서 '승인'이라 부르지 않는다(ORB-317 S093·ORB-314 재확인 7). 괄호 덧말(새 한도 …)은 본문에.
  // 답이 아직 없는 카드(열린 카드도 화면이 미리 글을 만든다)는 이름이 없다 - 그때는 예전 제목(ORB-208 시험 카드)
  const label: string | undefined = a.answer ? chosenLabel(a) : undefined;
  const name = typeof label === "string" && label !== "" ? shortLabel(label) : "";
  const asked = name === "" ? "이 답을 적용할까요?" : `'${name}'${josa(name, "을", "를")} 적용할까요?`; // GUARD:orb317-apply-title
  if (a.answer !== "approve") return { title: asked, text: `${who} 승인이 아니라서 켜지거나 바뀌는 것 없이 기록만 남아요. ${tail}` };
  if (a.kind === "unattended-local") {
    const allow = a.payload?.allow !== false;
    return allow
      ? {
          title: "이 PC 무인 실행을 허용할까요?",
          text: `${who} 적용하면 이 프로젝트에서 이 PC 무인 실행이 켜져요 - 담당 에이전트가 사람 없이 이 PC 에서 저장소의 검사 명령(저장소 코드)을 내 권한으로 돌리고 모델에게 일을 위임해요. ${tail}`,
        }
      : { title: "이 PC 무인 실행 허용을 끌까요?", text: `${who} 적용하면 이 프로젝트의 이 PC 무인 실행이 꺼져요 - 코드 실행은 사람이 누를 때만 해요. ${tail}` };
  }
  return { title: asked, text: `${who} 적용하면 '${a.title}' 결정의 효력이 지금 생겨요. ${tail}` };
}

// ── 역할로 끄는 버튼(ORB-208) - 표시용. 권한 검사는 서버가 한다(버튼을 꺼도 서버의 403 은 그대로). ──

export type RolePerson = { id: string; role: string };
export type RoleMember = { personId: string; role: string };
export const NO_DECIDE_PUSH = "결정 권한이 있는 사람만 올릴 수 있어요";
export const OWNER_ONLY_APPLY = "전체 owner 만 적용할 수 있어요";

/**
 * 이 프로젝트의 결정 권한(서버 canApprove 와 같은 뜻): 전체 owner, 또는 그 프로젝트의 owner·approver 구성원.
 * 구성원 목록을 아직 못 읽었으면(전체 owner 가 아닐 때) null - 모름은 켜지 않는다.
 */
export function canDecideProject(person: RolePerson | null | undefined, members: readonly RoleMember[] | null | undefined): boolean | null {
  if (person === null || person === undefined) return false;
  if (person.role === "owner") return true;
  if (members === null || members === undefined) return null;
  const m = members.find((x) => x.personId === person.id);
  return m !== undefined && (m.role === "owner" || m.role === "approver");
}

/** 이 프로젝트에서 결정·검사·리뷰·카드 버튼을 못 누르는 이유(ORB-244) - 할 수 있으면 null. 구성원 목록을 모르면 '확인 중'(켜지 않음). */
export function decideWhy(person: RolePerson | null | undefined, members: readonly RoleMember[] | null | undefined): string | null {
  if (person?.role === "viewer") return WHY_VIEWER;
  const ok = canDecideProject(person, members);
  return ok === true ? null : ok === null ? WHY_UNKNOWN : WHY_DECIDE;
}

/** 승인 요청 상세의 '적용'을 역할로 끌 이유 - 권한 넓히기(brain-permission)는 전체 owner 만. 다른 종류는 null(지금 규칙 그대로). */
export function applyRoleBlock(kind: string, role: string | null | undefined): string | null {
  return kind === "brain-permission" && role !== "owner" ? OWNER_ONLY_APPLY : null;
}
