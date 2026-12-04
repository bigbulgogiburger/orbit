// 상태 이름표 - 색에 기대지 않게 늘 기호 + 글자를 함께 쓴다.
export type ToneName = "ok" | "bad" | "warn" | "info" | "muted" | "brand";
export type StateMeta = { sym: string; text: string; tone: ToneName };

/** 여러 화면이 공유하는 상태 표지. 한 기호는 표 안에서 한 상태에만 쓴다. */
export const SHARED_STATUS = {
  idle: { sym: "⏸", text: "쉬는 중", tone: "muted" },
  enabled: { sym: "●", text: "켜짐", tone: "ok" },
  disabled: { sym: "○", text: "꺼짐", tone: "muted" },
  open: { sym: "◆", text: "결정 대기", tone: "info" },
  answered: { sym: "▲", text: "접수됨 · 적용 대기", tone: "warn" },
  running: { sym: "▶", text: "실행 중", tone: "info" },
  held: { sym: "◇", text: "보류", tone: "warn" },
  rejected: { sym: "⊖", text: "거절했어요", tone: "warn" },
  blocked: { sym: "■", text: "막힘", tone: "bad" },
  failed: { sym: "✕", text: "실패", tone: "bad" },
  done: { sym: "✓", text: "완료", tone: "ok" },
  paused: { sym: "‖", text: "멈춤", tone: "warn" },
  retired: { sym: "⊣", text: "은퇴", tone: "muted" },
} as const satisfies Record<string, StateMeta>;

export type SharedStatus = keyof typeof SHARED_STATUS;
export const enabledStatus = (enabled: boolean) => enabled ? "enabled" : "disabled";

export const TONE_SYMBOL: Record<ToneName, string> = {
  ok: "✓", bad: "✕", warn: "▲", info: "◆", muted: "○", brand: "●",
};

export const STATE: Record<string, StateMeta> = {
  PASS: { sym: "✓", text: "통과", tone: "ok" },
  FAILED: SHARED_STATUS.failed,
  HOLD: SHARED_STATUS.held,
  UNVERIFIED: { sym: "?", text: "미검증", tone: "warn" },
  NOT_RUN: { sym: "○", text: "미실행", tone: "warn" },
  STALE: { sym: "↻", text: "오래됨", tone: "warn" },
  FINDINGS: { sym: "!", text: "지적 있음", tone: "warn" },
  NO_FINDINGS: { sym: "·", text: "지적 없음 · 승인 아님", tone: "info" },
  UNKNOWN: { sym: "?", text: "알 수 없음", tone: "warn" },
  OPEN: SHARED_STATUS.open,
  ANSWERED: SHARED_STATUS.answered,
  APPLIED: { sym: "✓", text: "적용됨", tone: "ok" },
  EXPIRED: { sym: "↻", text: "만료", tone: "warn" },
  VOID: { sym: "⊘", text: "효력 없음", tone: "warn" },
  RECORDED: { sym: "·", text: "적용됨 · 기록만", tone: "muted" },
  ELSEWHERE: { sym: "↗", text: "다른 변경의 답 · 여기엔 효력 없음", tone: "muted" },
  SUPERSEDED: { sym: "↻", text: "새 버전으로 대체", tone: "muted" },
  open: SHARED_STATUS.open,
  answered: SHARED_STATUS.answered,
  applied: { sym: "✓", text: "적용됨", tone: "ok" },
  expired: { sym: "↻", text: "만료", tone: "warn" },
  superseded: { sym: "↻", text: "대체됨", tone: "muted" },
  running: SHARED_STATUS.running,
  succeeded: { sym: "✓", text: "성공", tone: "ok" },
  "check-failed": { sym: "✕", text: "검사 실패", tone: "bad" },
  "check-unknown": { sym: "?", text: "검사 미확인", tone: "warn" },
  failed: SHARED_STATUS.failed,
  cancelled: { sym: "○", text: "취소", tone: "muted" },
  held: SHARED_STATUS.held,
  active: { sym: "●", text: "활동", tone: "ok" },
  paused: { sym: "‖", text: "멈춤", tone: "warn" },
  retired: { sym: "○", text: "은퇴", tone: "muted" },
  pass: { sym: "✓", text: "사용 가능", tone: "ok" },
  warn: { sym: "!", text: "주의", tone: "warn" },
  fail: { sym: "✕", text: "사용 불가", tone: "bad" },
};

