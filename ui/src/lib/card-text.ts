// 결정 카드·승인 카드에 보이는 글을 해요체로(ORB-254) - React 없는 순수 함수, 시험이 직접 부른다.
// 결정 카드의 선택지 효과·추천 이유는 서버 카드 화면(해시)에 든 글이라 서버 글을 바꾸지 않고 화면에서만 바꿔 보인다.
// 모르는 글은 그대로 둔다(지어내지 않는다).
import { deployErrorText, SSH_TUNNEL_LABEL } from "./deploy-text.ts";
import { deployFormHref } from "./deploy-guide.ts";
import { SANDBOX_TEXT, hideCodes, isCode } from "./run-text.ts";
import { cardTitleText } from "./labels.ts";
import { collapseWorkTitle } from "./work-title.ts";

/** 저장된 본문과 지문은 그대로 두고, 긴 해시가 차지할 표시 자리만 나눈다. */
export function bodyHashParts(text: string): SubjectPart[] {
  const parts: SubjectPart[] = [];
  const hashes = /(?<![a-zA-Z0-9])(?:sha256:[a-fA-F0-9]{64}|[a-fA-F0-9]{40})(?![a-zA-Z0-9])/g;
  let at = 0;
  for (const m of text.matchAll(hashes)) {
    if (m.index > at) parts.push({ text: text.slice(at, m.index) });
    parts.push({ text: m[0], id: true });
    at = m.index + m[0].length;
  }
  if (at < text.length) parts.push({ text: text.slice(at) });
  return parts;
}

const DEPLOY_FIELDS = {
  "프로젝트": "프로젝트", "대상": "대상", "연결 방식": "연결 방식", "고정 커밋": "고정 커밋",
  "고정 tree": "고정한 변경 내용",
};
const DEPLOY_RECORDS_HEADER = "같은 tree 의 Orbit 기록(자료만, 승인 효력 없음):";
const DEPLOY_RECORDS_UNREADABLE = "Orbit 기록을 읽지 못했어요(미확인 자료, 승인 효력 없음).";
const DEPLOY_MERGE_COUNTS = /^적용된 머지 결정 기록 (\d+)건\(승인 (\d+), 거절 (\d+), 그 밖 (\d+); 과거 자료, 현재 효력은 다시 확인해야 해요\)$/;
const DEPLOY_BODY_LINES: Record<string, string> = {
  "보낼 파라미터 전문(비밀 없음):": "Jenkins에 보낼 매개변수(비밀 없음):",
  "SSH 터널(등록 SSH 소스)": SSH_TUNNEL_LABEL,
  "주의: 이 Jenkins 계정은 job 설정(config.xml)을 읽을 권한(ExtendedRead)이 없어, job 정의가 바뀌었는지 확인하지 않고 보내요. 파라미터 이름(ORBIT_DEPLOYMENT_ID·ORBIT_COMMIT)만 확인했어요.":
    "이 계정으로는 Jenkins job 설정을 읽을 수 없어요. job 설정이 바뀌었는지는 확인하지 않고 보내요. 필수 매개변수 두 개의 이름만 확인했어요.",
  [DEPLOY_RECORDS_HEADER]: "같은 변경 내용의 Orbit 기록이에요. 승인 효력은 없어요.",
  "검사 기록 없음": "검사 기록이 없어요.",
  "AI 리뷰 기록 없음": "AI 리뷰 기록이 없어요.",
  "적용된 머지 결정 기록 없음": "적용된 merge 결정 기록이 없어요.",
  "기한 20분 · 적용된 카드로 한 번만 요청해요. 머지 승인과 배포 승인은 별개예요.":
    "카드 기한은 20분이에요. 적용된 카드로 한 번만 요청해요. merge 승인과 배포 승인은 별개예요.",
  "config.xml 밖의 스크립트·의존성 내용은 확인하지 못해요. Jenkins·클라우드 과금은 Orbit 원장 밖이에요.":
    "config.xml 밖의 스크립트와 의존성은 확인하지 못해요. Jenkins와 클라우드 요금은 Orbit 예산에 잡히지 않아요.",
};

const lineCopy = (table: Record<string, string>, line: string): string => Object.hasOwn(table, line) ? table[line]! : line;

function deployRecordText(evidence: string): string {
  const separator = "\n추가 자료: ";
  const divider = evidence.indexOf(separator);
  const records = divider < 0 ? [] : evidence.slice(0, divider).split("\n");
  const [heading, checks, reviews, merges, unread] = records;
  // 옛 본문은 증거 전체가 자유 입력이다. 구분 줄이나 머리글만으로 Orbit 기록이라 보지 않는다.
  const known = records.length === 1 && heading === DEPLOY_RECORDS_UNREADABLE ||
    (records.length === 4 || (records.length === 5 && unread === "읽지 못한 기록이 있어요. 연결된 기록이 전부라고 확인할 수 없어요.")) &&
    heading === DEPLOY_RECORDS_HEADER &&
    /^(?:검사 기록 없음|검사 \d+건\(통과 \d+, 실패 \d+, 미실행 \d+, 모름 \d+\))$/.test(checks ?? "") &&
    /^(?:AI 리뷰 기록 없음|AI 리뷰 \d+건\(실패·중단·미실행 \d+, 지적 \d+건, 지적 없음도 승인이 아니에요\))$/.test(reviews ?? "") &&
    (merges === "적용된 머지 결정 기록 없음" || DEPLOY_MERGE_COUNTS.test(merges ?? ""));
  if (!known) return `추가 자료(확인하지 않았어요): ${evidence}`;
  const shown = records.map(line => {
    const counts = DEPLOY_MERGE_COUNTS.exec(line);
    return counts ? `적용된 merge 결정 ${counts[1]}건(승인 ${counts[2]}, 거절 ${counts[3]}, 그 밖 ${counts[4]}).\n지금도 효력이 있는지 다시 확인해 주세요.`
      : lineCopy(DEPLOY_BODY_LINES, line);
  });
  const extra = evidence.slice(divider + separator.length);
  const extraText = extra === "없음" ? "추가 자료가 없어요." : `추가 자료(확인하지 않았어요): ${extra}`;
  return `참고 기록\n${shown.join("\n")}\n\n${extraText}`;
}

