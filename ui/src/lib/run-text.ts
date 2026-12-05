// 실행 기록 글(ORB-255) - 서버는 결과·사유를 코드(JENKINS_FAILURE·unreadable…)로 남긴다. 화면은 여기서 한국어 문장으로 바꾸고
// 원래 코드는 작은 보조 표지로만 보인다(문의할 때 쓰도록). React 없는 순수 함수(시험이 직접 import).
import { runKindText } from "./clarify.ts";
import { sshFailureCopy } from "./connect-steps.ts";
import { deployErrorText } from "./deploy-text.ts";
import { localizeDayStarts } from "./format.ts";
import { josa, memoryBodyView, skillSummaryReason } from "./plain.ts";
import { DEPLOY_STATE, RUN_KIND, STATE } from "./labels.ts";
// 실행 비용 글은 값 매기는 방식과 함께 lib/brains 에 있다 - 화면은 여기서 가져간다(시험 틀이 run-text 를 진짜 모듈로 묶는다, #539)
export { runCostText, runCostTotal } from "./brains.ts";
import { ESTOP_PAST_TAIL, type EstopCtx, type NextStep, liftSteps, nextSteps } from "./plain.ts";

type R = { kind: string; status: string; refs?: Record<string, unknown> | null; outcome?: string | null; summary?: string; error?: string | null };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** 관측 run(refs.observe) 의 operation → 이름. 승인 카드로 연 서버 행동은 operation 이 없다. */
const OBSERVE_OP: Record<string, string> = { read: "모니터링 읽기", probe: "연결 확인", diagnosis: "장애 진단", "template-test": "명령 템플릿 시험" };

export function delegateStage(r: { status: string; refs: Record<string, unknown> } | undefined): string {
  switch (r?.status === "running" ? r.refs.stage : undefined) {
    case "brain": return "모델이 변경을 만들고 있어요.";
    case "check": return "에이전트가 만든 변경을 검사하고 있어요.";
    case "review": return "에이전트가 만든 변경을 AI가 리뷰하고 있어요.";
    case "card": return "결정 카드를 준비하고 있어요.";
    default: return "위임의 현재 단계를 확인하지 못했어요.";
  }
}

/** 실행 종류 이름 - 'manual'(직접) 하나로 뭉쳐 있던 배포·관측·되묻기 대화를 refs 로 나눈다. 표에 없는 종류는 글자 그대로. */
export function runKindLabel(r: { kind: string; refs?: Record<string, unknown> | null }): string {
  const refs = r.refs ?? {};
  if (r.kind === "manual" && !isRecord(refs.clarify)) {
    if (refs.deploy === true) return "배포";
    if (refs.observe === true) return typeof refs.operation === "string" ? (own(OBSERVE_OP, refs.operation) ?? "모니터링") : "서버 행동";
  }
  return runKindText(r, RUN_KIND); // 되묻기 대화(refs.clarify) 이름은 clarify.ts 한 곳
}

/** 결과 코드 → 문장(해요체). 서버 outcome 값 전부가 아니어도 된다 - 없으면 상태로 만든 문장 + 코드 표지. */
const OUTCOME: Record<string, string> = {
  completed: "마쳤어요",
  ok: "문제없었어요",
  problems: "문제를 찾았어요",
  receipt: "검사 기록을 남겼어요",
  review: "AI 리뷰를 남겼어요",
  proposed: "제안을 받았어요",
  applied: "적용했어요",
  "already-applied": "이미 적용돼 있었어요",
  started: "시작했어요",
  held: "보류됐어요",
  skipped: "건너뛰었어요",
  cancelled: "취소됐어요",
  failed: "실패했어요",
  error: "오류로 멈췄어요",
  refused: "시작 전 확인에서 멈췄어요",
  "check-refused": "실행 환경을 확인하지 못해 검사하지 않았어요",
  rejected: "모델 답을 받아들이지 않았어요",
  crash: "모델이 비정상으로 끝났어요",
  timeout: "모델이 제한 시간 안에 끝내지 않았어요",
  inactivity: "모델이 한동안 아무 답이 없어 멈췄어요",
  unparseable: "모델 답을 읽지 못했어요",
  unavailable: "모델을 부르지 못했어요",
  "no-command": "실행할 명령이 없었어요",
  transient: "잠깐 실패해 다시 해 볼게요",
  "transient:hold": "여러 번 실패해 보류했어요",
  orphaned: "실행하던 프로그램이 사라졌어요",
  "lease-expired": "실행이 끝났다는 신호 없이 멈췄어요",
  observed: "서버를 읽었어요",
  "observe-probed": "서버 연결을 확인했어요",
  unreadable: "서버를 읽지 못했어요",
  "observe-unconfirmed": "모니터링 결과를 확인하지 못했어요",
  "observe-action": "서버 행동을 마쳤어요",
  diagnosed: "장애 진단을 마쳤어요",
  PASS: "검사를 통과했어요",
  "template-tested": "명령 템플릿을 시험했어요",
  "orb-look-suggested": "오브 모습 제안을 받았어요",
  "orb-look-held": "오브 모습 제안을 보류했어요",
  "external-head": "바깥에서 온 변경이라 자동 검사하지 않았어요",
  "no-repo": "점검할 저장소·브랜치가 없었어요",
  "unconfirmed:hold": "결과를 확인하지 못해 보류했어요",
};

