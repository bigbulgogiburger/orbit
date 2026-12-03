// 머지 게이트 화면 규칙 - React 없는 순수 함수(test/merge 가 직접 읽는다).
// 1) 병합·사람 검토는 확인창을 여는 순간 본 판정(해시 + head·base·대상)을 얼려 그것으로만 보낸다. 열린 사이 판정이 바뀌면 막는다.
// 2) 병합 버튼은 판정이 통과이고, 합칠 범위를 다 알고, 대상 가지를 체크아웃한 폴더가 더럽지 않을 때만 켠다(서버가 다시 판정한다).

import { STATE } from "./labels.ts";

type OrderDetail = { workId: string; waiting: { id: string; title: string }[] };

export type MergeGate = {
  verdict: "PASS" | "HOLD";
  reasons: string[];
  blockers: { code: string; message: string; detail?: OrderDetail }[];
  /** fix: 서버가 고른 푸는 길이 코드의 기본 길과 다를 때만(승인 쪽 STALE → 결정 카드, ORB-290). */
  explain: { code: string; text: string; fix?: "card" | "none"; detail?: OrderDetail }[];
  notes: string[];
  gateHash: string;
  projectId: string;
  targetRef: string;
  targetOid: string | null;
  head: string | null;
  base: string | null;
  headTree: string | null;
  resultTree: string | null;
  changeId: string | null;
  policy: { source: string; fingerprint: string } | null;
  requiredScopes: string[];
  evidence: {
    check: { state: string; label: string; receiptId: string | null; targetMoved?: boolean };
    ai: { state: string; label: string; reviewId: string | null; reason: string | null };
    openFindings: { reviewId: string; findingId: string; text: string }[];
    humanReviews: { id: string; verdict: string; reviewer: string; selfReview: boolean; identityVerified: boolean; fresh: boolean; at: string }[];
    /** answer: 가장 늦은 적용된 답(오래됐을 수 있다). effective: 서버가 지금 승인으로 쓰는 적용된 카드 승인이 있는가 - 효력 표시는 이것만 본다. */
    /** pending: 최신 카드 버전에 접수만 되고 적용 전인 답(효력 없음, ORB-290). 옛 서버는 보내지 않는다. */
    decision: { cardId: string; answer: string | null; effective: boolean; pending?: string | null };
  } | null;
  checkedOut: { path: string; clean: boolean } | null;
  branches: string[];
  recentMerges: { targetRef: string; oldOid: string; newOid: string; mergedTree: string; at: string }[];
  /** 서버가 찾은 "이 head 를 이 가지에 합친 기록". 없거나 모르면 null. */
  mergedRecord?: MergedRecord | null;
};

export type MergedRecord = { targetRef: string; newOid: string; at: string };

export type MergeResult = { targetRef: string; oldOid: string; newOid: string; mergedTree: string; head: string; base: string; syncedWorktree: string | null; gateHash: string };

export function resolvableHold(gate: MergeGate | undefined, { refusal, staleResolvable, requiresHumanReview }: {
  refusal?: GateRefusal | null; staleResolvable?: boolean; requiresHumanReview?: boolean;
}): boolean {
  return gate?.verdict === "HOLD" && !refusal && !!gate.evidence
    && gate.reasons.every(r => r === "NO_APPROVAL" || r === "AI_NOT_APPROVAL"
      || r === "STALE" && staleResolvable
      || (r === "NO_REVIEW" || r === "AI_REVIEW_FAILED") && requiresHumanReview)
    && gate.blockers.every((b) => b.code === "NO_APPLIED_APPROVAL") // GUARD:orb508-hold
    && gate.reasons.length + gate.blockers.length > 0;
}

/** 확인창을 여는 순간 본 판정. 범위(head·base)를 모르면 null - 보낼 것이 없다. */
export type SeenGate = { gateHash: string; head: string; base: string; target: string };
export const MERGE_IN_PROGRESS_TEXT = "이 저장소에서 merge가 이미 진행 중이에요. 끝난 뒤 다시 눌러 주세요.";
// 내가 이 판정으로 누른 merge 가 도는 동안의 말 - 위 글은 다른 판정·branch 의 merge 를 기다릴 때만(#410)
export const MERGING_TEXT = "merge 하고 있어요. 끝나면 결과를 알려 드려요.";

export function seenGateOf(g: MergeGate | null | undefined): SeenGate | null {
  if (g === null || g === undefined) return null;
  if (typeof g.gateHash !== "string" || g.gateHash === "" || typeof g.head !== "string" || typeof g.base !== "string" || typeof g.targetRef !== "string") return null;
  return { gateHash: g.gateHash, head: g.head, base: g.base, target: g.targetRef };
}

