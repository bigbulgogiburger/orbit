// 관측 화면의 표지·문구 판정(ORB-259) - 순수 함수. 상태 원값(skipped·unreadable 등)을 화면에 그대로 내지 않는다.
import { ago, localStamp } from "./format.ts";
import type { StateMeta } from "./labels.ts";
import { heldToast, nextSteps, ro, splitCode, type NextStep } from "./plain.ts";
import type { Approval } from "./types.ts";

const STOPPED_TEXT = "모두 멈춤 중이에요. 하트비트에서 풀 수 있어요.";
const storedProblemText = (text: string): string => text === "모두 멈춤(ESTOP) 중이에요 - 하트비트에서 풀 수 있어요" ? STOPPED_TEXT : text;

/** 원천 표지 - '읽었어요' 는 정기 읽기가 한 번이라도 됐을 때만(확인(probe)은 에러를 모으지 않는다). */
export const SOURCE_STATE: Record<string, StateMeta> = {
  ok: { sym: "✓", text: "읽었어요", tone: "ok" },
  catchingUp: { sym: "↻", text: "밀린 로그 따라잡는 중", tone: "info" },
  checked: { sym: "✓", text: "연결 확인됨", tone: "ok" },
  unreadable: { sym: "✕", text: "못 읽음", tone: "warn" },
  stopped: { sym: "⏸", text: "멈춤", tone: "warn" },
  // 예산 한도로 Orbit 이 읽기를 멈춤(ORB-314 H-17) - 서버는 멀쩡하니 '못 읽음'이 아니다.
  budget: { sym: "⏸", text: "멈춤(예산)", tone: "warn" },
  new: { sym: "·", text: "아직 안 읽음", tone: "muted" },
};
export function sourceState(s: { status: string; lastReadAt: string | null; problem?: string | null; catchingUp?: boolean }): string {
  if (s.status === "ok" && s.catchingUp) return "catchingUp";
  if (s.status === "unreadable" && splitCode(s.problem ?? "").code?.startsWith("BUDGET_")) return "budget";
  return s.status === "ok" && !s.lastReadAt ? "checked" : s.status;
}

/** 원천 경고 칸(ORB-314) - 코드 접두는 떼어 작은 표지로, 막힘 코드면 풀러 가는 길. */
export function sourceProblem(problem: string, projectId: string | null | undefined): { text: string; code: string | null; steps: NextStep[] } {
  const { code, text } = splitCode(problem);
  return { text: storedProblemText(text), code, steps: nextSteps(code, projectId) };
}

/** 다음 정기 읽기를 사람 말로 - 이미 지났거나 1분 안이면 "곧". */
export function nextReadText(nextReadAt: string | null | undefined, now = Date.now()): string | null {
  if (!nextReadAt) return null;
  const t = Date.parse(nextReadAt);
  if (!Number.isFinite(t)) return null;
  return t - now < 60_000 ? "곧" : ago(nextReadAt, now);
}

/** 서버 POST /api/observe/sources/:id/probe 응답. */
export type ProbeReply = { status: string; problem: string | null; nextReadAt?: string | null; problemNext?: string | null };
/** 서버 POST /api/observe/work/:id/diagnose 응답. */
export type DiagnoseReply = { status: string; data: { summary: string } };

/** 서버에서 찾는 법 - 서비스 이름을 모를 때(#340). */
export const SERVICE_LIST_COMMAND = "systemctl list-units --type=service --state=running";
/** 로그 읽기 종류별로 서버에서 실제로 도는 명령 모양(서버 src/observe/commands.ts readWords 와 같은 꼴, #340) - 넣은 이름을 채워 보인다. */
export function logCommandSample(log: string, target: string, lines: string): string {
  const t = target.trim();
  if (log === "journalctl") return `journalctl -u ${t || "<서비스 이름>"} --since <마지막으로 읽은 때> --no-pager --output=json`;
  if (log === "tail") return `tail -n ${lines.trim() || "200"} -- ${t || "/var/log/app.log"}`;
  return `docker logs --timestamps --since <마지막으로 읽은 때> ${t || "<컨테이너 이름>"}`;
}