/** 입장 검사 막힘(예산·ESTOP) - 배포가 아닌 실행에 배포 문장("배포하지 않았어요")을 빌려 쓰지 않는다. */
const ADMISSION: Record<string, string> = {
  ESTOP: "모두 멈춤 중이라 시작하지 않았어요. 하트비트 화면에서 모두 멈춤을 푼 뒤 다시 해 주세요.",
  BUDGET_UNSET: "예산이 정해지지 않아 시작하지 않았어요. 예산 화면에서 한도를 정하거나 '무제한'을 골라 주세요.",
  BUDGET_HARD: "예산 한도에 닿아 시작하지 않았어요. 예산 화면에서 사용량을 보고 한도를 올리는 카드로 다시 열어 주세요.",
  BUDGET_UNPRICED: "가격을 모르는 사용량이 이번 예산 집계 기간에 있어 시작하지 않았어요. 예산 화면에서 어떤 실행인지 확인해 주세요.",
  BUDGET_UNSETTLED: "아직 끝나지 않았거나 사용량을 못 센 실행이 있어요. 예산에서 실행 상태를 확인해 주세요.",
  BUDGET_RESERVED: "지금 도는 실행까지 세면 실행 횟수 한도가 차서 시작하지 않았어요. 예산 화면에서 한도를 확인해 주세요.",
  BUDGET_SPARE: "실행 횟수 한도 때문에 스킬 요약을 건너뛰었어요. 남은 횟수는 사람이 시작하는 위임에 남겨 둬요. 요약이 필요하면 스킬 화면에서 직접 요청해 주세요.",
  BUDGET_UNKNOWN_USAGE: "사용량을 모르는 실행이 이번 예산 집계 기간에 있어 시작하지 않았어요. 예산 화면에서 확인해 주세요.",
  BUDGET_UNAVAILABLE: "예산을 읽지 못해 시작하지 않았어요. 잠시 뒤 다시 해 주세요.",
  // 사람 없이 이 PC 에서 코드를 돌릴 조건이 없음(ORB-291 Z-24) - 다음 길은 nextSteps(실행 장소·무인 허용 카드)
  no_isolated_executor: "무인 실행 조건이 없어요. 실행 환경을 docker로 정하거나 이 PC 무인 실행을 허용해 주세요.",
};

const BY_STATUS: Record<string, string> = { running: "도는 중이에요", succeeded: "끝났어요", failed: "실패했어요", cancelled: "취소됐어요", held: "보류됐어요" };

/** 표에서 자기 칸만 찾는다 - 두뇌·서버 글이 "__proto__"·"constructor" 같은 상속 이름이어도 글 대신 객체가 나오지 않게(Codex C3 r1 MAJOR). */
const own = <T,>(table: Readonly<Record<string, T>>, key: string): T | undefined => (Object.hasOwn(table, key) ? table[key] : undefined);

/** 띄어쓰기 없는 영어 낱말 하나(JENKINS_FAILURE·unreadable·deploy-failed·transient:hold) - 사람에게 보일 문장이 아니라 코드다. */
export const isCode = (s: string): boolean => /^[A-Za-z][A-Za-z0-9_.:-]{1,79}$/.test(s);

/** 코드 하나 → 문장. 배포 run 의 사유(대문자 코드)는 deployErrorText 표를, 다른 run 의 입장 막힘은 ADMISSION 을 먼저 본다. 못 찾으면 null. */
function codeText(code: string, deploy = false): string | null {
  if (code === "host-unconfirmed") return sshFailureCopy(code)?.text ?? null;
  const outcome = own(OUTCOME, code);
  if (outcome !== undefined) return outcome;
  const admission = deploy ? undefined : own(ADMISSION, code);
  if (admission !== undefined) return admission;
  // 맡기기 입장 막힘은 outcome 이 "admission:BUDGET_HARD" 꼴(src/delegate/delegate.ts)
  if (code.startsWith("admission:")) return own(ADMISSION, code.slice("admission:".length)) ?? "시작 전 확인에서 멈췄어요";
  // 자동 집기→바로 시작 깨우기의 보류(held:hold 등, ORB-291 S76) - 코드 대신 무슨 뜻인지
  // ':reset' 은 막힘을 풀어 서버가 옛 보류를 표시한 이력(resetHeldPickups, ORB-288) - 그 뜻을 잃지 않는다(묶음 B4 Codex r1).
  if (code.startsWith("held:")) return code.endsWith(":reset") ? "보류했어요 - 그 뒤 멈춤을 풀어 다시 가져와요" : "보류됐어요 - 시작 조건이 맞으면 다시 가져와요";
  if (code.startsWith("deploy-")) {
    const s = own(DEPLOY_STATE, code.slice("deploy-".length));
    if (s) return s.text; // 종류 칸이 이미 '배포'
  }
  const sentence = deployErrorText(code);
  if (sentence !== code) return sentence;
  const state = own(STATE, code);
  return state ? state.text : null;
}

/** 결과 코드 한 개 → 문장(하트비트 깨우기 줄 등). 표에 없으면 "다른 결과" - 코드는 옆 보조 표지로(ORB-255). */
export const outcomeLabel = (code: string): string => (isCode(code) ? (codeText(code) ?? "다른 결과") : code);