/** 화면의 변경 범위와 판정이 한 변경을 읽었을 때만 그 판정을 쓴다. */
export function gateForCard(gate: MergeGate | undefined, view: { head: string; base: string; tree: string } | undefined): MergeGate | undefined {
  if (!view?.head || !view.base || !view.tree || !gate || seenGateOf(gate) === null) return undefined;
  return gate.head === view.head && gate.base === view.base && gate.headTree === view.tree ? gate : undefined;
}

/**
 * 병합 확인창을 연 사이 판정이 바뀌었을 때의 한 줄(ORB-317 E-20) - '카드'가 아니라 병합 판정이 바뀐 것이고, 지금 판정의 이유를 같이 말한다.
 * 대상 가지가 움직였으면 그 말, 보류면 서버 설명 첫 줄, 그 밖(통과인데 해시만 다름)은 다시 계산됐다는 말.
 */
export function gateChangedText(now: Pick<MergeGate, "verdict" | "reasons" | "explain"> | null | undefined): string {
  const why = now == null ? "판정을 읽지 못했어요"
    : now.reasons.includes("TARGET_MOVED") ? "그 사이 대상 branch 가 움직였어요" // GUARD:orb317-gate-changed
    : now.verdict === "HOLD" ? (now.explain[0] ? gateReasonText(now.explain[0]).replace(/[.。]?$/, "") : "지금 판정은 보류예요") // 서버 글은 보류 이유 표를 지나요(ORB-436 가 1)
    : "변경·검사 기록이 바뀌어 판정을 새로 했어요";
  return `merge 판정이 바뀌었어요 - ${why}. 닫고 바뀐 판정을 확인해 주세요.`;
}

/** 병합 요청 본문 - 얼린 판정에서만 만든다(서버는 해시가 지금 판정과 다르면 409). */
export function mergeBody(seen: SeenGate): { head: string; base: string; target: string; seenGateHash: string } {
  return { head: seen.head, base: seen.base, target: seen.target, seenGateHash: seen.gateHash };
}

/** 사람 검토 기록 본문 - 역시 얼린 판정에서만. */
export function humanReviewBody(seen: SeenGate, verdict: "approve" | "reject", checkedScope: string) {
  return { ...mergeBody(seen), verdict, checkedScope };
}

/** 병합 버튼을 켤까. 통과 + 범위·결과 tree 를 앎 + 체크아웃 폴더가 깨끗(없으면 상관없음). */
export function canMerge(g: MergeGate | null | undefined): boolean {
  if (g === null || g === undefined || g.verdict !== "PASS") return false;
  if (g.blockers.length > 0 || g.targetOid === null || g.head === null || g.base === null || g.resultTree === null) return false;
  return g.checkedOut === null || g.checkedOut.clean === true;
}

/** 서버가 현재 변경에 효력을 인정한 적용 승인만 사용한다. 다른 base의 카드가 적용한 답일 수도 있다. */
export function canSubmitMerge(g: MergeGate | null | undefined, refreshing: boolean, settling: boolean): boolean {
  return !refreshing && !settling && g?.evidence?.decision?.effective === true && canMerge(g);
}

/**
 * 맨 위에 "합쳤어요"를 보일 병합 기록 - 서버가 준 이 head 의 기록과 ALREADY_MERGED 판정이 함께 있을 때만.
 * 화면이 추측하지 않는다: 하나라도 없거나 어긋나면 null(지금처럼 보류로 보인다). 판정 값은 바꾸지 않는다.
 */
export function mergedStateOf(g: MergeGate | null | undefined): MergedRecord | null {
  if (g === null || g === undefined || g.verdict === "PASS" || !g.blockers.some((b) => b.code === "ALREADY_MERGED")) return null;
  const r = g.mergedRecord;
  return r !== null && r !== undefined && r.targetRef === g.targetRef ? r : null;
}

/** 방금 끝낸 merge 기억을 붙들 시간 - 그 안에 서버의 새 판정이 오지 않으면 기억을 버리고 서버가 준 값대로 그린다. */
export const MERGED_NOW_MS = 15_000;

/**
 * 방금 끝낸 merge 기억은 실행 당시 응답을 보는 동안만 쓴다.
 * 대상 branch가 되돌아오면 서버가 같은 해시의 새 PASS를 줄 수 있다.
 */
export function keepMergedNow(m: { before: MergeGate; until: number }, gate: MergeGate | undefined, now: number): boolean {
  return now < m.until && gate === m.before;
}

