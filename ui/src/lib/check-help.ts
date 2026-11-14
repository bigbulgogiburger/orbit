// 검사가 막히거나 실패했을 때 "다음에 무엇을 하면 되는지"(ORB-253) — React 없는 순수 함수, 시험이 직접 부른다.
// 1) 정책(.orbit/policy.json)이 없으면 원문 코드 대신 어디에 무엇을 두는지 + 최소 예시. Orbit 이 저장소에 파일을 쓰지는 않는다.
// 2) 결정 카드 빈틈의 터미널 안내('orbit check run')는 화면 단추 기준으로 바꿔 보인다 — 카드 화면 해시는 서버 글 그대로라 바꾸지 않는다.
// 3) 게이트 보류 이유마다 그것을 푸는 길(검사 실행·AI 리뷰·결정 카드·지적 처리).

export const POLICY_PATH = ".orbit/policy.json";

/** 가장 작은 검사 규칙 — node:test 를 TAP 으로 돌리는 예. 저장소에 맞게 명령만 바꾸면 된다. */
export const POLICY_EXAMPLE = `{
  "schemaVersion": 0,
  "commands": [
    { "name": "test", "run": "node --test --test-reporter=tap", "report": "tap" }
  ],
  "minRun": 1,
  "maxSkipped": 0
}
`;

export const NO_POLICY_TITLE = "이 저장소에는 검사 규칙(.orbit/policy.json)이 없어요";
const MAKE_POLICY = `저장소 맨 위에 ${POLICY_PATH} 를 만들고 아래 예시처럼 검사 명령을 적어 주세요(테스트 결과를 TAP 으로 내면 몇 개가 돌았는지까지 세요).`;
export const NO_POLICY_STEPS: readonly string[] = [
  MAKE_POLICY,
  "기본 가지(main 등)에 커밋해 주세요 — Orbit 은 base 커밋에 있는 규칙만 믿어요(작업 중인 파일은 쓰지 않아요).",
  "그다음 「검사 실행」을 다시 눌러 주세요.",
];

/** 서버 코드·글이 '정책 없음' 인가. */
export function isNoPolicy(code: string | null | undefined, message?: string | null): boolean {
  return code === "NO_POLICY" || (typeof message === "string" && /^NO_POLICY\b/.test(message));
}

/** 「검사 실행」이 영수증을 못 냈을 때 알림 글 — 정책 없음은 원문 대신 쉬운 말로. */
export function checkFailText(message: string | null | undefined): string {
  if (isNoPolicy(null, message)) return `검사 못 함 — ${NO_POLICY_TITLE}. 화면의 안내를 따라 만들어 주세요`;
  return `검사 못 함: ${message ?? "이유를 모르겠어요"}`;
}

/** 카드 빈틈 글을 화면 기준으로 — 터미널 명령 안내를 「검사 실행」 단추로(명령은 괄호로 보조). 다른 글은 그대로. */
export function gapText(g: string): string {
  return g.replace(/ — 'orbit check run' (?:이 필요하다|을 다시 해야 한다)$/, " — 「검사 실행」을 눌러 주세요(터미널에서는 orbit check run)");
}

/** 게이트 보류 이유(코드) → 푸는 길. 모르는 코드는 길을 지어내지 않는다(null). */
export type GateFix = "check" | "review" | "card" | "findings";
const FIX: Readonly<Record<string, GateFix>> = {
  NO_EVIDENCE: "check",
  OTHER_TREE: "check",
  NO_REPORT_OR_ZERO_RUN: "check",
  MASKED_FAILURE: "check",
  DIRTY_WORKTREE: "check",
  RECHECK_REQUIRED: "check",
  STALE: "check",
  NO_REVIEW: "review",
  AI_REVIEW_FAILED: "review",
  NO_APPROVAL: "card",
  AI_NOT_APPROVAL: "card",
  NO_APPLIED_APPROVAL: "card",
  IDENTITY_UNVERIFIED: "card",
  REQUIRED_FINDING_OPEN: "findings",
  OTHER_PROFILE_FINDING_OPEN: "findings",
};
export function fixOf(code: string): GateFix | null {
  return FIX[code] ?? null;
}
export const FIX_LABEL: Readonly<Record<GateFix, string>> = { check: "검사 실행", review: "AI 리뷰", card: "결정 카드로", findings: "지적 처리로" };

/** 사람 검토 '검토함(승인)' 기록은 이 변경의 최신 검사 영수증이 있어야 남길 수 있다(서버도 거절) — 없으면 이유. 거절 기록은 영수증이 없어도 된다. */
export const HUMAN_NEEDS_CHECK = "검사를 먼저 해야 '검토함'으로 남길 수 있어요 — 「검사 실행」을 눌러 주세요";
export function humanApproveWhy(check: { state: string; receiptId: string | null } | null | undefined): string | null {
  if (check === null || check === undefined) return HUMAN_NEEDS_CHECK;
  return check.receiptId === null || check.state === "STALE" ? HUMAN_NEEDS_CHECK : null; // 서버 recordHumanReview 와 같은 조건
}

/** 「병합」이 꺼진 이유를 눈에 보이게(title 만이 아니라). */
export const MERGE_OFF_TEXT = "판정이 통과일 때만 합칠 수 있어요 — 위 보류 이유를 먼저 풀어 주세요";

/** 실패 이름 칸 머리 — 보이는 수와 전체 수(상한을 넘으면 그렇다고). 이름을 못 찾았으면 로그로 안내. */
export function failuresHead(shown: number, total: number): string {
  if (total === 0) return "실패한 테스트 이름을 찾지 못했어요 — 아래 로그를 확인해 주세요";
  return total > shown ? `실패한 테스트 ${total}개 중 ${shown}개` : `실패한 테스트 ${total}개`;
}