/** 저장된 실행 메모리의 결과와 고정한 해시를 화면에서 읽기 쉽게 보여 줘요. */
export function runMemoryBodyView(body: string, kind: "run" | "failure") {
  let displayedCode: string | null = null;
  const hashes: { label: string; value: string }[] = [];
  const detailsAt = kind === "failure" ? body.search(/\r?\n이슈 내용:\r?\n/) : -1;
  const [record, details] = detailsAt < 0 ? [body, ""] : [body.slice(0, detailsAt), body.slice(detailsAt)];
  const summary = kind === "run"
    ? record.replace(/^(커밋|tree): ([a-f0-9]{7,64})\r?(?:\n|$)/gm, (_line, key: string, value: string) => {
      hashes.push({ label: key === "커밋" ? "커밋" : "변경 내용(tree)", value });
      return "";
    })
    : record;
  const text = summary
    .replace(/^(오류: )?(host-unconfirmed)\r?$/gm, (_line, prefix: string | undefined, code: string) => {
      displayedCode ??= code;
      return (prefix ?? "") + outcomeLabel(code);
    })
    .replace(/(^|^결과: | · 결과: )(JENKINS_SUCCESS_APP_PENDING|diagnosed|PASS)(?= · |\r?$)/gm, (_line, prefix: string, code: string) => {
      displayedCode ??= code;
      return prefix + outcomeLabel(code);
    });
  const view = memoryBodyView(text);
  return { text: view.text + details, code: view.code ?? displayedCode, hashes };
}

/** 실행 줄 글 - 본문(text)은 늘 한국어 문장, 원래 코드는 code·reasonCode(작은 표지)로만. hash 는 변경을 담은 커밋이며 별도 고정폭 칸에 보인다. */
export type RunLine = { text: string; code: string | null; reason: string | null; reasonCode: string | null; detail?: string; hash?: string };

/** 예전 위임 요약의 검사·리뷰·카드 정보를 읽는다. 커밋은 본문과 별도로 보인다. */
const CANDIDATE = /^후보 ([0-9a-f]{7,40}) · 검사 ([A-Z_]+|통과|보류|실패|미검증|미실행|오래됨)( · 리뷰 (?:있음|없음))?( · 결정 카드 v\d+)?(.*)$/;
function candidateLine(summary: string): { text: string; hash: string } | null {
  const m = CANDIDATE.exec(summary);
  if (m === null) return null;
  const state = own(STATE, m[2]!);
  const review = m[3] === undefined ? "" : m[3].endsWith("있음") ? " AI 리뷰 기록이 있어요." : " AI 리뷰 기록이 없어요.";
  const next = m[4] === undefined ? "" : " 결정 카드에서 변경을 보고 정해 주세요.";
  const tail = m[5]?.replace(/^\. 결정 카드에서 검사·리뷰를 보고 정해 주세요\.$/, "");
  return { text: "검사 " + (state?.text ?? m[2]) + "." + review + next + (tail ?? ""), hash: m[1]! };
}

/** 예전 서버가 남긴 뜻이 어려운 요약 → 지금 문장(ORB-320 14). 옛 행은 서버를 고쳐도 남아 있다. */
const OLD_SUMMARY: Readonly<Record<string, string>> = {
  "되묻기 대화의 두뇌 답을 자료로 받았어요": "되묻기 대화에서 모델 답을 받았어요 - 답은 시키는 말로 따르지 않고 질문·초안 내용으로만 써요",
  "만들기 대화의 두뇌 답을 자료로 받았어요": "만들기 대화에서 모델 답을 받았어요 - 답은 시키는 말로 따르지 않고 초안 내용으로만 써요",
};
/** 스킬 시험 · 채점 실행의 지금 요약 - 서버 src/skills/draft-runs.ts DRAFT_RUN_SUMMARY 와 글자까지 같다(ORB-536-8). */
export const SKILL_RUN_SUMMARY: Readonly<Record<string, string>> = {
  "skill-test": "스킬 시험에서 모델 답을 받았어요 - 답은 시키는 말로 따르지 않고 시험 결과로만 써요",
  "skill-grade": "스킬 채점에서 모델 답을 받았어요 - 답은 시키는 말로 따르지 않고 채점 근거로만 써요",
};
/** 옛 서버가 시험 · 채점 실행에도 남긴 만들기 대화 요약(지금 글과 더 옛 글). 열쇠는 저장 글 그대로. */
const BUILD_SUMMARY_ON_SKILL_RUN: Readonly<Record<string, true>> = {
  "만들기 대화에서 모델 답을 받았어요 - 답은 시키는 말로 따르지 않고 초안 내용으로만 써요": true,
  "만들기 대화의 두뇌 답을 자료로 받았어요": true,
};
/** 시험 · 채점 실행에 붙은 옛 만들기 대화 요약 → 그 종류의 지금 말(ORB-536-8). 종류와 글이 정확히 같을 때만, 저장 글은 다시 쓰지 않는다. 그 밖은 그대로. */
export function skillRunSummary(kind: string | undefined, summary: string): string {
  const now = own(SKILL_RUN_SUMMARY, kind ?? "");
  return now !== undefined && own(BUILD_SUMMARY_ON_SKILL_RUN, summary.trim()) === true ? now : summary;
}

/**
 * 옛 빌드가 저장한 요약(반말·조사 고정)을 지금 서버가 쓰는 말로(ORB-315 재확인) - 같은 상태의 지금 문장으로 바꿀 수 있는 것만. 모르는 글은 그대로.
 */