/** 배포 본문의 알려진 머리말을 표로 읽고, 저장된 자유 글은 payload와 대조해 그대로 보여 준다. */
export function cardBodyView(body: string, payload?: Record<string, unknown> | null): { rows: [string, string][]; rest: string; literal?: true } {
  const lines = body.split("\n");
  const fields = Object.entries(DEPLOY_FIELDS);
  const predecessor = "먼저 배포할 대상";
  if (lines[2]?.startsWith(predecessor + ": ")) fields.splice(2, 0, [predecessor, predecessor]);
  if (!fields.every(([key], i) => lines[i]?.startsWith(`${key}: `)) || (lines.length > fields.length && lines[fields.length] !== "")) {
    return { rows: [], rest: body };
  }
  const rows: [string, string][] = fields.map(([key, label], i) => {
    const value = lines[i]!.slice(key.length + 2);
    return [label, key === "연결 방식" ? lineCopy(DEPLOY_BODY_LINES, value) : value];
  });
  const rest = lines.slice(fields.length).join("\n");
  const { reason, evidence } = payload ?? {};
  if (typeof reason !== "string" || typeof evidence !== "string") return { rows, rest };
  const envelope = `\n\n이유(자료): ${reason}\n증거와 미확인 항목(미검증 자료): ${evidence}\n\n`;
  const at = rest.indexOf(envelope);
  if (at < 0) return { rows, rest };
  const before = rest.slice(0, at).split("\n").map(line => lineCopy(DEPLOY_BODY_LINES, line)).join("\n");
  const after = rest.slice(at + envelope.length).split("\n").map(line => lineCopy(DEPLOY_BODY_LINES, line)).join("\n");
  return { rows, literal: true, rest: `${before}\n\n배포 이유: ${reason}\n\n${deployRecordText(evidence)}\n\n${after}` };
}

type ApprovalBodyView = ReturnType<typeof cardBodyView> & { files?: string[][] };
const START_BODY_LINES: Record<string, string> = {
  "worktree 는 보안 샌드박스가 아니에요 - 모델은 내 OS 계정 권한으로 돌아요.": SANDBOX_TEXT,
  "시작하면 모델이 worktree에서 파일을 고치고, Orbit 이 후보를 커밋해 검사·리뷰·결정 카드를 만들어요. 머지는 하지 않아요.":
    "모델이 작업 폴더(worktree)에서 파일을 고쳐요. Orbit이 변경을 커밋하고 검사·리뷰를 거쳐 결정 카드를 만들어요. merge는 하지 않아요.",
  "후보 검사: 격리 실행 환경이 있으면 그 안에서, 적용된 무인 로컬 실행 허용 카드가 있으면 이 PC 에서 검사해요. 둘 다 없으면 후보를 검사하지 않고 보류한 뒤 알려요.":
    "docker 실행 환경이 있으면 그 안에서 검사해요. 이 PC 무인 실행을 허용했으면 이 PC에서 검사해요. 둘 다 없으면 검사하지 않고 보류한 뒤 알려요.",
  "모두 멈춤이 켜지면 이 위임은 시작하지 않고, 이미 돌고 있으면 후보 검사 전에 멈춰요.":
    "모두 멈춤이 켜지면 이 위임은 시작하지 않아요. 이미 돌고 있으면 검사 전에 멈춰요.",
  "카드를 낸 뒤 이슈·담당·모델 프로필·기본 브랜치가 바뀌면 이 카드는 낡아 적용되지 않아요.":
    "카드를 낸 뒤 이슈, 담당, 모델 프로필 또는 기본 branch가 바뀌면 이 카드는 낡아 적용되지 않아요.",
};
const UNATTENDED_BODY_LINES: Record<string, string> = {
  "검사 명령은 저장소 코드(head)를 내 권한으로 실행해요 - worktree 는 보안 샌드박스가 아니에요.":
    "검사는 저장소 코드를 내 계정 권한으로 실행해요. " + SANDBOX_TEXT,
  "격리 실행 환경(docker)을 붙이면 이 허용 없이도 자동 검사는 돼요. 무인 위임·진단은 모델의 실행 환경도 격리여야 열려요. ssh 는 모델만 원격이고 검사는 이 PC 라 격리가 아니에요.":
    "docker 실행 환경이 있으면 이 허용 없이도 자동 검사를 해요.\n이 허용 없이 자동 위임이나 진단을 하려면 모델도 docker에서 돌아야 해요.\n프로젝트에 SSH 실행 환경을 붙여도 검사는 이 PC에서 해요.",
};
const TIME_BODY_LINES: Record<string, string> = {
  "확정하면 이 기록들은 고칠 수 없고, 바로잡을 일은 정정 기록으로 새로 써요. 월 합계·M/M·보고서는 확정한 기록만 세요.":
    "확정한 기록은 고칠 수 없어요. 바로잡을 일은 정정 기록으로 새로 써요. 월 합계, 인월(M/M), 보고서에는 확정한 기록만 들어가요.",
  "자기 공수는 자기가 확정하지 않아요 - 승인해도 답한 사람의 기록은 남겨 두고, 다른 승인자가 다음 카드로 확정해요.":
    "내 공수는 내가 확정할 수 없어요. 승인하면 다른 사람의 기록만 확정돼요. 내 기록은 다른 승인자가 다음 카드에서 확정해요.",
};