/** 서버 행동 실행 결과(ORB-250) - 서버 src/observe/operations.ts `outcomeOf` 의 값. 원값(failed 등)을 그대로 보이지 않는다. */
export const ACTION_RUN: Record<string, StateMeta> = {
  running: SHARED_STATUS.running,
  succeeded: { sym: "✓", text: "실행함 · 성공", tone: "ok" },
  failed: { sym: "✕", text: "실행했지만 실패", tone: "bad" },
  "not-run": { sym: "○", text: "실행 안 함", tone: "warn" },
  unknown: { sym: "?", text: "결과 모름", tone: "warn" },
};
/** 서버 결과 글(`src/observe/operations.ts` outcomeOf·다시 누름)이 스스로 상태를 말하며 시작하는 말머리. */
const RESULT_LEAD = /^(?:결과 모름|실행 결과 모름|실행했지만 실패했어요|실행하지 않았어요|이미 한 번 실행했어요)/;
/** 결과 글이 서버가 쓴 안내 문장이면 true - 문장은 비례 글꼴, 서버 출력 원문만 고정폭 pre(ORB-316 H-21). */
export function actionResultIsSentence(result: string): boolean {
  return RESULT_LEAD.test(result.trim());
}
/** 결과 글 머리 중 상태 표지(✕ 실행했지만 실패·? 결과 모름·○ 실행 안 함)가 이미 말한 부분. 실패의 괄호(종료 코드)는 살린다. */
const BADGE_SAID: Readonly<Record<string, RegExp>> = {
  failed: /^실행했지만 실패했어요(?:\(([^()]*)\))?\s*(?:[—-]\s*)?/,
  unknown: /^(?:실행 )?결과 모름\s*(?:[—-]\s*)?/,
  "not-run": /^실행하지 않았어요\s*(?:[—-]\s*)?/,
};
/**
 * 표지 옆 결과 본문 - 표지가 말한 상태를 본문 머리에서 다시 말하지 않는다(ORB-329 8: '✕ 실행했지만 실패' + '실행했지만 실패했어요(…)').
 * 지울 머리가 없으면 그대로. 알림(actionRunToast)은 표지 없이 글만 보이므로 이것을 쓰지 않는다.
 */
export function actionResultBody(status: string, result: string): string {
  const text = result.trim();
  const m = Object.hasOwn(BADGE_SAID, status) ? BADGE_SAID[status]!.exec(text) : null; // GUARD:orb329-action-once
  if (m === null) return text;
  return [m[1]?.trim(), text.slice(m[0].length).trim()].filter((x) => x).join(" - ");
}
/**
 * 실행을 누른 직후 알림 글 - 서버가 준 결과(이미 가린 것). 결과 글이 스스로 상태를 말하면 그대로, 아니면(성공의 서버 출력 등) 표지 글자를 앞에
 * 한 번만 붙인다 - '결과 모름 - 결과 모름 - …' 처럼 같은 말이 두 번 나오지 않게(ORB-281).
 */
export function actionRunToast(r: { status: string; result: string }): { text: string; tone: "ok" | "bad" | "warn" } {
  const label = ACTION_RUN[r.status]?.text ?? "결과 모름";
  const result = r.result.trim();
  const text = RESULT_LEAD.test(result) ? result : result === "" ? label : `${label} - ${result}`;
  return { text: text.slice(0, 300), tone: r.status === "succeeded" ? "ok" : r.status === "failed" ? "bad" : "warn" };
}

