// 결정 카드·승인 카드에 보이는 글을 해요체로(ORB-254) — React 없는 순수 함수, 시험이 직접 부른다.
// 결정 카드의 선택지 효과·추천 이유는 서버 카드 화면(해시)에 든 글이라 서버 글을 바꾸지 않고 화면에서만 바꿔 보인다.
// 모르는 글은 그대로 둔다(지어내지 않는다).
import { deployErrorText } from "./deploy-text.ts";
import { hideCodes, isCode } from "./run-text.ts";

const EFFECT: Readonly<Record<string, string>> = {
  "승인으로 접수하고, 적용할 때 변경이 그대로인지 다시 확인합니다. 이것은 이 tree·정책에 대한 사람의 승인 기록이며 머지를 허용하는 것이 아닙니다(머지해도 되는지는 머지 게이트가 따로 판정합니다).":
    "승인으로 접수하고, 적용할 때 변경이 그대로인지 다시 확인해요. 이 tree·정책에 대한 사람의 승인 기록이고 머지를 허용하는 것은 아니에요(머지해도 되는지는 머지 게이트가 따로 판정해요).",
  "거절로 접수합니다. 이 tree 는 머지 게이트가 거절로 막습니다. 뒤집으려면 같은 사람이 새 카드 버전에서 승인해야 합니다.":
    "거절로 접수해요. 이 tree 는 머지 게이트가 거절로 막아요. 뒤집으려면 같은 사람이 새 카드 버전에서 승인해야 해요.",
  "보류로만 기록합니다. 승인도 거절도 아니라 효력이 없습니다. 이 카드 버전에는 더 답할 수 없고, 다시 정하려면 새 버전을 받으세요.":
    "보류로만 기록해요. 승인도 거절도 아니라 효력이 없어요. 이 카드 버전에는 더 답할 수 없고, 다시 정하려면 새 버전을 받아 주세요.",
  // 승인 카드 선택지(서버 기본·종류별) — 카드 화면 해시에 든 글이라 화면에서만 바꿔 보인다
  "접수한 뒤 적용할 때 조건을 다시 확인하고 효과를 냅니다.": "접수한 뒤 적용할 때 조건을 다시 확인하고 효과를 내요.",
  "거절로 기록합니다. 효과는 없습니다.": "거절로 기록해요. 효과는 없어요.",
  "보류로만 기록합니다. 다시 정하려면 새 카드를 받으세요.": "보류로만 기록해요. 다시 정하려면 새 카드를 받아 주세요.",
  "적용할 때 기준 판과 제안 바이트가 그대로인지 다시 확인하고 켭니다. 같은 이름의 옛 판은 은퇴합니다.": "적용할 때 기준 판과 제안한 스킬 파일 내용이 그대로인지 다시 확인하고 켜요. 같은 이름의 옛 판은 은퇴해요.",
  "거절로 기록합니다. 스킬은 켜지지 않습니다.": "거절로 기록해요. 스킬은 켜지지 않아요.",
  "보류로만 기록합니다. 스킬은 켜지지 않습니다.": "보류로만 기록해요. 스킬은 켜지지 않아요.",
  "멈춤을 풀고 실패 횟수를 0 으로 돌립니다. 다음 틱부터 다시 돕니다.": "멈춤을 풀고 실패 횟수를 0 으로 돌려요. 다음 틱부터 다시 돌아요.",
  "그대로 멈춰 둡니다(기록만). 풀려면 새 카드를 받거나 에이전트 화면에서 풉니다.": "그대로 멈춰 둬요(기록만). 풀려면 새 카드를 받거나 에이전트 화면에서 풀어 주세요.",
  "적용하면 착수 대기열에 들어가고, 다음 하트비트 틱에 이 스냅샷 그대로 위임을 시작합니다.": "적용하면 착수 대기열에 들어가고, 다음 하트비트 틱에 이 스냅샷 그대로 맡기기를 시작해요.",
  "거절로 기록합니다. 시작하지 않습니다.": "거절로 기록해요. 시작하지 않아요.",
  "보류로만 기록합니다. 시작하지 않습니다.": "보류로만 기록해요. 시작하지 않아요.",
  "적용 직전에 조건을 다시 보고, 맞으면 이 예산의 한도만 바꾸고 이 사건만 풉니다.": "적용 직전에 조건을 다시 보고, 맞으면 이 예산의 한도만 바꾸고 이 사건만 풀어요.",
  "보류로만 기록합니다.": "보류로만 기록해요.",
};