/**
 * 공수 카드 본문 첫 줄 '… 미확정 공수 N건(합계 …)을 확정할까요?' - 승인한 사람의 기록은 빠져서 N건이 다 확정되지 않을 수 있다(#436).
 * 카드에 든 수로만 말한다. 몇 건이 확정되는지는 확인 창이 답한 사람으로 센다(timeConfirmCount).
 */
function timeBodyHead(line: string): string {
  const m = /^(.+) 의 (\d{4}-\d{2}) 미확정 공수 (\d+)건\(합계 ([^()]*)\)을 확정할까요\?$/.exec(line);
  return m ? `${m[1]}의 ${m[2]} 미확정 공수 ${m[3]}건(합계 ${m[4]})이 이 카드에 들어 있어요.` : line;
}

/**
 * 공수 카드를 이 사람이 승인해 적용하면 실제로 확정되는 수(#436) - 서버 apply 와 같은 규칙: 답한 사람의 기록은 빼고 나머지만.
 * payload.entries 를 못 읽거나 답한 사람을 모르면 null(수를 지어내지 않는다).
 */
export function timeConfirmCount(payload: Record<string, unknown> | null | undefined, answerer: string | null | undefined): { total: number; own: number; count: number; minutes: number } | null {
  const entries = payload?.entries;
  if (!answerer || !Array.isArray(entries) || entries.length === 0) return null;
  const rows = entries.map((e: unknown) => (typeof e === "object" && e !== null ? e as { personId?: unknown; minutes?: unknown } : {} as { personId?: unknown; minutes?: unknown }));
  if (!rows.every((e) => typeof e.personId === "string" && typeof e.minutes === "number" && Number.isFinite(e.minutes) && e.minutes >= 0)) return null;
  const kept = rows.filter((e) => e.personId !== answerer);
  return { total: rows.length, own: rows.length - kept.length, count: kept.length, minutes: kept.reduce((sum: number, e) => sum + (e.minutes as number), 0) };
}
/** 서버 fmtMinutes(src/sism/time.ts)와 같은 꼴 - '1시간 30분' · '45분'. */
const minutesText = (m: number): string => (m >= 60 ? `${Math.floor(m / 60)}시간${m % 60 ? ` ${m % 60}분` : ""}` : `${m}분`);
/** 공수 확인 창 앞머리 - 실제로 확정되는 수. 모르면 빈 글(수를 말하지 않는다). */
/** me: 지금 화면의 사람. 답하는(답한) 사람이 곧 나면 「내 기록」 - 남 이야기처럼 읽히지 않게(#436 가 11). */
export function timeConfirmText(payload: Record<string, unknown> | null | undefined, answerer: string | null | undefined, me?: string | null): string {
  const n = timeConfirmCount(payload, answerer);
  if (n === null) return "";
  const mine = typeof me === "string" && me === answerer;
  if (n.count === 0) return mine ? "이 카드의 기록은 모두 내 기록이라 확정되는 기록이 없어요. " : "이 카드의 기록은 모두 답한 사람의 것이라 확정되는 기록이 없어요. ";
  return n.own === 0 ? `이 카드의 기록 ${n.count}건(${minutesText(n.minutes)})을 확정해요. `
    : `${mine ? "내" : "답한 사람의"} 기록 ${n.own}건은 빼고 ${n.count}건(${minutesText(n.minutes)})을 확정해요. `;
}

function budgetBodyCheck(line: string): string {
  const check = /^적용 직전에 다시 봐요: 정책이 그 사이 바뀌지 않았는지 · 새 한도가 지금 사용량보다 큰지 · 정산 안 된 run 이 없는지( · 가격 모르는 사용량이 없는지| · 사용량을 모르는 run 이 없는지)?\. 하나라도 아니면 카드는 만료돼요\.$/.exec(line);
  if (!check) return line;
  const extra = check[1]?.includes("가격") ? "모든 사용량의 요금을 아는지도 확인해요. "
    : check[1] ? "모든 실행의 토큰 사용량을 아는지도 확인해요. " : "";
  return "적용 직전에 세 가지를 다시 봐요. 정책이 그대로인지, 새 한도가 지금 사용량보다 큰지, 사용량을 다 셌는지예요. " + extra + "하나라도 맞지 않으면 카드는 만료돼요.";
}

const BUDGET_EXPIRY: Record<string, string> = {
  "정산 안 된 run 이 있어요": "사용량을 아직 못 센 실행이 있어요.",
  "사용량을 모르는 run 이 남아 있어요": "토큰 사용량을 확인하지 못한 실행이 있어요.",
};

export function approvalExpiryText(kind: string | undefined, reason: string): string {
  if (kind !== "budget-raise") return reason;
  const reply = /^(?:적용 직전 확인에 걸려 카드를 만료했어요\(효력 없음\)|적용할 수 없는 상태예요\(expired\)): /.exec(reason);
  const detail = reply === null ? reason : reason.slice(reply[0].length);
  const shown = lineCopy(BUDGET_EXPIRY, detail);
  if (shown === detail) return reason;
  return reply === null ? shown : `카드가 만료돼 적용할 수 없어요. ${shown}`;
}

export const OBSERVE_DECISION_TEXT = "「승인하고 지금 한 번 실행」을 누르면 승인을 적용하고 서버에서 한 번만 실행해요. 「승인만 해 두기」를 누르면 실행은 나중에 따로 눌러요.";
const OBSERVE_RULES = "모두 멈춤·예산을 다시 확인해요. 배포 권한은 없고 AWS 는 읽기만 해요.";
const OLD_OBSERVE_FOOTER = "\n\n승인을 적용한 뒤 사람이 '한 번 실행' 을 누르면 한 번만 실행해요. " + OBSERVE_RULES;
const OLD_OBSERVE_APPLIED = "사람 승인이 적용됐어요. 아직 실행하지 않았어요 - 카드의 '한 번 실행' 을 누르면 모두 멈춤·예산을 다시 보고 한 번만 실행해요.";
const UNATTENDED_APPLIED: Record<string, string> = {
  "무인 로컬 실행을 켰어요": "이 PC 무인 실행을 허용했어요",
  "무인 로컬 실행을 껐어요": "이 PC 무인 실행 허용을 껐어요",
};

