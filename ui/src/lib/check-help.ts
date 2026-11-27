// 검사가 막히거나 실패했을 때 "다음에 무엇을 하면 되는지"(ORB-253) - React 없는 순수 함수, 시험이 직접 부른다.
// 1) 정책(.orbit/policy.json)이 없으면 원문 코드 대신 어디에 무엇을 두는지 + 최소 예시. Orbit 이 저장소에 파일을 쓰지는 않는다.
// 2) 결정 카드 빈틈의 터미널 안내('orbit check run')는 화면 버튼 기준으로 바꿔 보인다 - 카드 화면 해시는 서버 글 그대로라 바꾸지 않는다.
// 3) 게이트 보류 이유마다 그것을 푸는 길(검사 실행·AI 리뷰·결정 카드·지적 처리).
import { staleTextKnown } from "./decision.ts";
import { josa } from "./plain.ts";

export const POLICY_PATH = ".orbit/policy.json";

/** 가장 작은 검사 규칙 - node:test 를 TAP 으로 돌리는 예. 저장소에 맞게 명령만 바꾸면 된다. */
export const POLICY_EXAMPLE = `{
  "schemaVersion": 0,
  "commands": [
    { "name": "test", "run": "node --test --test-reporter=tap", "report": "tap" }
  ],
  "minRun": 1,
  "maxSkipped": 0
}
`;

/** commands에 더하는 선택 검사. 기준 스펙은 로컬 git 객체, 새 스펙은 검사 중인 사본에서 읽는다. */
export const CONTRACT_CHECK_EXAMPLE = String.raw`{ "name": "contract", "run": "oasdiff breaking --config \"/absolute/path/to/trusted-oasdiff.yaml\" --fail-on ERR --allow-external-refs=false main:openapi.yaml openapi.yaml", "report": "none" }`;
export const CONTRACT_CHECK_STEPS: readonly string[] = [
  "OpenAPI 예시예요. 사용할 도구는 직접 골라 설치해 주세요 - Orbit 은 깔지 않아요.",
  "이 줄을 검사 규칙표의 commands 목록에 더해 주세요. 기존 TAP 검사 한 개는 그대로 두고, 계약 검사는 종료 코드만 봐요.",
  "저장소 밖에 내용이 {}인 설정 파일을 미리 만들고, --config 뒤의 경로를 그 파일의 절대 경로로 바꿔 주세요. 경로의 큰따옴표는 남겨 주세요.",
  "Windows에서는 C:/경로/oasdiff.yaml처럼 슬래시를 쓰거나 JSON에서 역슬래시를 두 번 써 주세요.",
  "이렇게 하면 검사 대상 commit의 oasdiff 설정 파일을 읽지 않아요.",
  "main을 merge 대상 branch 이름으로, 파일 경로를 저장소에 맞게 바꿔 주세요. 이 예시는 그 branch의 지금 끝과 견줘요.",
  "Orbit 검사에서 따로 지정한 기준 커밋은 이 명령에 전달되지 않아요. 대상 branch가 이미 깨는 변경을 담고 있으면 잡지 못해요.",
  "기준 스펙은 로컬 git에서, 새 스펙은 검사 작업 사본에서 읽어요. 스펙의 외부 참조는 꺼요.",
  "이 옵션은 oasdiff 1.18.1 이상에서 git 기준 스펙에도 적용돼요.",
  "깨는 변경이 있으면 검사에 실패해요. 검사 뒤 작업 사본에 새 파일이나 수정한 파일을 남기지 않아요.",
];

export const NO_POLICY_TITLE = "이 저장소에는 검사 규칙(.orbit/policy.json)이 없어요";
const MAKE_POLICY = `저장소 맨 위에 ${POLICY_PATH}${josa(POLICY_PATH, "을", "를")} 만들고 아래 예시처럼 검사 명령을 적어 주세요(테스트 결과를 TAP 으로 내면 몇 개가 돌았는지까지 세요).`;
export const NO_POLICY_STEPS: readonly string[] = [
  MAKE_POLICY,
  "기본 branch(main 등)에 커밋해 주세요 - Orbit 은 base 커밋에 있는 규칙만 믿어요(작업 중인 파일은 쓰지 않아요).",
  "그다음 「검사 실행」을 다시 눌러 주세요.",
];