/** '연결 시험' 을 누른 뒤 알림 - 확인은 연결만 보고 에러는 정기 읽기에 모은다. */
export function probeResult(r: ProbeReply, now = Date.now()): { text: string; tone: "ok" | "warn"; action?: { label: string; run: () => void } } {
  if ("pendingHost" in r && r.pendingHost && !("hostKey" in r && r.hostKey)) {
    return { text: "서버 지문을 대조한 뒤 아래에서 확인하세요", tone: "warn" };
  }
  if ("reading" in r && r.reading === true) return { text: "읽는 중이에요. 끝나면 결과를 표시해요", tone: "warn" };
  if (r.status === "ok") {
    const when = nextReadText(r.nextReadAt, now);
    return { text: `연결을 확인했어요 - 에러는 정기 읽기${when ? `(다음: ${when})` : ""}에 모아요`, tone: "ok" };
  }
  if (r.status === "stopped") return { text: r.problem === null ? STOPPED_TEXT : storedProblemText(r.problem), tone: "warn" };
  // #427 지문 바뀜은 아래 띠가 이유와 다음 길을 말한다 - 결과 줄은 같은 글을 되풀이하지 않는다
  if (r.status === "unreadable" && r.problemNext === "host-changed") return { text: "못 읽음 - 서버 지문이 확인한 값과 달라요. 아래 안내를 봐 주세요", tone: "warn" };
  // 코드 접두는 떼고, 예산·멈춤이면 풀러 가는 버튼(ORB-314 H-17)
  return heldToast(r.problem ?? "이유를 알 수 없어요", "연결을 확인하지 못했어요", " - ");
}

/** 진단 표지 - 서버 observe_diagnostics 의 상태 넷. */
export const DIAG_STATE: Record<string, StateMeta> = {
  running: { sym: "●", text: "진단 중", tone: "info" },
  succeeded: { sym: "✓", text: "끝남", tone: "ok" },
  skipped: { sym: "⤼", text: "건너뜀", tone: "warn" },
  failed: { sym: "✕", text: "실패", tone: "bad" },
};

export type { NextStep };
/**
 * 진단 요약 → 사람이 읽을 이유 + 다음 길. 서버가 입장 검사 거절을 "<코드>: <이유>" 로 남기므로 앞의 영어 코드를 떼고,
 * 코드로 갈 곳을 고른다(격리 실행 장소 없음 → 실행 장소·프로젝트 무인 허용, 모두 멈춤 → 하트비트, 예산 → 예산).
 */
export function diagnosisNote(summary: string, projectId: string | null | undefined, estopNow?: boolean): { reason: string; links: NextStep[] } {
  const { code, text } = splitCode(summary);
  // 모두 멈춤 때문에 건너뛴 옛 진단인데 지금은 풀렸으면 - 그때 일로 말하고 「모두 멈춤 풀기」를 보이지 않는다(ORB-301). 모르면(undefined) 예전처럼.
  if (code === "ESTOP" && estopNow === false) return { reason: ESTOP_LIFTED, links: [] };
  return { reason: text, links: nextSteps(code, projectId) };
}
export const ESTOP_LIFTED = "그때 모두 멈춤 중이라 건너뛰었어요 - 지금은 풀렸으니 다시 진단할 수 있어요."; // 본문에 영어 코드 없이(ORB-314 사람별 재확인)

/** 진단을 누른 뒤 알림. */
export function diagnoseToast(d: DiagnoseReply): { text: string; tone: "ok" | "warn" | "bad" } {
  if (d.status === "succeeded") return { text: "진단을 마쳤어요 - 모니터링 자료 칸에서 결과를 보세요", tone: "ok" };
  if (d.status === "skipped") return { text: `진단을 건너뛰었어요 - ${diagnosisNote(d.data.summary, null).reason}`.slice(0, 300), tone: "warn" };
  return { text: `진단: ${DIAG_STATE[d.status]?.text ?? "상태를 알 수 없어요"}`, tone: d.status === "failed" ? "bad" : "warn" };
}