const START_APPLIED: Record<string, string> = {
  "착수 대기열에 넣었어요 - 다음 하트비트 틱에 시작해요": "시작 대기열에 넣었어요 - 다음 정기 확인 때 시작해요",
};

export function applyResultText(kind: string | undefined, text: string): string {
  if (kind === "unattended-local") return lineCopy(UNATTENDED_APPLIED, text);
  if (kind === "delegate-start") return lineCopy(START_APPLIED, text);
  return kind === "observe-action" && text === OLD_OBSERVE_APPLIED
    ? "사람 승인을 적용했어요. 실행 결과는 이 카드에서 확인해 주세요." : text;
}
/** 스킬 카드 본문의 파일 목록 머리 - 새 카드는 "── 파일 목록 ──", 옛 카드는 옛 머리(ORB-432). 둘 다 읽는다. */
const FILE_HEADERS = ["── 파일 목록 ──", "── 모든 파일 · 경로 | 바이트 | sha256 앞 12자 ──"];

/** 카드 본문에서 형식을 확인한 값만 꺼낸다. 이전 형식은 본문 전체를 돌려준다. */
/**
 * 화면이 본문 글을 바꿔 보였는가(#436 · 리뷰 D5-2) - 줄을 표(rows)로 옮기기만 한 것은 바꾼 것이 아니다.
 * 바꿨으면 승인 카드 화면이 「카드 원문 보기」 접힘으로 서버 원문을 같이 보인다(확인값은 원문에 묶여 있다).
 */
/** 시작 카드 제목 안의 이슈 제목 구간 - 서버가 발급 때 실은 자리와 글자(display.issue · 홈 titleIssue, ORB-519). */
export type TitleIssue = { start: number; text: string };

/**
 * 시작 카드 제목(ORB-519) - 서버가 실은 이슈 구간이 받은 제목과 글자까지 같을 때만 그 구간 안의 연속 자리표를 접는다(R7).
 * 경계를 글자에서 짐작하지 않는다. 앞뒤(프로젝트 · 에이전트 이름)는 글자 그대로, 조사 붙임은 원문 표 cardTitleText(R8).
 * 값이 없거나 맞지 않으면 원문 표 그대로(R9) - 홈 제목 가림이 구간 글자를 바꾼 경우도 여기서 원문이 된다.
 */
export function startCardTitleText(title: string, issue?: TitleIssue | null): string {
  if (issue && (typeof issue.text !== "string" || issue.text === "" || !Number.isInteger(issue.start) || issue.start < 0)) return cardTitleText(title);
  if (!issue || title.slice(issue.start, issue.start + issue.text.length) !== issue.text) return cardTitleText(title); // GUARD:orb519-verify
  return cardTitleText(title.slice(0, issue.start) + collapseWorkTitle(issue.text) + title.slice(issue.start + issue.text.length));
}

/** 승인 카드 제목 표시 - 모든 자리(승인 목록 · 상세 · 이슈 상세 · 대화 결과 · ⌘K · 프로젝트)가 이것을 지난다. 카드에 실린 display 로만 접는다. */
export function cardTitleView(a: { title: string; display?: { issue?: TitleIssue | null } | null }): string {
  return startCardTitleText(a.title, a.display?.issue);
}

/** 화면이 카드 제목을 바꿔 보였으면(cardTitleView) 그 원문 - 「카드 원문 보기」 접힘에 함께 둔다(제목도 확인값 입력이다). 그대로면 null. */
export function rewrittenTitle(a: { title: string | null | undefined; display?: { issue?: TitleIssue | null } | null }): string | null {
  return typeof a.title === "string" && cardTitleView({ title: a.title, display: a.display }) !== a.title ? a.title : null;
}

export function bodyRewritten(body: string, view: ApprovalBodyView): boolean {
  if (view.files !== undefined) return true;
  // 줄을 표로 옮기거나 순서만 바꾸거나 「적용 후」 같은 이름만 붙인 것은 바꾼 글이 아니다(리뷰 C 낮음) - 원문 줄이 모두 그대로 보이고
  // 보이는 줄이 모두 원문에 있으면 접힘이 없다. 표의 한 칸은 「이름: 값」 원문 줄이거나 값만 원문 줄이면 그대로 옮긴 것으로 친다.
  const lines = (text: string) => text.split("\n").map((line) => line.trim()).filter(Boolean);
  const original = new Set(lines(body));
  const shown = [...view.rows.map(([key, value]) => original.has(`${key}: ${value}`) ? `${key}: ${value}` : value), ...lines(view.rest)];
  return shown.some((line) => !original.has(line.trim())) || [...original].some((line) => !shown.some((s) => s.trim() === line));
}