/** 서버 코드·글이 '정책 없음' 인가. */
export function isNoPolicy(code: string | null | undefined, message?: string | null): boolean {
  return code === "NO_POLICY" || (typeof message === "string" && /^NO_POLICY\b/.test(message));
}

/** 「검사 실행」이 영수증을 못 냈을 때 알림 글 - 정책 없음은 원문 대신 쉬운 말로. */
export function checkFailText(message: string | null | undefined): string {
  if (isNoPolicy(null, message)) return `검사 못 함 - ${NO_POLICY_TITLE}. 화면의 안내를 따라 만들어 주세요`;
  return `검사 못 함: ${message ?? "이유를 모르겠어요"}`;
}

const RUN_CHECK = "「검사 실행」을 눌러 주세요(터미널에서는 orbit check run)";

/**
 * 카드 빈틈 글을 화면 기준으로(ORB-290 S36) - 서버 빈틈은 카드 화면 해시에 든 글이라 서버 글을 바꾸지 않고 화면에서만 바꾼다.
 * 반말을 해요체로, 문장 속 영어 코드(STALE_TREE·DIRTY_WORKTREE …)는 떼어 code 로(화면은 작은 표지로), 터미널 명령 안내는 「검사 실행」 버튼으로.
 * 모르는 글은 그대로 둔다.
 */
export function gapView(g: string): { text: string; code: string | null } {
  const why = (code: string): string => {
    const t = staleTextKnown(code);
    return t === null ? "" : ` - ${t}`;
  };
  let m: RegExpExecArray | null;
  if ((m = /^검사 영수증이 오래됐다\((.+?)\) — 'orbit check run' 을 다시 해야 한다$/.exec(g))) return { text: `검사 기록이 오래됐어요${why(m[1]!)} - ${RUN_CHECK}`, code: m[1]! === "?" ? null : m[1]! };
  if (/^검사 영수증이 없다 — 'orbit check run' 이 필요하다$/.test(g)) return { text: `검사 기록이 없어요 - ${RUN_CHECK}`, code: null };
  if ((m = /^AI 리뷰가 오래됐다\((.+?)\)$/.exec(g))) return { text: `AI 리뷰가 오래됐어요${why(m[1]!)} - 「AI 리뷰」를 다시 돌려 주세요`, code: m[1]! === "?" ? null : m[1]! };
  if (g === "AI 리뷰가 없다 — 머지 게이트는 AI 리뷰나 사람 검토 기록을 요구한다") return { text: "AI 리뷰가 없어요. merge 게이트에는 AI 리뷰나 사람 검토 기록이 필요해요.", code: null };
  if ((m = /^AI 리뷰가 실패·중단됐다(.*)$/.exec(g))) return { text: `AI 리뷰가 실패·중단됐어요${m[1]}`, code: null };
  if ((m = /^검사는 통과했지만 보류 이유가 있다: (.+)$/.exec(g))) return { text: "검사는 통과했지만 보류 이유가 있어요. 아래 merge 게이트에서 이유를 확인해 주세요.", code: m[1]! };
  if ((m = /^검사 결과를 믿을 수 없다\(미검증\): (.+)$/.exec(g))) return { text: `검사 결과를 믿을 수 없어요(미검증) - ${RUN_CHECK}`, code: m[1]! };
  if ((m = /^검사가 실행되지 못했다: (.+)$/.exec(g))) return { text: `검사가 실행되지 못했어요 - ${RUN_CHECK}`, code: m[1]! };
  if ((m = /^(.*)AI 리뷰 상태를 알 수 없다$/.exec(g))) return { text: `${m[1]}AI 리뷰 상태를 알 수 없어요`, code: null };
  if ((m = /^(.+) — 리뷰어를 바꿔도 가려지지 않는다$/.exec(g))) return { text: `${m[1]} - 리뷰어를 바꿔도 가려지지 않아요`, code: null };
  // 서버 빈틈 글(src/runner/card.ts)은 카드 view 에 들어 viewHash 의 입력이라 그대로 둔다 - 화면에서만 - 로(ORB-432)
  if (g === "사람 검토 기록의 신원이 확인되지 않았어요 — 리뷰로 쓸 수 없어요") return { text: "사람 검토 기록의 신원이 확인되지 않았어요 - 리뷰로 쓸 수 없어요", code: null };
  return { text: g, code: null };
}