/** 관측 원천 카드의 진단 시작 방식 한 줄(ORB-300) - 만들 때 고른 「리드가 진단 시작」과 같은 말. 값을 모르면 사람 버튼 쪽(자동이라 말하지 않는다). */
export function diagnoseStartText(autoDiagnose: boolean | undefined): string {
  return autoDiagnose === true
    ? "진단은 새 에러를 볼 때 저절로 시작해요. 무인 실행 조건이 있어야 돌아요."
    : "진단은 이슈 화면에서 「진단」을 누를 때 시작해요.";
}

// ── ORB-367 에러에서 이슈까지 가는 길 ────────────────────────────────────────

/** 서버 읽기 결과 수(src/observe/types.ts ReadResult) - 서로 다른 이슈 수. more = 밀린 로그·다음 쪽이 남음. */
export type ReadResult = { created: number; updated: number; more: boolean; lines?: number; issueIds?: string[] };
/** 소스가 만든 열린 이슈(서버 SourceIssues) - null 은 모름(손상 행), 숫자를 쓰지 않는다. */
export type SourceIssues = { open: number; latest: { id: string; title: string } | null } | null;
/** 못 읽음의 다음 길(서버 PROBLEM_NEXT). 없으면 옛 행·모르는 실패. */
export type ProblemNext = "retry" | "connection" | "host" | "host-changed" | "secrets" | "settings";

/** 소스 표지 - 읽는 중·쉬는 중(모두 멈춤)을 서버 상태보다 먼저. 나머지는 sourceState 그대로. */
export const SOURCE_BADGE: Record<string, StateMeta> = {
  ...SOURCE_STATE,
  setupPending: { sym: "○", text: "붙이는 중", tone: "info" },
  reading: { sym: "↻", text: "읽는 중", tone: "info" },
  paused: { sym: "⏸", text: "쉬는 중", tone: "muted" },
};
export function sourceBadge(s: { status: string; lastReadAt: string | null; problem?: string | null; catchingUp?: boolean; reading?: boolean; readPaused?: boolean }, readingNow = false): string {
  if (readingNow || s.reading === true) return "reading";
  // 못 읽음·멈춤은 쉬는 중보다 먼저 말한다 - 막힌 것을 가리지 않는다.
  if (s.readPaused === true && s.status !== "unreadable" && s.status !== "stopped") return "paused";
  return sourceState(s);
}

/** 다음 정기 읽기 한 줄 - 서버가 준 시각이 있고 읽을 수 있는 상태일 때만. 못 읽음·멈춤·쉬는 중이면 null(그 상태의 다음 길을 대신 보인다). */
export function nextReadLine(s: { status: string; nextReadAt?: string | null; readPaused?: boolean }, now = Date.now()): string | null {
  if (s.readPaused === true || (s.status !== "ok" && s.status !== "new")) return null;
  if (!s.nextReadAt) return null;
  const t = Date.parse(s.nextReadAt);
  if (!Number.isFinite(t)) return null;
  const sec = Math.round((t - now) / 1000);
  if (sec < 10) return "곧 다시 읽어요";
  // 화면은 30초마다 다시 그린다 - 그보다 잘은 초 숫자는 멈춘 것처럼 보였다(r1 J5-2). 보이는 동안 계속 참인 말로.
  if (sec < 60) return "1분 안에 다시 읽어요";
  if (sec < 3600) return `약 ${Math.round(sec / 60)}분 뒤 다시 읽어요`;
  return `${ago(s.nextReadAt, now)} 다시 읽어요`;
}

/** 소스 요약의 "만든 이슈" 글 - 모르면 null(숫자를 지어내지 않는다), 0 이면 "만든 이슈 없음". */
export function issuesLine(issues: SourceIssues | undefined): string | null {
  if (issues === undefined) return null;
  if (issues === null) return "열린 이슈 확인 못 함";
  return issues.open === 0 ? "열린 이슈 없음" : `만든 이슈: 열린 ${issues.open}건`;
}