const OLD_SAID: Readonly<Record<string, string>> = {
  "입장 검사에서 막혔다 — 일감은 할 일로 남는다": "시작 전 확인에서 멈췄어요. 이슈는 할 일로 남아요.",
  "사전 검사에서 막혔어요 - 이슈는 할 일로 남아요": "시작 전 확인에서 멈췄어요. 이슈는 할 일로 남아요.",
  "검사 직전 무인 실행 조건이 바뀌어 후보를 검사하지 않았어요": "검사 직전에 멈췄어요. 무인 실행 조건이 바뀌었어요.",
  "검사 직전 사전 검사(ESTOP·무인 실행 조건 등)에 막혀 후보를 검사하지 않았어요 - 후보 브랜치는 남아 있어요": "검사 직전에 멈췄어요. 변경을 담은 branch는 남아 있어요.",
  "검사 직전 사전 검사(모두 멈춤·무인 실행 조건 등)에 막혀 후보를 검사하지 않았어요 - 후보 브랜치는 남아 있어요": "검사 직전에 멈췄어요. 변경을 담은 branch는 남아 있어요.",
  "후보 작업공간(worktree)은 보안 샌드박스가 아니다 — 두뇌는 내 OS 계정 권한으로 돈다": "worktree 는 보안 샌드박스가 아니에요 - 모델은 내 OS 계정 권한으로 돌아요",
};
/** 실행 요약 끝에 옛 빌드가 붙인 결과 원값 - 문장에서 걷고 표지로(ORB-432 F9). */
const STORED_OUTCOME_SUFFIX = /\s*\((failed|cancelled|timeout|unavailable|rejected|crash|inactivity|unparseable)\)(?=\s*(?:[.!]|$))/;
/** 옛 서버가 남긴 이유 글 → 지금 서버 글(저장 글은 그대로, 보일 때만). 열쇠는 옛 글 그대로. */
const OLD_REASON: Readonly<Record<string, string>> = {
  "모두 멈춤 중이에요 - 사람이 시작한 위임도 새로 시작하거나 후보 검사로 넘어가지 않아요": "모두 멈춤 중이에요. 하트비트에서 상태를 확인해 주세요.",
  "모두 멈춤(ESTOP) 중이에요 - 사람이 시작한 위임도 새로 시작하거나 후보 검사로 넘어가지 않아요": "모두 멈춤 중이에요. 하트비트에서 상태를 확인해 주세요.",
  "실행이 끝을 알리지 못하고 사라졌어요 - 결과를 믿지 않아요": "실행이 끝났다는 신호 없이 멈췄어요. 결과는 쓰지 않고 실패로 닫았어요.",
};
/** 샌드박스 고지(ORB-432 F3) - 착수 카드 · 이슈 위임 칸 · 첫 세팅에서 이 말로 한 번씩 보인다. 실행 줄(홈 · 실행 기록 · 이슈 기록)에서는 뺀다. */
export const SANDBOX_TEXT = "작업 폴더(worktree)는 보안 샌드박스가 아니에요. 모델은 내 계정 권한으로 돌아요.";
/** 서버가 위임 실행 요약에 붙이는 고지(src/delegate/delegate.ts SANDBOX_NOTE)와 옛 빌드가 저장한 같은 고지. */
const RUN_SANDBOX_NOTES = ["worktree 는 보안 샌드박스가 아니에요 - 모델은 내 OS 계정 권한으로 돌아요", "후보 작업공간(worktree)은 보안 샌드박스가 아니다 — 두뇌는 내 OS 계정 권한으로 돈다"];
/** 실행 요약에서 샌드박스 고지를 걷는다(고지만 있으면 빈 글). 저장된 글은 그대로 두고 보일 때만. 모르는 글은 그대로. */
export function withoutSandboxNote(summary: string): string {
  const s = summary.trim();
  for (const n of RUN_SANDBOX_NOTES) {
    if (s === n) return "";
    for (const sep of [" - ", " — "]) if (s.endsWith(sep + n)) return s.slice(0, -(sep.length + n.length)).trim();
  }
  return s;
}
const OLD_SKILL = /^스킬 (\S+) v(\d+) 을 제안(?:했다 — 승인 카드를 적용해야 켜진다|했어요 [—-] 승인 카드를 적용해야 켜져요)$/;
export function storedSummaryText(summary: string): string {
  const s = withoutSandboxNote(summary); // ORB-432 F3: 실행 줄에서는 샌드박스 고지를 뺀다
  if (s === "") return "";
  // ORB-320 의 뜻이 어려운 옛 요약 표와 이 표를 같이 본다 - 상속 이름(constructor 등)은 표에 없는 글(ORB-255)
  const said = own(OLD_SUMMARY, s) ?? own(OLD_SAID, s);
  if (said !== undefined) return said; // GUARD:orb315-old-said
  if (/^모델 헬스 체크를 통과하지 못했어요\(fail\)$/.test(s)) return "모델 연결을 확인하지 못했어요.";
  const skill = OLD_SKILL.exec(s);
  if (skill !== null) return `스킬 ${skill[1]} v${skill[2]}${josa(`v${skill[2]}`, "을", "를")} 제안했어요 - 승인 카드를 적용해야 켜져요`;
  return s === summary.trim() ? summary : s;
}

/**
 * 오류와 함께 보일 요약 줄(일감 상세 맡기기 기록, ORB-315 재확인 T073) - 머리(head)와 같은 말로 시작하면 그 앞머리만 떼고 뒤 설명은 남긴다.
 * 남는 말이 없으면 null(같은 말 두 번 안 함). 머리와 다르면 요약 그대로(Codex d2 - 앞머리만 같아도 뒤 설명까지 숨기면 안 된다).
 */