export function approvalBodyView(kind: string, body: string, payload?: Record<string, unknown> | null): ApprovalBodyView {
  const fallback = { rows: [], rest: body };
  if (kind === "deploy") return cardBodyView(body, payload);
  const lines = body.split("\n");
  if (kind === "time-confirm") return { rows: [], rest: lines.map((line, i) => i === 0 ? timeBodyHead(line) : i === 1 || i === 2 ? lineCopy(TIME_BODY_LINES, line) : line).join("\n") };
  if (kind === "budget-raise") {
    const used = /^지금 사용 (.+) \/ 한도 (.+) - 새 위임이 멈춰 있어요\.$/.exec(lines[0] ?? "");
    const next = /^'한도 올리고 재개'를 적용하면 이 예산의 한도를 올리고\(새 한도: ([^)]+)\)/.exec(lines[1] ?? "");
    const metric = /^(?:\$[\d,.]+|[\d,.]+\s*(?:회|토큰|분)?)$/;
    if (!used || !next || ![used[1]!, used[2]!, next[1]!].every(v => metric.test(v))) return fallback;
    return { rows: [["지금 사용", used[1]!], ["한도", used[2]!], ["새 한도", next[1]!]], rest: lines.map((line, i) => i === 2 ? budgetBodyCheck(line) : line).join("\n") };
  }
  if (kind === "unattended-local") {
    const first = lines[0] ?? "";
    const on = "켜면 담당 에이전트가 사람 없이 이 PC 에서 저장소의 검사 명령을 돌리고 모델에게 일을 위임해요.";
    const off = "끄면 담당 에이전트는 변화 감지·알림까지만 하고, 코드 실행은 사람이 누를 때만 해요.";
    return first === on || first === off ? { rows: [["적용 후", first]], rest: lines.slice(1).map(line => lineCopy(UNATTENDED_BODY_LINES, line)).join("\n") } : fallback;
  }
  // 자유 글은 줄 경계를 확정할 수 있는 곳까지만 표로 읽는다.
  // 모니터링 이유와 그 아래 안내는 글 전체를 본문에 둔다.
  const fields = kind === "delegate-start" ? ["이슈", "담당 에이전트", "저장소", ...(lines[4] ? [] : ["출처"])]
    : kind === "observe-action" ? ["호스트", "서버 지문", "정확한 명령"]
    : kind === "observe-template" ? ["실행 파일", "고정 해시"]
    : kind === "skill-activate" ? ["설명", "범위", "출처", "제안 해시"] : [];
  const end = kind === "skill-activate" ? lines.findIndex((l) => FILE_HEADERS.includes(l))
    : kind === "observe-template" ? lines.indexOf("정적 검사(거르기):") : fields.length;
  if (fields.length === 0 || end < fields.length || !lines[0]?.startsWith(`${fields[0]}: `)) return fallback;
  if (kind === "delegate-start" || kind === "observe-action") {
    const next = kind === "delegate-start" ? "출처: " : "이유(자료): ";
    if (!fields.every((key, i) => lines[i]?.startsWith(`${key}: `)) ||
      (fields.length === 3 && !lines[3]?.startsWith(next))) return fallback;
  }
  if (kind === "skill-activate" && (!lines[1]?.startsWith("범위: ") ||
    !/^(?:처음 만드는 스킬이에요\(|지금 켜진 v[0-9]+|출처: )/.test(lines[2] ?? ""))) return fallback;
  if (kind === "observe-template" && (lines[1] !== "" || lines[end - 1] !== "" ||
    !lines[end - 2]?.startsWith("고정 해시: "))) return fallback;
  const header = lines.slice(0, end);
  const rows: ApprovalBodyView["rows"] = [];
  const extracted = new Set<number>();
  for (const key of fields) {
    const prefix = `${key}: `;
    const matches = header.flatMap((line, i) => line.startsWith(prefix) ? [i] : []);
    if (matches.length !== 1) return fallback;
    const index = matches[0]!;
    const raw = header[index]!.slice(prefix.length);
    const value = kind === "delegate-start" && key === "저장소"
      ? raw.replace(/^(.+ · )기본 브랜치 (\S+) 의 커밋 ([a-f0-9]{12}) 에서 시작$/, "$1기본 branch $2의 커밋 $3에서 시작") // ORB-436: 아래 줄('기본 branch가')과 같은 띄어쓰기
      : kind === "delegate-start" && key === "이슈" ? collapseWorkTitle(raw) : raw;
    if (value.trim() === "") return fallback;
    const runSummary = kind === "skill-activate" && key === "출처" ? /^run (run-[A-Za-z0-9-]{1,80}) 의 요약\(모델이 쓴 글 - 자료일 뿐\)$/.exec(value) : null;
    rows.push([key, runSummary ? `실행 ${runSummary[1]}의 요약이에요. 모델이 쓴 참고 자료예요.` : value]);
    extracted.add(index);
  }
  const files: string[][] = [];
  if (kind === "skill-activate") {
    const preview = lines.indexOf("── SKILL.md 미리보기 ──", end + 1);
    if (preview < 0 || !/^sha256:[a-f0-9]{64}$/i.test(rows[3]![1])) return fallback;
    for (let i = end + 1; i < preview; i++) {
      const match = /^(.+) \| (\d+B) \| ([a-f0-9]{12})(?: \| (실행 코드))?$/.exec(lines[i]!);
      if (!match) break;
      files.push([match[1]!, match[2]!, match[3]!, match[4] ?? ""]);
      extracted.add(i);
    }
    if (files.length === 0) return fallback;
    extracted.add(end);
  }
  const rawRest = lines.flatMap((line, i) => {
    if (extracted.has(i)) return [];
    if (kind === "delegate-start" && i === 4 && line.startsWith("집은 리드: ")) {
      return [line.replace(/^집은 리드: (.+) · 일할 담당: (.+) - 담당은 바꾸지 않았어요$/, "가져온 에이전트: $1 · 담당: $2 - 담당은 바꾸지 않았어요")];
    }
    if (kind === "delegate-start" && i >= fields.length + 1 && i >= lines.length - 5) return [lineCopy(START_BODY_LINES, line)];
    if (kind === "skill-activate" && i === 2 && line === "처음 만드는 스킬이에요(적용할 때 그 사이 같은 이름이 켜졌으면 만료).") {
      return ["처음 만드는 스킬이에요. 적용 전에 같은 이름의 스킬이 켜지면 이 카드는 만료돼요."];
    }
    if (kind === "skill-activate" && i === 4 && lines[3]?.startsWith("출처: ")) {
      return [line.replace(/^근거 run (\d+)개: /, "근거가 된 실행 $1개: ")];
    }
    return [line];
  }).join("\n");
  const rest = kind === "observe-action" && rawRest.endsWith(OLD_OBSERVE_FOOTER)
    ? rawRest.slice(0, -OLD_OBSERVE_FOOTER.length) + "\n\n" + OBSERVE_DECISION_TEXT + " " + OBSERVE_RULES : rawRest;
  return files.length ? { rows, files, rest } : { rows, rest };
}