/** issueIds 는 새 이슈부터 담는다. 같은 이슈는 한 번만 세고, 새 이슈로 만든 적이 있으면 만든 수에 넣는다. */
export function mergeSetupReadResults(earlier: ReadResult | undefined, latest: ReadResult): ReadResult {
  if (!earlier) return latest;
  const earlierIds = earlier.issueIds ?? [];
  const latestIds = latest.issueIds ?? [];
  const earlierCreated = earlierIds.slice(0, earlier.created);
  const latestCreated = latestIds.slice(0, latest.created);
  const earlierUpdated = earlierIds.slice(earlier.created);
  const latestUpdated = latestIds.slice(latest.created);
  const createdIds = new Set([...earlierCreated, ...latestCreated]);
  const updatedIds = [...new Set([...earlierUpdated, ...latestUpdated])].filter(id => !createdIds.has(id));
  return {
    ...latest,
    created: createdIds.size + (earlier.created - earlierCreated.length) + (latest.created - latestCreated.length),
    updated: updatedIds.length + (earlier.updated - earlierUpdated.length) + (latest.updated - latestUpdated.length),
    issueIds: [...createdIds, ...updatedIds],
  };
}

export function readIssueHref({ created, updated, issueIds }: ReadResult, issuesHref: string): string {
  const directId = created + updated === 1 && Array.isArray(issueIds) && issueIds.length === 1 ? issueIds[0] : undefined;
  return typeof directId === "string" && directId !== "" ? `#/work/${encodeURIComponent(directId)}` : issuesHref;
}

/**
 * 「지금 읽기」가 끝난 뒤 결과 글(ORB-367). 서버가 수를 줬을 때만 "만들었어요·더했어요·새 에러가 없어요" 를 말하고,
 * 만든 수는 에러 이슈와 수치 초과 이슈를 함께 센 것이라 종류에 묶이지 않게 "이슈 N건" 으로 말한다(review2 O1-4).
 * 못 읽음·지문 대기·이미 읽는 중·옛 서버(수 없음)는 probeResult 로 넘긴다(모르는 것을 "없음"으로 말하지 않는다).
 */
export function readResultText(r: ProbeReply & { readResult?: ReadResult; hostKey?: unknown; pendingHost?: unknown; reading?: boolean }, issuesHref: string, go: (href: string) => void, now = Date.now()): { text: string; tone: "ok" | "warn" | "bad"; action?: { label: string; run: () => void } } {
  const { readResult } = r;
  if (r.reading === true || r.status !== "ok" || readResult === undefined) return probeResult(r, now);
  const { created, updated, more, lines } = readResult;
  const view = { label: "이슈 보기", run: () => go(readIssueHref(readResult, issuesHref)) };
  if (created > 0 && updated > 0) return { text: `이슈 ${created}건을 만들고, 이미 있는 이슈 ${updated}건에 횟수를 더했어요`, tone: "ok", action: view };
  if (created > 0) return { text: `이슈 ${created}건을 만들었어요`, tone: "ok", action: view };
  if (updated > 0) return { text: `이미 있는 이슈 ${updated}건에 횟수를 더했어요`, tone: "ok", action: view };
  // 끝 N줄만 읽는 방식은 그 앞을 읽지 않았다 - 읽은 범위를 말한다(RV1-3)
  if (lines !== undefined) return { text: `마지막 ${lines}줄에는 새 에러가 없어요`, tone: "ok" };
  return { text: more ? "이번에 읽은 범위에는 새 에러가 없어요 - 밀린 로그를 이어서 읽어요" : "새 에러가 없어요", tone: "ok" };
}