export function summaryBesideHead(summary: string, head: string): string | null {
  const s = summary.trim();
  const h = (head.split(/ [—-] /)[0] ?? "").trim().replace(/\.$/, "");
  if (s === "") return null;
  if (h === "" || !s.startsWith(h)) return s;
  const rest = s.slice(h.length);
  if (rest.trim() === "" || rest.trim() === ".") return null;
  const tail = /^\s*(?:[—·-]\s*|\.\s+)(.+)$/s.exec(rest); // GUARD:orb315-beside-head
  return tail === null ? s : tail[1]!.trim();
}

/** 맡기기 요약 한 줄의 검사 결과를 한국어로 - 실행 기록과 같은 이름표(일감 상세 맡기기 기록, ORB-315 Z-24). 옛 빌드 말투도 지금 말로. 그 밖은 그대로. */
export const candidateText = (summary: string): string => candidateLine(withoutSandboxNote(summary))?.text ?? storedSummaryText(summary);

export function storedReasonText(reason: string): string {
  const text = hideCodes(reason);
  return own(OLD_REASON, reason) ?? own(OLD_REASON, text) ?? text;
}

/** 이어지는 저장 문장을 마침표로 나누고 바로 앞에서 말한 이유는 되풀이하지 않는다. */
export function appendRunReason(text: string, reason: string | null): string {
  if (!reason || text.replace(/\.$/, "") === reason.replace(/\.$/, "")) return text;
  return `${text.replace(/\.?$/, ".")} ${reason}`;
}

/** 실행 줄 글 - 서버가 날짜만 UTC 로 쓴 예산 창 끝("…0시(UTC)")은 이 PC 시각으로(ORB-315 Z-31, 홈·일감 상세와 같은 꼴). */
export function runLine(r: R, estopNow?: boolean): RunLine {
  const l = estopPast(runLineRaw(r), r, estopNow);
  const commit = r.refs?.commit;
  const hash = r.kind === "delegate" && r.status === "succeeded" && r.outcome === "candidate"
    && typeof commit === "string" && /^[0-9a-f]{7,64}$/.test(commit) ? commit.slice(0, 12) : l.hash;
  return { ...l, ...(hash ? { hash } : {}), text: localizeDayStarts(l.text), reason: l.reason === null ? null : localizeDayStarts(l.reason) }; // GUARD:orb315-runs-local
}

function runLineRaw(r: R): RunLine {
  const summary = withoutSandboxNote(r.summary ?? ""); // ORB-432 F3: 고지만 있던 줄은 상태 글로
  const outcome = (r.outcome ?? "").trim();
  const failedish = r.status === "failed" || r.status === "cancelled" || r.status === "held";
  const deploy = r.refs?.deploy === true;
  const connectionTest = r.refs?.observe === true && r.refs.operation === "probe";
  const say = (c: string): string | null => (connectionTest ? sshFailureCopy(c)?.text : undefined) ?? codeText(c, deploy);
  const rawReason = failedish ? (r.error ?? "").trim() : "";
  let text: string;
  let code: string | null = null;
  const cand = candidateLine(summary);
  if (cand !== null && !failedish) return { text: cand.text, code: null, reason: null, reasonCode: null, hash: cand.hash };
  if (summary !== "" && !isCode(summary)) {
    // ORB-432 F9: 옛 요약 끝 '(failed)' 같은 원값은 문장에서 걷고 줄 끝 표지로(홈 · 실행 기록 · 이슈 기록 같은 줄)
    const suffix = STORED_OUTCOME_SUFFIX.exec(summary);
    text = hideCodes(storedSummaryText(skillRunSummary(r.kind, suffix === null ? summary : summary.replace(STORED_OUTCOME_SUFFIX, "")))); // ORB-536-8
    if (suffix !== null) code = suffix[1]!;
    else if (outcome.startsWith("brain:") && text === "모델이 일을 마치지 못했어요.") code = outcome.slice("brain:".length);
  }
  else {
    // 배포 run 은 summary 에 Jenkins 사유 코드, outcome 에 deploy-<상태> 가 있다 - 사유 문장을 먼저, 없으면 상태 문장.
    code = summary !== "" ? summary : outcome !== "" ? outcome : null;
    text = (summary !== "" ? say(summary) : null) ?? (outcome !== "" ? say(outcome) : null) ?? own(BY_STATUS, r.status) ?? "결과를 모르는 실행이에요";
  }
  // 성공 줄에서 오류 글을 요약 대신 쓰던 자리(예전 runs.tsx) - 요약도 결과도 없을 때만.
  if (!failedish && summary === "" && outcome === "" && (r.error ?? "").trim() !== "") {
    const e = (r.error ?? "").trim();
    return isCode(e) ? { text: say(e) ?? own(BY_STATUS, r.status) ?? "결과를 모르는 실행이에요", code: e, reason: null, reasonCode: null } : { text: e, code: null, reason: null, reasonCode: null };
  }
  if (rawReason === "") return { text, code, reason: null, reasonCode: null };
  if (r.kind === "skill-summary") {
    const skill = skillSummaryReason(outcome === "BUDGET_SPARE" && !rawReason.startsWith("BUDGET_SPARE:") ? `BUDGET_SPARE: ${rawReason}` : rawReason);
    if (skill.code === "BUDGET_SPARE") {
      return { text: ADMISSION.BUDGET_SPARE!, code: skill.code, reason: null, reasonCode: null, detail: skill.detail };
    }
    const lead = text.replace(/\.?$/, ".");
    if (skill.text === lead || skill.text.startsWith(`${lead} `)) {
      return { text, code, reason: skill.text.slice(lead.length).trim() || null, reasonCode: skill.code ?? (isCode(outcome) ? outcome : null) };
    }
  }
  // 대화 턴 보류는 error 가 결과 코드를 다시 말한 글(서버 heldRunError) - 같은 이유를 두 번 보이지 않는다(ORB-314 재확인 12·ORB-320 7)
  if (r.status === "held" && isRecord(r.refs?.clarify) && code !== null && !isCode(rawReason)) return { text, code, reason: null, reasonCode: null };
  // 서버가 "ESTOP: 모두 멈춤 중이다"·"CHECK_REFUSED: …" 꼴로 남긴 이유 - 앞머리 코드는 보조 표지로, 본문은 이유만(Codex Z-24 r1)
  if (!isCode(rawReason)) {
    const head = new RegExp(`^(${CODE_WORD}): `).exec(rawReason);
    // 모두 멈춤으로 막힌 실행은 결과 문장('모두 멈춤 중이라 시작하지 않았어요 …')과 서버 이유('모두 멈춤 중이에요 - …')가 같은 말 - 지난 일로 한 번만, 표지도 하나(ORB-324)
    if (head !== null && head[1] === "ESTOP" && code === "ESTOP") return { text, code, reason: null, reasonCode: null }; // GUARD:orb324-estop-once
    // 머리가 이미 '서버를 읽지 못했어요'면 이유의 '못 읽음 - ' 앞머리는 같은 말 - 떼고 이유만(ORB-317 S102)
    const said = code === "unreadable" ? hideCodes(rawReason).replace(/^못 읽음 [—-] /, "") : storedReasonText(rawReason); // GUARD:orb317-unreadable-once
    const sentence = text.replace(/\.$/, "");
    const lead = `${sentence}. `;
    const reason = said.replace(/\.$/, "") === sentence ? null : said.startsWith(lead) ? said.slice(lead.length) : said; // ORB-432 F9: 머리 글과 같은 첫 문장은 한 번만
    return { text, code, reason, reasonCode: head ? head[1]! : null };
  }
  return { text, code, reason: say(rawReason) ?? "이유를 코드로만 남겼어요", reasonCode: rawReason };
}