export const WORK: Record<string, StateMeta> = {
  backlog: { sym: "◌", text: "백로그", tone: "muted" },
  todo: { sym: "◯", text: "할 일", tone: "info" },
  in_progress: { sym: "●", text: "진행 중", tone: "brand" },
  in_review: { sym: "◆", text: "검토 중", tone: "warn" },
  blocked: SHARED_STATUS.blocked,
  done: SHARED_STATUS.done,
  cancelled: { sym: "○", text: "취소", tone: "muted" },
};
export const WORK_BOARD = ["in_progress", "in_review", "blocked", "todo", "backlog", "done", "cancelled"] as const;
/** 사람이 옮길 수 있는 다음 상태(진행 중으로 들어가는 길은 담당 에이전트의 집기뿐). */
export const WORK_NEXT: Record<string, string[]> = {
  backlog: ["todo", "cancelled"],
  todo: ["backlog", "blocked", "cancelled"],
  in_review: ["done", "todo", "blocked"],
  blocked: ["todo", "cancelled"],
  done: ["todo"],
  cancelled: ["backlog"],
  in_progress: [],
};
/** 일감 종류까지 보는 다음 상태 - 관측 장애(incident)의 할 일은 사람이 바로 끝(done)으로 옮길 수 있다(서버 예외와 같은 조건). 표(WORK_NEXT)는 그대로. */
export function workNextOf(w: { status: string; kind: string }): string[] {
  const base = WORK_NEXT[w.status] ?? [];
  return w.kind === "incident" && w.status === "todo" ? ["done", ...base] : base;
}
/** 사람·에이전트·터미널·Orbit 이 아닌 낸 이(서버 안의 부품)의 화면 이름 - 모르는 값은 그대로 둔다. 디렉터리(use-directory)와 이슈 상세가 같이 쓴다. */
export const OTHER_ACTOR: Readonly<Record<string, string>> = { observe: "모니터링", heartbeat: "하트비트" };
/** 사람·에이전트가 아닌 낸 이의 화면 이름 - 터미널(cli·cli:이름) · Orbit(system·빈 값) · 서버 부품(OTHER_ACTOR) · 모르는 값은 그대로. 디렉터리(dir.actor)와 이슈 상세가 이 한 곳을 쓴다. */
export function otherActorName(raw: string): string {
  if (raw.startsWith("cli:")) return `터미널 · ${raw.slice(4)}`;
  if (raw === "cli") return "터미널";
  if (raw === "system" || raw === "") return "Orbit";
  return OTHER_ACTOR[raw] ?? raw;
}
export const WORK_KIND: Record<string, string> = { task: "작업", incident: "장애", change: "변경 요청", inquiry: "문의", routine: "정기 점검", alert: "알림" };
export const PRIORITY: Record<string, { text: string; tone: ToneName }> = {
  P1: { text: "긴급", tone: "bad" },
  P2: { text: "높음", tone: "warn" },
  P3: { text: "보통", tone: "info" },
  P4: { text: "낮음", tone: "muted" },
};