/**
 * 못 읽음 띠의 다음 길(ORB-367) - 이유 한 문장 옆에 무엇을 하면 되는지. 서버가 붙인 problemNext 와 소스 종류로만 가른다(문구 맞추기 없음).
 * retry·connection·모름은 [지금 다시 읽기], settings·secrets·connection 은 그 설정을 여는 길(전체 owner 만 고칠 수 있다).
 * 연결 설정과 지문 다시 받기는 SSH 소스에만 있다. 다른 소스에 이 값이 오면 모르는 다음 길로 처리한다.
 */
export type UnreadableNext = { hint: string; retry: boolean; open: "settings" | "secrets" | null; scanHost?: true };
export function unreadableNext(next: ProblemNext | null | undefined, isOwner: boolean, ssh: boolean): UnreadableNext {
  if (!ssh && (next === "connection" || next === "settings" || next === "host-changed")) next = null; // GUARD:o1-1-ssh-only-settings
  switch (next) {
    case "retry": return { hint: "다음 정기 읽기 때 다시 시도해요.", retry: true, open: null };
    case "connection": return { hint: isOwner ? "서버 주소·사용자·인증을 확인하거나 다시 읽어 보세요." : "다시 읽어 보고, 계속되면 전체 owner 에게 연결 설정 확인을 부탁하세요.", retry: true, open: isOwner ? "settings" : null };
    case "host": return { hint: "서버 지문을 확인해야 읽을 수 있어요 - 「지금 읽기」로 지문을 받아 대조해 주세요.", retry: false, open: null };
    case "host-changed": return isOwner
      ? {
        // #427 이유 글을 되풀이하지 않는다
        hint: "받은 지문은 대조용으로만 들어와요. 확인하기 전에는 확인된 지문이 바뀌지 않아요.",
        retry: false, open: null, scanHost: true,
      }
      : { hint: "전체 owner 에게 서버 지문 확인을 부탁하세요.", retry: false, open: null };
    case "secrets": return { hint: isOwner ? "시크릿 저장소의 인증을 확인해 주세요." : "전체 owner 에게 인증 확인을 부탁하세요.", retry: false, open: isOwner ? "secrets" : null };
    case "settings": return { hint: isOwner ? "연결 설정을 고쳐 주세요." : "전체 owner 에게 연결 설정 확인을 부탁하세요.", retry: false, open: isOwner ? "settings" : null };
    default: return { hint: "", retry: true, open: null };
  }
}

/**
 * 못 읽음 띠의 hint 가 서버 이유를 되풀이하는가(#528-4) - 이유가 이미 '연결 설정에서 … 고쳐' 라고 하면 owner 의 '연결 설정을 고쳐 주세요.' 만 뺀다.
 * owner 가 아닌 사람의 hint('전체 owner 에게 …')는 다른 말이라 남긴다(K4).
 */
export const hintRepeats = (reason: string, hint: string): boolean => hint === "연결 설정을 고쳐 주세요." && /연결 설정에서 .+ 고쳐/.test(reason);

export type ObserveSourceList = { sources: readonly { agentId: string }[]; skipped?: number; truncated?: boolean };

/** ops 에이전트 화면의 '소스를 추가해 주세요' - 완전한 목록에서 맡은 소스가 0개일 때만(#526). */
export function needsSourceHint(read: { data?: ObserveSourceList; error?: unknown; reading?: boolean; refreshing?: boolean }, agentId: string): boolean {
  if (read.error || read.reading || read.refreshing || !read.data) return false;
  // 잘림 표지가 없는 옛 응답도 서버 목록 상한에 닿으면 완전한지 확인할 수 없어요.
  const truncated = read.data.truncated ?? (read.data.sources.length >= 500);
  if (truncated || (read.data.skipped ?? 0) > 0) return false;
  return !read.data.sources.some((s) => s.agentId === agentId); // GUARD:orb526-hint
}

/** 고를 수 있는 모니터링 에이전트 - 그 프로젝트의 일하는(active) 에이전트. */
type PickAgent = { id: string; name: string; role: string; projectId: string | null; reportsTo: string | null; status: string; holds?: readonly string[] };
export const monitorCandidates = <T extends PickAgent>(agents: readonly T[], projectId: string): T[] =>
  projectId === "" ? [] : agents.filter((a) => a.projectId === projectId && a.status === "active");