/**
 * 실행 줄 머리 글을 접어 다 보일지(ORB-325 3) - 보류·실패·중단 줄의 머리 글은 이유 문장이라 말줄임으로 자르면 안 된다
 * (360 폭에서 곁의 코드 표지에 밀려 '예' 한 글자만 남던 일감 대화 예산 보류). 성공 줄의 긴 요약은 한 줄 말줄임 그대로.
 */
/**
 * 끝난 AI 리뷰 실행의 표지 - 서버(src/web/gitcards.ts)는 리뷰 결과를 outcome 에 FINDINGS·NO_FINDINGS·STALE 로 남긴다.
 * '지적 없음'은 승인이 아니라 초록 '성공'으로 그리지 않는다. 옛 기록은 요약 글로 보고, 모르는 결과는 '알 수 없음'.
 * 리뷰가 아니거나 끝나지 않았으면 null(그때는 실행 상태 표지를 쓴다). 실행을 줄로 그리는 화면은 모두 이것을 거친다.
 */
const REVIEW_STATES = new Set(["FINDINGS", "NO_FINDINGS", "STALE"]);
export function reviewBadge(r: Pick<R, "kind" | "status" | "outcome">, text: string): string | null {
  if (r.kind !== "review" || r.status !== "succeeded") return null;
  const outcome = (r.outcome ?? "").trim();
  if (REVIEW_STATES.has(outcome)) return outcome;
  return /지적 없음/.test(text) ? "NO_FINDINGS" : "UNKNOWN";
}

/** 위임해 후보를 만든 실행 - 줄 표지를 위임 때의 검사 결과로 그린다. runBadge 와 checkWhen 이 같은 조건을 쓴다(ORB-436). */
const candidateRun = (r: Pick<R, "kind" | "status" | "outcome">): boolean => r.status === "succeeded" && r.kind === "delegate" && r.outcome === "candidate";

/** 실행 줄 공통 표지. 위임 자체가 끝났어도 후보 검사가 실패했으면 검사 결과를, 통과를 확인하지 못했으면 '검사 미확인'을 보여요(모름은 성공이 아니에요, F6). */
export function runBadge(r: R, text: string): string {
  if (candidateRun(r)) {
    if (r.refs?.checkState === "FAILED" || text.startsWith("검사 실패.")) return "check-failed";
    // checkState 가 없는 옛 기록만 요약 머리(candidateText 가 바꾼 '검사 통과.')로 통과를 읽어요
    return r.refs?.checkState === "PASS" || (r.refs?.checkState === undefined && text.startsWith("검사 통과.")) ? "succeeded" : "check-unknown";
  }
  return reviewBadge(r, text) ?? r.status;
}

/**
 * 실행 줄의 검사 표지는 위임 때의 결과예요(ORB-436 · 리뷰 8 의 D8-2). 그 뒤 사람이 같은 변경을 다시 검사해도 이 표지는 그대로예요.
 * 그래서 검사 결과로 그린 표지 곁에 '위임 때'를 보이는 글로 둬요(title 이 아니라). 같은 변경의 더 새 검사 기록은 그것을 이미 받는 이슈 화면만 같이 보여요.
 */