/** 카드 빈틈 글(해요체·코드 뗌) - 글만. */
export const gapText = (g: string): string => gapView(g).text;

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

/** 사람 검토 '검토함(승인)' 기록은 이 변경의 최신 검사 영수증이 있어야 남길 수 있다(서버도 거절) - 없으면 이유. 거절 기록은 영수증이 없어도 된다. */
export const HUMAN_NEEDS_CHECK = "검사를 먼저 해야 '검토함'으로 남길 수 있어요 - 「검사 실행」을 눌러 주세요";
/** 대상 가지가 움직여 합친 결과가 검사한 tree 와 다를 때 - 「검사 실행」으로는 안 풀린다(ORB-318 S077, 서버 TARGET_MOVED_TEXT 와 같은 길). */
// 같은 사실은 위 보류 이유 줄이 한 번 말한다 - 여기서는 그 줄을 가리키기만(ORB-328 5·6, 같은 말 세 번).
export const HUMAN_TARGET_MOVED = "위 보류 이유대로 대상 branch 를 합친 새 커밋을 검사해야 '검토함'으로 남길 수 있어요";
export function humanApproveWhy(check: { state: string; receiptId: string | null; targetMoved?: boolean } | null | undefined): string | null {
  if (check === null || check === undefined) return HUMAN_NEEDS_CHECK;
  if (check.targetMoved === true) return HUMAN_TARGET_MOVED;
  return check.receiptId === null || check.state === "STALE" ? HUMAN_NEEDS_CHECK : null; // 서버 recordHumanReview 와 같은 조건
}

/** 「병합」이 꺼진 이유를 눈에 보이게(title 만이 아니라). */
export const MERGE_OFF_TEXT = "판정이 통과일 때만 합칠 수 있어요 - 위 보류 이유를 먼저 풀어 주세요";
/** 합칠 것이 없는 변경(head 가 이미 대상 가지에 있음)의 「병합」 꺼짐 이유 - 위 '풀지 않아도 돼요'와 엇갈리지 않게 풀라고 하지 않는다(ORB-328 1~4). */
export const endCommitInTargetText = (branch: string): string => `끝 커밋이 이미 ${branch} branch에 들어 있어요.`;
export const nothingMergeText = (branch: string): string => `합칠 것이 없어요. ${endCommitInTargetText(branch)}`;

/** 실패 이름 칸 머리 - 보이는 수와 전체 수(상한을 넘으면 그렇다고). 이름을 못 찾았으면 로그로 안내. */
export function failuresHead(shown: number, total: number): string {
  if (total === 0) return "실패한 테스트 이름을 찾지 못했어요 - 아래 로그를 확인해 주세요";
  return total > shown ? `실패한 테스트 ${total}개 중 ${shown}개` : `실패한 테스트 ${total}개`;
}

/**
 * 변경 화면 머리의 주 버튼(채운 버튼) 하나 - 다음 할 일(ORB-290 C-15). 검사가 통과가 아니면 「검사 실행」, 검사는 됐고 AI 리뷰가 없거나 낡았으면 「AI 리뷰」,
 * 둘 다 됐으면 없음(테두리 버튼 둘). 판정에는 쓰지 않는다.
 */
export function headerPrimary(check: string | null | undefined, ai: string | null | undefined): GateFix | null {
  if (check !== "PASS") return "check";
  if (ai !== "NO_FINDINGS" && ai !== "FINDINGS") return "review";
  return null;
}