export const MODE: Record<string, string> = { general: "일반", si: "SI(구축)", sm: "SM(운영)" };
export const ROLE: Record<string, string> = { lead: "담당", builder: "구현", reviewer: "리뷰", qa: "QA", ops: "운영" };
/** 에이전트 역할 원값 → 화면 이름. 한 화면의 두 고르기 칸이 같은 이름을 쓰게 한 곳에서(ORB-432). 표에 없으면 원값 그대로. */
export const roleName = (role: string): string => (Object.hasOwn(ROLE, role) ? ROLE[role]! : role);
export const PERSON_ROLE: Record<string, string> = { owner: "전체 owner(전체 설정 관리)", approver: "approver(결정 가능)", viewer: "viewer(보기만)" };
/** 프로젝트 구성원 역할 - 전체 owner 와 헷갈리지 않게 '프로젝트 owner'(ORB-244). */
export const MEMBER_ROLE: Record<string, string> = { owner: "프로젝트 owner(관리)", approver: "approver(결정 가능)", viewer: "viewer(보기만)" };
export const BRAIN_KIND: Record<string, string> = { "claude-code": "Claude Code", codex: "Codex", orbit: "API 직접", fake: "시험용 모델" }; // ORB-436: 서버 이름표(시험용 모델(실제 모델 아님))와 같은 말
export const RUN_KIND: Record<string, string> = { watch: "지켜보기", delegate: "위임", routine: "정기 점검", alert: "알림", manual: "사람이 시작", "skill-summary": "스킬 요약", review: "AI 리뷰", "skill-build": "스킬 만들기", "skill-test": "스킬 시험", "skill-grade": "스킬 채점", "observe-template": "명령 템플릿 만들기" };
/** 배포 상태(ORB-255) - 색만으로 구분하지 않게 기호 + 글자. 서버 Deployment.status 전부. */
export const DEPLOY_STATE: Record<string, StateMeta> = {
  reserved: { sym: "○", text: "요청 준비", tone: "info" },
  queued: { sym: "◷", text: "대기", tone: "info" },
  running: SHARED_STATUS.running,
  // 앱 검증은 아직 - 성공 색(초록)이 아니라 대기 색(ORB-255 Z-24)
  succeeded: { sym: "◷", text: "Jenkins 빌드 성공 · 앱 검증 대기", tone: "info" },
  failed: SHARED_STATUS.failed,
  aborted: { sym: "✕", text: "중단", tone: "bad" },
  unknown: { sym: "?", text: "모름 · 재전송하지 않음", tone: "warn" },
  held: SHARED_STATUS.held,
};
/** 배포 대상 상태(ORB-255). 서버 상태와 화면 문구는 따로 둔다. */
export const TARGET_STATE: Record<string, StateMeta> = {
  enabled: { sym: "✓", text: "확인됨", tone: "ok" },
  unverified: { sym: "!", text: "연결 시험이 남았어요", tone: "warn" },
  archived: SHARED_STATUS.disabled,
};
export const COST_STATUS: Record<string, string> = { reported: "보고됨", estimated: "추정", unpriced: "가격 모름", subscription: "구독", none: "비용 없음" };
export const ANSWER: Record<string, string> = { approve: "승인", reject: "거절", hold: "보류" };
/** 홈 피드의 서버 글 '권장: <답>'을 승인 카드 목록과 같은 '추천: <답>'으로(ORB-432). 서버는 한글 답 이름을, 옛 빌드는 영어 원값을 보낸다. */
/** 승인 카드 새 알림(approval.new): 옛 빌드가 저장한 제목 '결정 카드: …'과 본문을 지금 말로(ORB-432). 저장된 글은 그대로 두고 화면에서만 바꿔 보인다. */
const OLD_APPROVAL_NOTICE_BODY = "Orbit 웹의 승인 카드에서 보고 답하세요. 답은 적용해야 확정돼요.";
const PRE_ONE_ACT_NOTICE_BODY = "승인 카드에서 답한 뒤 「적용」을 눌러 주세요.";
export const APPROVAL_NOTICE_BODY = "승인 카드에서 내용을 보고 정해 주세요.";
/**
 * 승인 카드 제목 - 저장된 제목(확인값 입력)은 그대로 두고 화면에서만 지금 말로(#436). 모르는 제목은 그대로.
 * - 옛 무인 끄기 카드 '무인 로컬 실행을 끌까요?' → 종류 이름(이 PC 무인 실행 허용)과 같은 말
 * - 공수 확정의 'N건(합계)': 적용할 때 승인한 사람의 기록은 빠져서 실제로 확정되는 수와 다를 수 있다. 틀릴 수 있는 수는 빼고 보인다
 */