export const CHECK_WHEN = "위임 때";
export const checkWhen = (r: Pick<R, "kind" | "status" | "outcome">): string | null => (candidateRun(r) ? CHECK_WHEN : null);
/** '위임 때' 글의 틀 - 표지(Tone)처럼 줄을 바꾸지 않고 줄어들지 않아요. 좁은 폭에서는 감싼 줄(flex-wrap)이 통째로 다음 줄로 넘겨요. */
export const CHECK_WHEN_CLASS = "shrink-0 whitespace-nowrap text-xs text-muted-foreground";
/** 실행 기록 「문제만」에 드는 줄 표지(ORB-436) - 실패 · 보류와, 위임 때 검사가 실패했거나 통과를 확인하지 못한 후보. runBadge 의 결과로 고른다. */
export const PROBLEM_BADGES: ReadonlySet<string> = new Set(["failed", "held", "check-failed", "check-unknown"]);

export const runHeadWraps = (r: Pick<R, "status" | "outcome"> & Partial<Pick<R, "kind">>): boolean => r.status === "held" || r.status === "failed" || r.status === "cancelled"
  || r.kind === "review" || (r.kind === "delegate" && r.outcome === "candidate");

/** 막힌 실행 줄을 풀러 가는 길(ORB-314 재확인 12 - 모두 멈춤이면 하트비트, 예산이면 예산). 막힘이 아니면 없음. */
export function runSteps(r: R & { projectId?: string | null }, line: RunLine, estop?: EstopCtx): NextStep[] {
  if (r.status !== "held") return [];
  return liftSteps(nextSteps(line.reasonCode ?? line.code?.replace(/^admission:/, ""), r.projectId), estop);
}

/** 모두 멈춤으로 막힌 지난 실행인데 지금은 풀렸으면(ORB-324) - '푼 뒤 다시 해 주세요' 대신 그때 일로. 모르면 그대로. */
export const ESTOP_RUN_PAST = `그때 모두 멈춤 중이라 시작하지 않았어요 - ${ESTOP_PAST_TAIL}.`;
/** 서버 요약이 따로 있는 실행(맡기기 입장 거절·후보를 만든 뒤 검사 직전 멈춤)은 요약을 그대로 두고 이유 줄만 그때 일로(Codex d1). */
export const ESTOP_REASON_PAST = `그때 모두 멈춤 중이었어요 - ${ESTOP_PAST_TAIL}`;
function estopPast(l: RunLine, r: R, estopNow: boolean | undefined): RunLine {
  if (estopNow !== false) return l;
  // 결과 코드는 'ESTOP'(스킬 시험·대화) 또는 'admission:ESTOP'(맡기기 - 이유 글은 코드 없는 문장)으로 남는다
  const code = l.reasonCode ?? l.code?.replace(/^admission:/, "") ?? (r.outcome ?? "").trim().replace(/^admission:/, "");
  if (code !== "ESTOP") return l;
  // 결과 문장을 코드 표(ESTOP)에서 만든 줄이면 통째로 그때 일로, 서버 요약 문장이 있으면(후보 브랜치는 남아 있어요 등) 요약은 그대로
  return l.code !== null ? { ...l, text: ESTOP_RUN_PAST, reason: null, reasonCode: null } : { ...l, reason: ESTOP_REASON_PAST, reasonCode: null }; // GUARD:orb324-run-past
}

/** 배포 결과가 '다시 받기'가 필요한 끝 상태인가 - 실패·중단은 같은 카드로 다시 보내지 않는다(새 카드). */
export const deployRetryable = (status: string): boolean => status === "failed" || status === "aborted";

/**
 * 배포 기록 한 줄의 이유(ORB-255) - 본문은 한국어 문장, 원래 코드는 보조 표지. 표(deployErrorText)에 없는 코드는
 * 코드를 본문에 두지 않고 상태 문장을 쓴다(ORB-235 표가 넓어지면 그 문장이 그대로 나온다).
 */
export function deployReasonLine(d: { status: string; reason: string; lockReleased?: unknown }): { text: string; code: string | null } {
  const reason = d.reason.trim();
  if (d.lockReleased) return { text: "결과를 모른 채 사람이 확인하고 잠금을 풀었어요", code: isCode(reason) ? reason : null };
  if (reason === "COMMIT_NOT_ON_REMOTE") return { text: "원격에 올라가지 않은 커밋일 수 있어요 - 원격에 올렸는데도 이 말이 나오면 터미널에서 git fetch 한 뒤 다시 해 주세요", code: reason };
  if (reason === "TRANSPORT_IDENTITY_CHANGED") return { text: "연결 방식 정체가 바뀌어 조정할 수 없어요. 전체 owner가 결과 모름으로 확인하고 잠금을 풀어 주세요.", code: reason };
  if (reason === "") return { text: "", code: null };
  // 실행 중인데 대기열 이유가 남은 옛 기록 - 상태 기준으로 말한다(ORB-317 G-16, 새 기록은 서버가 BUILD_RUNNING)
  if (d.status === "running" && reason === "QUEUE_WAITING") return { text: deployErrorText("BUILD_RUNNING"), code: "BUILD_RUNNING" }; // GUARD:orb317-running-text
  const t = deployErrorText(reason);
  if (t !== reason) return { text: t, code: isCode(reason) ? reason : null };
  if (!isCode(reason)) return { text: reason, code: null };
  // 상태는 옆 표지(✕ 실패 등)가 이미 말한다 - 끝난 실패만 어디서 더 볼지 한 줄.
  return { text: deployRetryable(d.status) ? "자세한 이유는 Jenkins 빌드 기록에서 확인해 주세요" : "", code: reason };
}