/** 다른 범위의 기록이나 오류 뒤 남은 데이터로 카드 머리를 바꾸지 않는다. */
export function mergedCardState(g: MergeGate | null | undefined, card: { head: string; base: string }, error = false): MergedRecord | null {
  if (error || !g || g.head !== card.head || g.base !== card.base) return null;
  const r = mergedStateOf(g);
  return r && typeof r.newOid === "string" && r.newOid !== "" && typeof r.at === "string" && r.at !== "" ? r : null;
}

/** "refs/heads/main" → "main". */
export const branchName = (ref: string): string => (ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref);

/**
 * 사람 검토 기록이 판정을 바꿀 수 있는 보류인가 - 리뷰가 없거나 AI 리뷰가 실패했을 때만.
 * 사람 검토 기록은 리뷰를 대신할 뿐 승인이 아니다(승인은 적용된 결정 카드 답만) - 승인이 없다는 이유로는 이 칸을 열지 않는다.
 */
export function needsHuman(g: MergeGate | null | undefined): boolean {
  if (g === null || g === undefined || g.evidence === null) return false;
  return g.reasons.some((r) => r === "NO_REVIEW" || r === "AI_REVIEW_FAILED");
}

/** 결정 카드 뱃지 - 효력은 서버의 effective 만 보고 정한다(적용됐어도 오래된 승인은 '효력 없음'). */
export function decisionBadge(d: { answer: string | null; effective: boolean; pending?: string | null }): { tone: "ok" | "bad" | "muted" | "warn"; text: string } {
  const nameOf = (a: string | null | undefined) => (a === "approve" ? "승인" : a === "reject" ? "거절" : a === "hold" ? "보류" : null);
  const name = nameOf(d.answer);
  if (d.effective) return { tone: "ok", text: "카드 승인 · 효력 있음" };
  // 접수만 된 답은 '적용된 답 없음'이 아니라 '적용 전'이라고(ORB-290 E-13) - 효력은 여전히 없다.
  const pending = nameOf(d.pending);
  if (pending !== null) return { tone: "warn", text: `카드 답 ${pending} 접수 · 적용 전` };
  if (name === null) return { tone: "muted", text: "적용된 카드 답 없음" };
  if (d.answer === "reject") return { tone: "bad", text: "카드 거절 · 막음" };
  return { tone: "warn", text: `적용된 카드 답 ${name} · 효력 없음` };
}

// ── 병합 뒤 원격 push(ORB-199) ──
// 3) 원격 push 버튼은 병합을 끝낸 상태(서버가 준 병합 기록 또는 방금 받은 병합 결과)에서만 그린다. 원격·브랜치는 서버가 정하고,
//    보내는 본문은 사람이 본 미리 보기의 viewHash 하나뿐이다. 결과는 서버 응답으로만 판단한다(낙관적 표시 없음).

/** GET …/push 응답 사본(src/merge/push.ts PushPreview). */
export type PushPreview = {
  ok: boolean;
  state: "ready" | "up-to-date" | "refused";
  code: string | null;
  reason: string | null;
  remote: string | null;
  url: string | null;
  branch: string | null;
  localBranch: string | null;
  sha: string | null;
  remoteOid: string | null;
  viewHash: string | null;
};

export type PushResult = { state: "pushed" | "up-to-date"; remote: string; url: string; branch: string; sha: string; viewHash: string };

/** 합칠 것이 없는 변경(head 가 이미 대상 가지에 있음 · 빈 변경)인가 - 판정은 그대로 보류, 화면은 검사·리뷰를 다시 권하지 않는다(ORB-318 T059·S109). */
export function nothingToMerge(g: MergeGate | null | undefined): boolean {
  return g !== null && g !== undefined && g.verdict !== "PASS" && Array.isArray(g.blockers) && g.blockers.some((b) => b.code === "ALREADY_MERGED"); // 읽는 중·다른 모양의 응답이면 아니다
}

/** "원격으로 push" 버튼을 그릴까 - 병합을 끝낸 상태일 때만(병합 전·게이트 보류에는 그리지 않는다). */
export function canShowPush(g: MergeGate | null | undefined, last: MergeResult | null): boolean {
  return last !== null || mergedStateOf(g) !== null;
}

/** 확인창의 [push] 를 켤까 - 서버 미리 보기가 ready 이고 보일 것을 다 알 때만. */
export function canPush(p: PushPreview | null | undefined): boolean {
  return p !== null && p !== undefined && p.ok === true && p.state === "ready" && typeof p.viewHash === "string" && p.viewHash !== "" && p.remote !== null && p.branch !== null && p.sha !== null;
}