/**
 * 소스 담당 미리 고르기(ORB-367) - 후보가 하나면 그것. 여럿이면 서버 routeAgent 가 소스 담당 없이 고르는 규칙과 같게:
 * 일하는 리드의 직속 ops 먼저, 다음 builder, 같은 순위는 id 순. 규칙이 아무도 못 고르면 ""(짐작하지 않는다 - 사람이 고른다).
 */
export function defaultMonitorAgent(agents: readonly PickAgent[], projectId: string): string {
  const candidates = monitorCandidates(agents, projectId);
  if (candidates.length === 1) return candidates[0]!.id;
  const works = (a: PickAgent) => a.status === "active" && (a.holds ?? []).length === 0;
  const lead = agents.find((a) => a.projectId === projectId && a.role === "lead" && a.status !== "retired");
  if (!lead || !works(lead)) return "";
  const picked = candidates.filter((a) => works(a) && a.reportsTo === lead.id && (a.role === "ops" || a.role === "builder"))
    .sort((a, b) => Number(a.role !== "ops") - Number(b.role !== "ops") || a.id.localeCompare(b.id));
  return picked[0]?.id ?? "";
}

/**
 * 명령 템플릿 화면의 지금 상태 한 줄(ORB-367 O1-4). 켜진 판을 먼저 보고, 최신 카드가 닫혔으면 켤 수 있는 판을 찾는다.
 * 시험 결과는 그 판·그 해시의 6단계가 모두 ✓ 일 때만 "통과"(모르거나 다른 해시면 통과로 말하지 않는다).
 */
type StageTemplate = {
  id: string; version: number; hash: string; status: string; approvalId: string | null;
  test: { templateId: string; hash: string; ok: boolean; steps: { ok: unknown }[] } | null;
  card: Pick<Approval, "status" | "answer" | "identityVerified" | "channel"> | null;
};
const templateTestPassed = (t: StageTemplate): boolean => t.test !== null && t.test.ok === true && t.test.templateId === t.id && t.test.hash === t.hash &&
  t.test.steps.length === 6 && t.test.steps.every((s) => s.ok === true);

export function templateCardClosed(t: Pick<StageTemplate, "status" | "card">): boolean {
  return t.status === "proposed" && !!t.card && t.card.status !== "open" && t.card.status !== "answered";
}

/** 서버 templateStale 과 같은 판정. 이미 켜진 판은 새 카드가 발급돼도 계속 읽어요. */
export function templateBlockedByNewerCard(t: Pick<StageTemplate, "status" | "version">, templates: readonly Pick<StageTemplate, "version" | "approvalId">[]): boolean {
  return t.status !== "enabled" && templates.some((x) => x.version > t.version && x.approvalId !== null);
}

/** 이 판을 막은 더 새 카드 중 아직 이어 갈 수 있는 판(카드가 닫히지 않았고 그 판도 더 새 카드에 막히지 않음)이 있는가 - 없으면 새 판을 제안해야 한다(RV9·RV10) */
export function templateNewerOpen(t: Pick<StageTemplate, "version">, templates: readonly Pick<StageTemplate, "version" | "approvalId" | "status" | "card">[]): boolean {
  return templates.some((x) => x.version > t.version && x.approvalId !== null && !templateCardClosed(x) && !templateBlockedByNewerCard(x, templates));
}