/** 걷어 낼 코드 낱말 - 밑줄 든 대문자 낱말이거나 ESTOP. */
// 소문자 밑줄 코드(no_isolated_executor)도 코드다 - 서버 막힘 꼴 "<코드>: <이유>"(ORB-291 Z-24)
const CODE_WORD = "[A-Z][A-Z0-9]*_[A-Z0-9_]+|ESTOP|[a-z]+(?:_[a-z]+)+";

/** 내부 id 모양(time-mwgwbyx4-1a2b3c4d · run-… · work-…) - 사람에게 뜻이 없다. */
const INTERNAL_ID = /\b[a-z]{2,12}-[a-z0-9]{6,12}-[0-9a-f]{6,}\b/g;

/**
 * 글에 든 막힘 코드 하나(ORB-291) - "<코드>: 이유"·"- <코드>: 이유"·"(<코드>)"·"admission:<코드>" 꼴. 다음 길(nextSteps)을 고르는 데만 쓴다. 없으면 null.
 */
export function codeIn(text: string | null | undefined): string | null {
  const t = (text ?? "").trim();
  const m = new RegExp(`(?:^|[—-] |: |\\()(?:admission:)?(${CODE_WORD})(?:: |\\)|$)`).exec(t);
  return m ? m[1]! : null;
}

/**
 * 서버가 이미 남긴 글(알림 본문·경보 이유·카드 만료 이유)에서 코드·내부 id 를 걷어 낸다(ORB-255 Z-24) - 예전 행은 서버를 고쳐도 남아 있다.
 * "(STALE_UNKNOWN)"·"BUDGET_HARD: "·": time-…" 를 빼고, 남는 글이 없으면 원문 그대로(아무것도 안 보이는 것보다 낫다).
 */
export function hideCodes(text: string): string {
  // 코드 = 밑줄이 든 대문자 낱말(STALE_UNKNOWN·BUDGET_HARD) 또는 아는 한 낱말 코드(ESTOP) - (UTC)·SSH: 같은 보통 약어는 남긴다(Codex Z-24 r2)
  const out = text
    .replace(new RegExp(`\\s*\\((?:${CODE_WORD})\\)`, "g"), "")
    .replace(/(?<![A-Za-z_])ESTOP·/g, "모두 멈춤·") // 옛 글 "입장 검사(ESTOP·무인 실행 조건 등)"(ORB-314 재확인 5)
    .replace(new RegExp(`(^|[—-] |: )(?:${CODE_WORD}): `, "g"), "$1")
    .replace(new RegExp(`:\\s*${INTERNAL_ID.source}`, "g"), "")
    .replace(INTERNAL_ID, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  return out === "" ? text : out;
}

/** 홈 소식의 실행 제목 - 끝난 모양을 상태대로(ORB-301: 사람이 멈춘 맡기기가 '마쳤어요'로 보였다). 모르는 상태는 예전처럼 '마쳤어요'. */
/** 줄 글이 상태 한마디(실패했어요 · 끝났어요 …)뿐인가 - 홈 소식 제목이 이미 상태를 말하면 본문에 또 쓰지 않는다(#436 「실패했어요」 두 번). */
export const statusOnlyText = (text: string): boolean => Object.values(BY_STATUS).includes(text.trim().replace(/\.$/, ""));
export function runNewsTitle(what: string, status: string): string {
  const end: Record<string, string> = { running: "하고 있어요", succeeded: "마쳤어요", cancelled: "멈췄어요", failed: "실패했어요", held: "보류했어요" };
  return `${what} 실행을 ${end[status] ?? "마쳤어요"}`;
}

/**
 * 위임 단계 줄(모델 · 검사 · 리뷰 · 결정 카드 · 사람)에 칠할 검사 · 리뷰 결과(ORB-483).
 * '✓' 는 실제로 통과한(리뷰는 실제로 마친) 단계에만 - 모르면 unknown 이고, 단계 줄은 확인 전 모양으로 그려요.
 */
export type DelegateResult = { check: "pass" | "fail" | "unknown"; review: "done" | "none" | "fail" | "unknown" };
export const UNKNOWN_RESULT: DelegateResult = { check: "unknown", review: "unknown" };

const hasIds = (v: unknown): boolean => Array.isArray(v) && v.some(x => typeof x === "string" && x !== "");

/** 실행 기록(refs · 요약)에서 검사 · 리뷰 결과를 읽어요. 검사는 실행 줄 표지(runBadge)와 같은 규칙이에요. */
export function delegateResultOf(r: R): DelegateResult {
  const summary = r.summary ?? "";
  const candidate = candidateRun(r);
  const badge = candidate ? runBadge(r, candidateText(summary)) : null;
  const state = r.refs?.checkState;
  const check = badge !== null
    ? badge === "succeeded" ? "pass" : badge === "check-failed" ? "fail" : "unknown"
    : state === "PASS" ? "pass" : state === "FAILED" ? "fail" : "unknown";
  // 리뷰 기록 id 는 리뷰가 not-run · 실패여도 남아요(src/delegate/delegate.ts) - 끝난 요약의 서버 문장으로 마쳤는지 가려요
  const refused = typeof r.refs?.reviewRefused === "string" && r.refs.reviewRefused !== "";
  const review = refused ? "fail"
    : !candidate ? "unknown"
    : hasIds(r.refs?.reviewIds)
      ? /AI 리뷰 지적 \d+개예요\./.test(summary) ? "done"
        : summary.includes("AI 리뷰를 하지 않았어요.") ? "none"
          : summary.includes("AI 리뷰를 마치지 못했어요.") ? "fail" : "unknown"
      : summary.includes("AI 리뷰 기록이 없어요.") ? "none" : "unknown";
  return { check, review };
}