const EFFECT: Readonly<Record<string, string>> = {
  "승인으로 접수하고, 적용할 때 변경이 그대로인지 다시 확인합니다. 이것은 이 tree·정책에 대한 사람의 승인 기록이며 머지를 허용하는 것이 아닙니다(머지해도 되는지는 머지 게이트가 따로 판정합니다).":
    "승인으로 접수해요. 적용할 때 변경이 그대로인지 다시 확인해요. 승인은 merge 조건 중 하나예요. merge할 수 있는지는 merge 게이트가 따로 봐요.",
  "거절로 접수합니다. 이 tree 는 머지 게이트가 거절로 막습니다. 뒤집으려면 같은 사람이 새 카드 버전에서 승인해야 합니다.":
    "거절로 접수해요. 이 변경은 merge 할 수 없게 막혀요. 바꾸려면 같은 사람이 새 카드 버전에서 승인해야 해요.",
  "보류로만 기록합니다. 승인도 거절도 아니라 효력이 없습니다. 이 카드 버전에는 더 답할 수 없고, 다시 정하려면 새 버전을 받으세요.":
    "보류로만 기록해요. 승인도 거절도 아니라 효력이 없어요. 이 카드 버전에는 더 답할 수 없고, 다시 정하려면 새 버전을 받아 주세요.",
  // 승인 카드 선택지(서버 기본·종류별) - 옛 카드에 저장된 글(카드 화면 해시에 든 글)이라 화면에서만 바꿔 보인다. 값 = 새 카드의 서버 글(ORB-432). 착수 카드는 서버 글을 두므로 늘 이 표를 거친다
  "접수한 뒤 적용할 때 조건을 다시 확인하고 효과를 냅니다.": "적용하면 조건을 다시 확인한 뒤 바로 반영해요.",
  "거절로 기록합니다. 효과는 없습니다.": "거절로 기록해요. 이 카드의 요청은 실행하지 않아요.",
  "보류로만 기록합니다. 다시 정하려면 새 카드를 받으세요.": "보류로만 기록해요. 다시 정하려면 새 카드를 받아 주세요.",
  "적용할 때 기준 판과 제안 바이트가 그대로인지 다시 확인하고 켭니다. 같은 이름의 옛 판은 은퇴합니다.": "적용할 때 기준 판과 제안한 스킬 파일 내용이 그대로인지 다시 확인하고 켜요. 같은 이름의 이전 판은 꺼져요.",
  "거절로 기록합니다. 스킬은 켜지지 않습니다.": "거절로 기록해요. 스킬은 켜지지 않아요.",
  "보류로만 기록합니다. 스킬은 켜지지 않습니다.": "보류로만 기록해요. 스킬은 켜지지 않아요.",
  "멈춤을 풀고 실패 횟수를 0 으로 돌립니다. 다음 틱부터 다시 돕니다.": "멈춤을 풀고 실패 횟수를 0 으로 돌려요. 다음 정기 확인부터 다시 돌아요.",
  "그대로 멈춰 둡니다(기록만). 풀려면 새 카드를 받거나 에이전트 화면에서 풉니다.": "그대로 멈춰 둬요(기록만). 풀려면 새 카드를 받거나 에이전트 화면에서 풀어 주세요.",
  "적용하면 착수 대기열에 들어가고, 다음 하트비트 틱에 이 스냅샷 그대로 위임을 시작합니다.": "적용하면 다음 정기 확인 때 이 카드 내용 그대로 위임을 시작해요.",
  "거절로 기록합니다. 시작하지 않습니다.": "거절로 기록해요. 시작하지 않아요.",
  "보류로만 기록합니다. 시작하지 않습니다.": "보류로만 기록해요. 시작하지 않아요.",
  "적용 직전에 조건을 다시 보고, 맞으면 이 예산의 한도만 바꾸고 이 사건만 풉니다.": "적용 직전에 조건을 다시 확인해요. 맞으면 이 예산의 한도만 올리고 이번 멈춤만 풀어요.",
  "기록만 해요. 창이 넘어가면 저절로 풀려요.": "기록만 해요. 다음 집계 기간이 시작되면 저절로 풀려요.",
  "기록만 해요. 한도가 0 이라 창이 넘어가도 저절로 풀리지 않아요.": "기록만 해요. 한도가 0 이라 다음 집계 기간이 시작돼도 저절로 풀리지 않아요.",
  "보류로만 기록합니다.": "보류로만 기록해요.",
};

/**
 * 기록 칸 '대상'(subjectKey) - 'prj-…:2026-11' 같은 원문 id 대신 이름으로(ORB-315 재확인 T048). 이름을 아는 조각(프로젝트·에이전트)만 바꾸고
 * 나머지는 그대로 둔다(지어내지 않는다). 원문은 화면이 풍선(title)으로 남긴다.
 */
export function subjectText(subjectKey: string | null | undefined, nameOf: (id: string) => string | null | undefined): string {
  if (typeof subjectKey !== "string" || subjectKey === "") return ""; // 값이 없으면 예전처럼 빈칸
  return subjectKey.split(":").map((part) => nameOf(part) ?? part).join(" · "); // GUARD:orb315-subject-name
}