const OLD_UNATTENDED_OFF_TITLE = /^(.+): 무인 로컬 실행을 끌까요\?$/;
const TIME_CONFIRM_TITLE = /^(.+): (\d{4}-\d{2}) 공수 \d+건\([^()]*\)을 확정할까요\?$/;
/** 착수 카드 제목(src/delegate/start-card.ts) - 「모델 에게」를 본문 · 다른 글과 같은 붙임으로(#436 가 12). */
const START_TITLE = /^(.+) 에게 위임할까요\?$/;
export function cardTitleText(title: string): string {
  const off = OLD_UNATTENDED_OFF_TITLE.exec(title);
  if (off) return `${off[1]}: 이 PC 무인 실행 허용을 끌까요?`;
  const time = TIME_CONFIRM_TITLE.exec(title);
  if (time) return `${time[1]}: ${time[2]} 공수를 확정할까요?`;
  const start = START_TITLE.exec(title);
  return start ? `${start[1]}에게 위임할까요?` : title;
}
export function noticeText(n: { kind: string; title: string; body: string }): { title: string; body: string } {
  if (n.kind === "heartbeat.failed") return { title: n.title.replace(/(^|: )이슈 집기가 끝나지 못했어요$/, "$1이슈 가져오기가 끝나지 못했어요"), body: n.body };
  if (n.kind !== "approval.new") return { title: n.title, body: n.body };
  return { title: cardTitleText(n.title.startsWith("결정 카드: ") ? `승인 카드: ${n.title.slice("결정 카드: ".length)}` : n.title), body: n.body === OLD_APPROVAL_NOTICE_BODY || n.body === PRE_ONE_ACT_NOTICE_BODY ? APPROVAL_NOTICE_BODY : n.body };
}
export const recommendLine = (body: string): string => body.replace(/^권장: (.+)$/, (_, a: string) => `추천: ${Object.hasOwn(ANSWER, a) ? ANSWER[a] : a}`);
/** 승인 카드 종류(registerApprovalKind 전부) - 모르는 값은 코드를 그대로 보이지 않는다. */
export const APPROVAL_KIND: Record<string, string> = {
  "unattended-local": "이 PC 무인 실행 허용",
  "budget-raise": "예산 한도 올리고 재개",
  "delegate-start": "위임 시작",
  deploy: "Jenkins 배포 요청",
  "heartbeat-stuck": "막힌 담당 에이전트",
  "observe-action": "서버 행동",
  "observe-template": "모니터링 명령 템플릿 고정",
  "time-confirm": "공수 확정",
  "skill-activate": "스킬 켜기",
  "brain-permission": "권한 넓히기",
};
export const approvalKindText = (kind: string): string => APPROVAL_KIND[kind] ?? "다른 종류 카드";
/** 권한이 없어 막힌 버튼의 이유. 서버 403 은 그대로다 - 이것은 보이는 모양일 뿐이다. */
export const VIEW_ONLY_REASON = "보기만 할 수 있는 계정이라 누를 수 없어요";
export const SEVERITY: Record<string, StateMeta> = {
  info: { sym: "●", text: "정보", tone: "info" },
  warn: { sym: "▲", text: "주의", tone: "warn" },
  urgent: { sym: "■", text: "긴급", tone: "bad" },
};
/** 홈 '나를 기다리는 것' 표지 - 색만으로 두지 않고 기호도(ORB-314 I-20, #299 규칙). */
export const ATTENTION: Record<string, { sym: string; label: string; tone: ToneName; verb: string }> = {
  decide: { sym: "◆", label: "결정 요청", tone: "brand", verb: "결정하러 가기" },
  // 승인 화면 표지와 같은 꼴(ORB-326 7) - ✓ 는 성공·적용됨에만, 빈틈은 겹치지 않게 △
  apply: { sym: "▲", label: "접수됨 · 적용 대기", tone: "warn", verb: "적용하러 가기" },
  gap: { sym: "△", label: "미확인 항목", tone: "warn", verb: "살펴보기" },
  blocked: { sym: "◇", label: "막힘", tone: "bad", verb: "풀러 가기" },
  alert: { sym: "■", label: "알림", tone: "bad", verb: "열어 보기" },
};

/** 색 조합(배경·글자·테두리). 늘 기호·글자와 같이 쓴다. */
export const TONE_CLASS: Record<ToneName, string> = {
  ok: "bg-ok-soft text-ok",
  bad: "bg-bad-soft text-bad",
  warn: "bg-warn-soft text-warn",
  info: "bg-info-soft text-info",
  muted: "bg-muted text-muted-foreground",
  brand: "bg-secondary text-secondary-foreground",
};
export const TONE_DOT: Record<ToneName, string> = {
  ok: "bg-ok",
  bad: "bg-bad",
  warn: "bg-warn",
  info: "bg-info",
  muted: "bg-muted-foreground/50",
  brand: "bg-primary",
};

/** 에이전트의 '일을 시작하는 방식' 두 스위치의 이름 - 만들기 창과 에이전트 상세, 이 스위치를 가리키는 안내가 모두 이 이름을 쓴다. */
export const WORK_START_LABELS = { group: "일을 시작하는 방식", pickup: "새 이슈 스스로 가져오기", start: "가져온 이슈 바로 시작" } as const;