export function templateStage(templates: readonly StageTemplate[]): { tone: "ok" | "info" | "warn" | "muted"; label: string; text: string } {
  const on = templates.find((t) => t.status === "enabled");
  if (on) return { tone: "ok", label: "정기 읽기 켜짐", text: `v${on.version}${ro(`v${on.version}`)} 정기적으로 읽어요.` };
  const [t, ...older] = templates.filter((x) => x.status !== "retired").sort((a, b) => b.version - a.version);
  if (!t) return { tone: "muted", label: "템플릿 없음", text: "아래에서 AI 와 대화로 읽기 템플릿을 만들어요." };
  if (templateCardClosed(t)) {
    const ready = older.find((x) => x.approvalId !== null && x.status === "applied" && !templateBlockedByNewerCard(x, templates) &&
      x.card?.status === "applied" && x.card.answer === "approve" && x.card.identityVerified === true && x.card.channel !== "messenger" && templateTestPassed(x));
    return ready
      ? { tone: "info", label: "켜기 대기", text: `v${t.version} 카드는 닫혔어요. 시험 읽기를 통과한 v${ready.version}의 「켜기」를 눌러요.` }
      : { tone: "warn", label: "카드 닫힘", text: `v${t.version} 카드는 닫혔어요 - 새 판을 제안해요.` };
  }
  if (t.status === "proposed") return { tone: "warn", label: "카드 적용 대기", text: `v${t.version} 카드에 답하고 적용한 뒤 시험 읽기를 해요.` };
  if (templateTestPassed(t)) return { tone: "info", label: "켜기 대기", text: `v${t.version} 시험 읽기를 통과했어요. 켜야 정기적으로 읽어요.` };
  if (t.test !== null && t.test.templateId === t.id && t.test.hash === t.hash) return { tone: "warn", label: "시험 읽기 실패", text: `v${t.version} 의 실패한 단계 이유를 확인한 뒤 다시 시험해요.` };
  return { tone: "info", label: "시험 읽기 대기", text: `v${t.version} 카드를 적용했어요. 시험 읽기를 눌러 연결을 확인해요.` };
}

/** 명령 틀 정적 검사 규칙 키 → 사람이 읽는 이름(ORB-327 - 서버 카드 본문 src/observe/template-card.ts 와 같은 표). 모르는 키는 '검사'. */
const TEMPLATE_RULE_NAME: Readonly<Record<string, string>> = {
  shape: "템플릿 모양", program: "실행 파일", "read-verb": "읽기 명령", arguments: "인자", slots: "빈칸", parse: "결과 읽기", pagination: "쪽 넘김", environment: "환경 변수", profile: "프로필",
};
export const templateRuleName = (rule: string): string => (Object.hasOwn(TEMPLATE_RULE_NAME, rule) ? TEMPLATE_RULE_NAME[rule]! : "검사");

/**
 * 진단 결과 자료를 사람이 읽는 줄로(ORB-327 댓글 1) - journald JSON 한 줄({"MESSAGE":…,"__REALTIME_TIMESTAMP":"<마이크로초>"})은
 * '<이 PC 시각> <MESSAGE>' 로, 아래 '가린 로그 조각'과 같은 꼴. JSON 이 아니거나 MESSAGE 글이 없는 줄은 그대로(원문을 지어내지 않는다).
 * journald 꼴만 - 시각(__REALTIME_TIMESTAMP)이 있고 모든 키가 journald 필드 꼴(대문자·숫자·밑줄)일 때. 앱이 찍은 JSON({"MESSAGE":…,"status":503})은 다른 칸을 잃지 않게 그대로(Codex d1).
 */
export function readableResult(text: string): string {
  return text.split("\n").map((line) => {
    const t = line.trim();
    if (!t.startsWith("{")) return line;
    try {
      const v = JSON.parse(t) as Record<string, unknown>;
      if (typeof v !== "object" || v === null || Array.isArray(v) || typeof v.MESSAGE !== "string") return line;
      if (!Object.keys(v).every((k) => /^_{0,2}[A-Z0-9][A-Z0-9_]*$/.test(k))) return line; // GUARD:orb327-journald-only
      if (typeof v.__REALTIME_TIMESTAMP !== "string" || !/^\d{10,19}$/.test(v.__REALTIME_TIMESTAMP)) return line;
      const ms = Number(v.__REALTIME_TIMESTAMP) / 1000;
      return `${localStamp(new Date(ms).toISOString())} ${v.MESSAGE}`; // GUARD:orb327-journald-line
    } catch {
      return line;
    }
  }).join("\n");
}