/** 기록 칸 '대상' 한 조각 - id 는 고정폭 칩으로(ORB-316 '고정폭은 id 에만'), 나머지는 글. */
export type SubjectPart = { text: string; id?: true };
export type SubjectCard = { kind: string; subjectKey: string | null | undefined; title?: string | null; payload?: Record<string, unknown> | null };

/** 'skl-…'·'bin-…'·'work-…'·'dpl-…'·'apr-…' 같은 내부 id 인가(이름이 아니다). */
const isIdLike = (s: string): boolean => /^[a-z]{2,6}-[a-z0-9]{4,}(?:-[a-z0-9]+)*$/.test(s);
const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

/**
 * 기록 칸 '대상'을 종류별로 이름 조각으로(ORB-326) - 스킬은 이름·판, 예산은 정책 이름·지표, 일감은 제목, 관측 원천은 이름,
 * 무인 허용의 'on'/'off' 는 켜기/끄기. 이름을 모르는 id 는 칩(원값)으로 남기고, 'skill' 같은 영어 종류 낱말은 한국어로. 지어내지 않는다.
 * 이름은 카드가 이미 가진 값(payload·제목)과 화면 목록(nameOf)에서만 찾는다.
 */
export function subjectParts(a: SubjectCard, nameOf: (id: string) => string | null | undefined): SubjectPart[] {
  const key = typeof a.subjectKey === "string" ? a.subjectKey : "";
  if (key === "") return [];
  const p = a.payload ?? {};
  const title = a.title ?? "";
  const named = (id: string): SubjectPart => {
    const n = nameOf(id);
    return n ? { text: n } : isIdLike(id) ? { text: id, id: true } : { text: id };
  };
  const generic = (): SubjectPart[] => key.split(":").map(named); // GUARD:orb326-subject-parts
  switch (a.kind) {
    case "skill-activate": {
      const name = str(p.name);
      const id = key.replace(/^skill:/, "");
      return [{ text: "스킬" }, name ? { text: typeof p.version === "number" ? `${name} v${p.version}` : name } : { text: id, id: true }];
    }
    case "budget-raise": {
      // 제목 '<예산 이름>: 예산 한도에 닿았어요 - <지표> <창>' 에서 이름·지표만 빌린다(서버가 쓴 꼴이 아니면 id 칩).
      const m = /^(.+): 예산 한도에 닿았어요 [—-] (.+)$/.exec(title);
      return m ? [{ text: m[1]! }, { text: `${m[2]!} 멈춤` }] : [{ text: "예산 멈춤" }, { text: key, id: true }];
    }
    case "observe-action": {
      // subjectKey = <일감 id>:<원천 id>:<행동 이름> - 원천 이름은 제목 '<원천 이름>: <행동> 실행할까요?' 앞부분
      const [workId = "", sourceId = "", ...rest] = key.split(":");
      const source = /^(.+): .+ 실행할까요\?$/.exec(title)?.[1];
      return [named(workId), source ? { text: source } : named(sourceId), ...(rest.length > 0 ? [{ text: rest.join(":") }] : [])];
    }
    case "observe-template": {
      const m = /^(.+): 명령 (?:틀|템플릿) (v\d+) 고정$/.exec(title);
      return m ? [{ text: m[1]! }, { text: `명령 템플릿 ${m[2]!}` }] : generic();
    }
    case "delegate-start": {
      // 일감 목록에 없으면(닫힌 일감 등) 제목 '<프로젝트>: '<일감 제목>'을 <에이전트> 에게 맡길까요?' 에서 빌린다
      const fromTitle = /^.+?: '(.+)'[을를] .+ 에게 (?:맡길|위임할)까요\?$/.exec(title)?.[1];
      const name = nameOf(key) || fromTitle;
      return [name ? { text: collapseWorkTitle(name) } : named(key)];
    }
    case "deploy":
      return [{ text: "배포" }, { text: key, id: true }];
    case "unattended-local": {
      const [projectId = "", flag = ""] = key.split(":");
      const word = flag === "on" ? "켜기" : flag === "off" ? "끄기" : null;
      return word ? [named(projectId), { text: word }] : generic();
    }
    case "brain-permission": {
      const m = /^brain:(.+):workspace-write$/.exec(key);
      return m ? [{ text: "모델" }, { text: m[1]! }, { text: "작업공간 쓰기" }] : generic();
    }
    default:
      return generic();
  }
}

/**
 * 승인 카드 접수 확인창 본문 - 공통 안내와 선택지 효과가 같은 말을 두 번 하지 않게(ORB-317 E-24·G-15).
 * 보류는 효력이 없는 기록이라 '적용해야 생겨요'를 붙이지 않고, 거절은 '확정'으로 말하고, 효과 글이 이미 '다시 확인'을 말하면 공통 안내에서 그 말을 뺀다.
 */
export function receiptConfirmText(answer: string, effect: string): string {
  const e = effectText(effect);
  if (answer === "hold") return e;
  const recheck = /다시 확인|다시 보고|다시 봐/.test(e); // GUARD:orb317-receipt-once
  // 거절은 '효력이 생겨요' 뒤에 '효과는 없어요'가 붙어 엇갈린다 - 적용해야 거절이 확정된다고만(ORB-326 9·10)
  if (answer === "reject") return `접수만으로는 아직 확정이 아니에요 - '적용'을 눌러야 거절이 확정돼요. ${e}`; // GUARD:orb326-reject-confirm
  return recheck || answer !== "approve" ? `접수만으로는 효력이 없어요 - '적용'을 눌러야 생겨요. ${e}` : `접수만으로는 효력이 없어요 - '적용'을 눌러야 생기고, 적용할 때 조건을 다시 확인해요. ${e}`;
}