/**
 * 기록 칸 '대상'(subjectKey) — 'prj-…:2026-11' 같은 원문 id 대신 이름으로(ORB-315 재확인 T048). 이름을 아는 조각(프로젝트·에이전트)만 바꾸고
 * 나머지는 그대로 둔다(지어내지 않는다). 원문은 화면이 풍선(title)으로 남긴다.
 */
export function subjectText(subjectKey: string | null | undefined, nameOf: (id: string) => string | null | undefined): string {
  if (typeof subjectKey !== "string" || subjectKey === "") return ""; // 값이 없으면 예전처럼 빈칸
  return subjectKey.split(":").map((part) => nameOf(part) ?? part).join(" · "); // GUARD:orb315-subject-name
}

/**
 * 승인 카드 접수 확인창 본문 — 공통 안내와 선택지 효과가 같은 말을 두 번 하지 않게(ORB-317 E-24·G-15).
 * 보류는 효력이 없는 기록이라 '적용해야 생겨요'를 붙이지 않고, 효과 글이 이미 '다시 확인'을 말하면 공통 안내에서 그 말을 뺀다.
 */
export function receiptConfirmText(answer: string, effect: string): string {
  const e = effectText(effect);
  if (answer === "hold") return e;
  const recheck = /다시 확인|다시 보고|다시 봐/.test(e); // GUARD:orb317-receipt-once
  return recheck || answer !== "approve" ? `접수만으로는 효력이 없어요 — '적용'을 눌러야 생겨요. ${e}` : `접수만으로는 효력이 없어요 — '적용'을 눌러야 생기고, 적용할 때 조건을 다시 확인해요. ${e}`;
}

/** 선택지 효과 글(해요체). */
export function effectText(effect: string): string {
  return EFFECT[effect] ?? effect;
}

/** 결정 카드 추천 이유(해요체). */
export function reasonText(reason: string): string {
  if (reason === "검사가 실패했다") return "검사가 실패했어요";
  const finding = /^열린 필수 지적이 (\d+)건 있다$/.exec(reason);
  if (finding) return `열린 필수 지적이 ${finding[1]}건 있어요`;
  const gaps = /^빈틈이 (\d+)개 있다 — 먼저 메우세요$/.exec(reason);
  if (gaps) return `빈틈이 ${gaps[1]}개 있어요 — 먼저 메워 주세요`;
  if (reason === "검사 통과·빈틈 없음. 단 AI 지적 없음은 승인 근거가 아니니 내용을 직접 보고 정하세요") return "검사 통과·빈틈 없음. 단 AI 지적 없음은 승인 근거가 아니니 내용을 직접 보고 정해 주세요";
  if (reason === "검사 통과·사람 검토 기록 있음·빈틈 없음. 그래도 내용을 직접 보고 정하세요") return "검사 통과·사람 검토 기록 있음·빈틈 없음. 그래도 내용을 직접 보고 정해 주세요";
  return reason;
}

/** 승인 카드 종류 표지 — 요청 방향에 맞게(무인 로컬 실행 '끄기' 요청을 '허용' 이라 부르지 않는다). */
export function kindLabel(kind: string, payload: Record<string, unknown> | null | undefined, table: Readonly<Record<string, string>>): string {
  if (kind === "unattended-local" && payload?.allow === false) return "무인 로컬 실행 끄기";
  return table[kind] ?? "다른 종류 카드";
}