/** push 요청 본문 - 미리 보기 지문 하나만(원격·브랜치·강제 옵션은 보내지 않는다). 보낼 수 없으면 null. */
export function pushBody(p: PushPreview | null | undefined): { viewHash: string } | null {
  return canPush(p) ? { viewHash: (p as PushPreview).viewHash as string } : null;
}

/** 서버 결과 → 보일 글. */
export function pushResultText(r: PushResult): string {
  return r.state === "pushed" ? `올렸어요 · 원격 ${branchName(r.branch)} = ${r.sha.slice(0, 7)}` : `이미 올라가 있어요 - ${r.remote} ${branchName(r.branch)} = ${r.sha.slice(0, 7)}`;
}

// ── 거절 뒤 다시 읽기(ORB-252) ──
// 4) 병합·사람 검토 요청이 거절되면(판정이 바뀜·대상 가지가 움직임·결과 tree 가 다름 등) 화면은 그 판정을 더는 믿지 않는다 -
//    즉시 다시 읽고, 다시 읽은 판정(다른 해시)이 올 때까지 보낸 판정 해시로 막아 둔다. 같은 판정이 다시 와도 막힘은 그대로(사람이 「판정 다시 읽기」로 푼다).

/** 거절된 요청이 보냈던 판정 해시 + 사람에게 보일 한국어 이유. */
/** until: 사람이 「판정 다시 읽기」를 누를 때 보던 응답 - 새 응답이 오기 전까지는 거절을 그대로 건다(RV6, 다시 읽는 동안 통과로 보이지 않게). */
export type GateRefusal = { hash: string; text: string; until?: unknown };

const REFUSAL_TEXT: Record<string, string> = {
  MERGE_IN_PROGRESS: MERGE_IN_PROGRESS_TEXT,
  GATE_CHANGED: "화면에서 본 뒤 판정이 바뀌었어요 - 판정을 다시 읽었어요. 새 판정을 확인하고 다시 눌러 주세요",
  TARGET_MOVED: "그 사이 대상 branch 가 움직였어요 - 합치지 않았어요. 판정을 다시 읽었어요",
  RECHECK_REQUIRED: "합친 결과가 판정 때와 달라요 - 합치지 않았어요. 판정을 다시 읽었어요",
  CONFLICT: "실제로 합치다 충돌이 났어요 - 합치지 않았어요. 판정을 다시 읽었어요",
  MERGE_RESULT_UNKNOWN: "merge 뒤 branch 상태를 확인하지 못했어요 - 판정을 다시 읽었어요. 터미널에서 'git log' 와 작업 폴더를 확인해 주세요",
};

/** 같은 서버 이유라도 지금 할 수 있는 행동에 맞춰 화면에서만 바꿔 보여요. */
export function gateReasonText({ code, text, fix, detail }: MergeGate["explain"][number], openCardReady = false, showIssueLinks = false): string {
  if (code === "ORDER_WAITING") {
    const reason = showIssueLinks && detail?.waiting.length ? "먼저 끝나야 할 이슈가 있어요" : text;
    return `${reason}. 이슈 화면에서 먼저 끝내 주세요.`;
  }
  if (code === "ORDER_UNKNOWN") return "이슈 순서를 확인하지 못했어요. 판정을 다시 읽어 주세요.";
  if (openCardReady && code === "STALE" && fix === "card" && text === "이 변경 카드의 승인이 그 뒤 새 카드 버전이나 정책 변경으로 효력을 잃었어요 - 결정 카드에서 새 카드를 받아 다시 정해 주세요") {
    return "앞선 승인은 효력을 잃었어요. 새 카드가 열려 있으니 아래에서 다시 정해 주세요.";
  }
  if (code === "REQUIRED_FINDING_OPEN" && text === "열린 필수 지적이 있어요 - '고쳤음' 또는 '수용'으로 처리하세요") {
    return "열린 필수 지적이 있어요. ‘고쳤음’이나 ‘수용’으로 처리해 주세요.";
  }
  // 서버 글(src/merge/gate.ts)의 'head' 를 위 속성 줄과 같은 이름 '끝 커밋'으로(#436). merge 한 뒤 접힌 안내에도 이 줄이 남는다
  if (code === "ALREADY_MERGED" && text === "head 가 이미 대상 branch 에 들어 있어요 - 합칠 것이 없어요") {
    return "끝 커밋이 이미 대상 branch에 들어 있어요. 합칠 것이 없어요.";
  }
  return text;
}