/** 선택지 효과 글(해요체). */
export function effectText(effect: string): string {
  return EFFECT[effect] ?? effect;
}

/** 결정 카드 추천 이유(해요체). 같은 카드의 AI 리뷰(`ai`)를 받으면 지적이 있는 카드에 'AI 지적 없음'이라 말하지 않는다(ORB-432). */
export function reasonText(reason: string, ai?: { total: number }): string {
  if (reason === "검사가 실패했다") return "검사가 실패했어요";
  const finding = /^열린 필수 지적이 (\d+)건 있다$/.exec(reason);
  if (finding) return `열린 필수 지적이 ${finding[1]}건 있어요`;
  const gaps = /^빈틈이 (\d+)개 있다 — 먼저 메우세요$/.exec(reason);
  if (gaps) return `미확인 항목이 ${gaps[1]}개 있어요 - 먼저 확인해 주세요`;
  if (reason === "검사 통과·빈틈 없음. 단 AI 지적 없음은 승인 근거가 아니니 내용을 직접 보고 정하세요") {
    return ai !== undefined && ai.total > 0
      ? `검사를 통과했고 열린 필수 지적은 없어요. AI 지적 ${ai.total}개는 내용을 직접 보고 정해 주세요`
      : "검사를 통과했고 따로 확인할 항목이 없어요. AI 리뷰 결과만으로 정하지 말고 내용을 직접 보고 정해 주세요";
  }
  if (reason === "검사 통과·사람 검토 기록 있음·빈틈 없음. 그래도 내용을 직접 보고 정하세요") return "검사를 통과했고 사람 검토 기록이 있어요. 따로 확인할 항목이 없어요. 그래도 내용을 직접 보고 정해 주세요";
  return reason;
}

/** 승인 카드 종류 표지 - 요청 방향에 맞게(무인 로컬 실행 '끄기' 요청을 '허용' 이라 부르지 않는다). */
export function kindLabel(kind: string, payload: Record<string, unknown> | null | undefined, table: Readonly<Record<string, string>>): string {
  if (kind === "unattended-local" && payload?.allow === false) return "이 PC 무인 실행 끄기";
  return table[kind] ?? "다른 종류 카드";
}

/** 적용된 카드의 본문은 카드를 낸 때의 상황이다 - 지금 상태로 읽지 않게 한 줄. */
/** 답을 받은 길(서버 Channel: web·cli·messenger). 표에 없는 값은 null - 화면이 '확인 못 함' + 줄 끝 원값 표지로 보인다(아는 길을 모른다고 하지 않는다). */
const CHANNEL = new Map([["web", "웹 화면"], ["cli", "터미널"], ["messenger", "메신저(알림 채널)"]]);
export const channelLabel = (channel: string | null | undefined): string | null => CHANNEL.get(channel ?? "") ?? null;

export const APPLIED_BODY_NOTE = "아래 본문은 카드를 낸 때의 상황이에요 - 적용한 결과는 위에 있어요.";

/**
 * 끝난(만료·대체) 카드의 이유 - 서버가 남긴 원값(deadline·view-changed·TARGET_UNAVAILABLE…)을 한국어 문장과 다음 길로(ORB-289).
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
  // 이 카드를 다시 받는 곳 - 새 판이 이미 있으면 그 판, 배포는 프로젝트의 배포 칸, 착수는 그 일감(하트비트가 다시 집거나 사람이 맡긴다).
  const again: EndedView["next"] = newer
    ? { text: "새 판 보기", href: `#/approvals/${encodeURIComponent(newer.id)}` }
    : a.kind === "deploy" && project
      ? { text: "배포 카드 새로 받기", href: deployFormHref(a.projectId!, typeof a.payload?.targetId === "string" ? a.payload.targetId : undefined) }
      : a.kind === "delegate-start" && work
        ? { text: "이슈 보기", href: work }
        : a.kind === "time-confirm"
          ? { text: "공수 탭에서 카드 새로 받기", href: "#/sism?tab=time" } // ORB-318 S083: 만료 띠에 다음 길
        : a.kind === "skill-activate"
          ? { text: "스킬 화면에서 다시 제안", href: "#/skills" } // ORB-317 K-53 - 알림(errorNext)과 같은 길
          : null;
  if (a.status === "superseded" || reason === "view-changed")
    return { title: "대체됨", text: newer ? "카드 내용이 바뀌어 새 판이 나왔어요 - 새 판에서 답해 주세요." : "카드 내용이 바뀌어 새 판으로 대체됐어요.", code, next: again };
  if (reason === "deadline" || reason === "CARD_EXPIRED") {
    const text = a.kind === "deploy" ? `기한(20분)이 지나 만료됐어요 - ${DEPLOY_NEW}` : "답할 기한이 지나 만료됐어요 - 다시 정하려면 새 카드를 받아 주세요.";
    return { title: "만료", text, code, next: again };
  }
  if (a.kind === "deploy" && code !== null) {
    const said = deployErrorText(code);
    const text = said === code ? `조건이 바뀌어 만료됐어요 - ${DEPLOY_NEW}` : said.includes("새로 받아") ? said : `${said} 그다음 ${DEPLOY_NEW}`;
    return { title: "만료", text, code, next: again };
  }
  if (code !== null) return { title: "만료", text: "조건이 바뀌어 만료됐어요 - 다시 정하려면 새 카드를 받아 주세요.", code, next: again };
  const shownReason = approvalExpiryText(a.kind, reason);
  return { title: "만료", text: shownReason === "" ? "만료됐어요 - 다시 정하려면 새 카드를 받아 주세요." : hideCodes(shownReason), code: null, next: again };
}