/** 적용된 카드의 본문은 카드를 낸 때의 상황이다 — 지금 상태로 읽지 않게 한 줄. */
export const APPLIED_BODY_NOTE = "아래 본문은 카드를 낸 때의 상황이에요 — 적용한 결과는 위에 있어요.";

/**
 * 끝난(만료·대체) 카드의 이유 — 서버가 남긴 원값(deadline·view-changed·TARGET_UNAVAILABLE…)을 한국어 문장과 다음 길로(ORB-289).
 * 원값은 code 로만 돌려준다(화면은 작은 표지로). 열린·접수·적용된 카드는 null. newer = 같은 카드의 열린 새 판(있으면 그리로 간다).
 */
export type EndedCard = { kind: string; status: string; expiredReason: string | null; projectId: string | null; payload?: Record<string, unknown> | null };
export type EndedView = { title: string; text: string; code: string | null; next: { text: string; href: string } | null };

const DEPLOY_NEW = "배포 카드를 새로 받아 주세요.";

export function endedCardView(a: EndedCard, newer: { id: string } | null = null): EndedView | null {
  if (a.status !== "expired" && a.status !== "superseded") return null;
  const reason = (a.expiredReason ?? "").trim();
  const code = isCode(reason) ? reason : null;
  const project = a.projectId ? `#/projects/${encodeURIComponent(a.projectId)}` : null;
  const workId = typeof a.payload?.workItemId === "string" && a.payload.workItemId !== "" ? a.payload.workItemId : null;
  const work = workId ? `#/work/${encodeURIComponent(workId)}` : null;
  // 이 카드를 다시 받는 곳 — 새 판이 이미 있으면 그 판, 배포는 프로젝트의 배포 칸, 착수는 그 일감(하트비트가 다시 집거나 사람이 맡긴다).
  const again: EndedView["next"] = newer
    ? { text: "새 판 보기", href: `#/approvals/${encodeURIComponent(newer.id)}` }
    : a.kind === "deploy" && project
      ? { text: "배포 카드 새로 받기", href: project }
      : a.kind === "delegate-start" && work
        ? { text: "일감 보기", href: work }
        : a.kind === "time-confirm"
          ? { text: "공수 탭에서 카드 새로 받기", href: "#/sism?tab=time" } // ORB-318 S083: 만료 띠에 다음 길
        : a.kind === "skill-activate"
          ? { text: "스킬 화면에서 다시 제안", href: "#/skills" } // ORB-317 K-53 — 알림(errorNext)과 같은 길
          : null;
  if (a.status === "superseded" || reason === "view-changed")
    return { title: "대체됨", text: newer ? "카드 내용이 바뀌어 새 판이 나왔어요 — 새 판에서 답해 주세요." : "카드 내용이 바뀌어 새 판으로 대체됐어요.", code, next: again };
  if (reason === "deadline" || reason === "CARD_EXPIRED") {
    const text = a.kind === "deploy" ? `기한(20분)이 지나 만료됐어요 — ${DEPLOY_NEW}` : "답할 기한이 지나 만료됐어요 — 다시 정하려면 새 카드를 받아 주세요.";
    return { title: "만료", text, code, next: again };
  }
  if (a.kind === "deploy" && code !== null) {
    const said = deployErrorText(code);
    const text = said === code ? `조건이 바뀌어 만료됐어요 — ${DEPLOY_NEW}` : said.includes("새로 받아") ? said : `${said} 그다음 ${DEPLOY_NEW}`;
    return { title: "만료", text, code, next: again };
  }
  if (code !== null) return { title: "만료", text: "조건이 바뀌어 만료됐어요 — 다시 정하려면 새 카드를 받아 주세요.", code, next: again };
  return { title: "만료", text: reason === "" ? "만료됐어요 — 다시 정하려면 새 카드를 받아 주세요." : hideCodes(reason), code: null, next: again };
}