/** 서버 거절 글 → 한국어 이유. 앞의 코드 접두(GATE_CHANGED: …)는 사람에게 보이지 않는다. 모르는 거절은 서버 글 그대로 + 다시 읽었다는 말. */
export function refusalText(message: string): string {
  const m = /^([A-Z][A-Z_]+): /.exec(message);
  if (m !== null && REFUSAL_TEXT[m[1]!] !== undefined) return REFUSAL_TEXT[m[1]!]!;
  // ORB-260 전·후 서버 글 둘 다
  if (/^머지 게이트가 보류(?:다|예요)/.test(message)) return "merge 게이트가 보류예요. 합치지 않았어요. 판정을 다시 읽었어요.";
  return `${m === null ? message : message.slice(m[0].length)} - 판정을 다시 읽었어요`;
}

/** 저장소 화면이 쥐는 거절 - 판정 해시마다 하나. 한 칸을 같이 쓰면 응답 순서에 따라 다른 판정의 거절을 덮거나 버린다(RV7~RV9). */
export type GateRefusals = Readonly<Record<string, GateRefusal>>;

/** 받은 거절을 그 해시 자리에 둔다. 다른 해시의 거절은 그대로. null(거절이 없을 때의 다시 읽기)은 아무것도 바꾸지 않는다. */
export function keepRefusal(rs: GateRefusals, r: GateRefusal | null): GateRefusals {
  return r === null ? rs : { ...rs, [r.hash]: r };
}

/** 지금 판정 해시의 거절. 판정을 아직 못 읽었으면 없음(그때는 canMerge 가 어차피 막는다). */
export function refusalFor(g: MergeGate | null | undefined, rs: GateRefusals): GateRefusal | null {
  return g === null || g === undefined || !Object.hasOwn(rs, g.gateHash) ? null : rs[g.gateHash]!;
}

/** 지금 판정에 걸린 거절 - 다시 읽은 판정이 다른 해시면 풀린다(새 판정을 보고 다시 정하면 된다). 판정을 못 읽었으면 그대로 막는다. */
export function activeRefusal(g: MergeGate | null | undefined, r: GateRefusal | null): GateRefusal | null {
  if (r === null) return null;
  if (r.until !== undefined && g !== r.until) return null;
  return g === null || g === undefined || g.gateHash === r.hash ? r : null;
}

/** 화면에 보일 판정 - 걸린 거절이 있으면 서버 값이 통과여도 보류로 보인다(fail-closed, 병합 버튼도 canMerge 로 꺼진다). 판정 값 자체는 바꾸지 않는다. */
export function shownGate(g: MergeGate | null | undefined, r: GateRefusal | null): MergeGate | null | undefined {
  return g !== null && g !== undefined && activeRefusal(g, r) !== null ? { ...g, verdict: "HOLD" } : g;
}

/** 판정 근거 칩 넷(검사·AI 리뷰·사람 검토·카드) - 색에만 기대지 않게 늘 기호 + 글자(ORB-290 C-15). 판정에는 쓰지 않는다. */
export type GateChip = { key: string; tone: "ok" | "bad" | "muted" | "warn" | "info"; sym: string; text: string };
export function gateChips(ev: NonNullable<MergeGate["evidence"]>): GateChip[] {
  const st = (s: string) => (Object.hasOwn(STATE, s) ? STATE[s]! : { sym: "?", text: "알 수 없음" });
  const d = decisionBadge(ev.decision);
  const dSym = d.tone === "ok" ? "✓" : d.tone === "bad" ? "✕" : d.tone === "warn" ? "◇" : "-";
  const humanOk = ev.humanReviews.some((h) => h.fresh);
  return [
    // 대상 가지가 움직여 합친 결과를 아직 검사하지 않았으면 '오래됨'(다시 검사하면 풀릴 것 같은 말) 대신 그 사실을(ORB-318 S077)
    { key: "check", tone: ev.check.state === "PASS" ? "ok" : "warn", sym: st(ev.check.state).sym, text: ev.check.targetMoved === true ? "검사 - 합친 결과와 다름" : `검사 ${st(ev.check.state).text}` },
    { key: "ai", tone: ev.ai.state === "NO_FINDINGS" ? "info" : "warn", sym: st(ev.ai.state).sym, text: `AI 리뷰 ${st(ev.ai.state).text}` },
    { key: "human", tone: humanOk ? "ok" : "muted", sym: humanOk ? "✓" : "-", text: `사람 검토 ${ev.humanReviews.length}건` },
    { key: "card", tone: d.tone, sym: dSym, text: d.text },
  ];
}
