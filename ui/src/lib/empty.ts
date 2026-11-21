// 빈 화면·먼저 할 일(ORB-247) — 고를 것이 없는데 칸과 「다음」이 켜져 이유 없이 막히지 않게, "먼저 ○○ 가 필요해요 + 그 일을 하는 단추"를 정한다.
// React 없는 순수 함수(시험이 직접 import). 단추가 하는 일은 만들기 창 종류(CreateKind) 또는 화면 주소로만 적는다.
import { AGENT_NEED_BRAIN, BRAIN_LINK } from "./brains.ts";
import { canMakeAgent } from "./setup.ts";
import type { AttentionItem, WorkItem } from "./types.ts";

/** 여기서 여는 만들기 창 종류(store 의 CreateKind 중 일부 — store.ts 는 React 를 물고 와 시험·서버 타입 검사가 못 읽는다). */
export type NeedCreate = "repo" | "project" | "agent" | "work";
/** 단추 하나 — 만들기 창을 열거나(create) 화면으로 가거나(href) 같은 화면의 칸을 펼치고 초점을 옮긴다(focus — 요소 id, ORB-292 S30). */
export type NeedAction = { label: string; create?: NeedCreate; preset?: Record<string, string>; href?: string; focus?: string };
export type Need = { text: string; actions: NeedAction[] };

type P = { id: string };
type A = { projectId: string | null; status: string };

const REPO: NeedAction = { label: "저장소 붙이기", create: "repo" };
const EMPTY_PROJECT: NeedAction = { label: "빈 프로젝트 만들기", create: "project" };

/** 프로젝트가 하나도 없을 때 — 저장소를 붙이면 프로젝트가 생기고, 저장소 없이 빈 프로젝트도 된다. */
export const NEED_PROJECT: Need = {
  text: "먼저 프로젝트가 필요해요 - 저장소를 붙이면 프로젝트가 같이 생기고, 저장소 없이 빈 프로젝트를 만들어도 돼요.",
  actions: [REPO, EMPTY_PROJECT],
};

/** #/work 빈 칸 — 제목 아래 할 일 설명과 「새 일감」이 꺼진 이유(ORB-320 15, 다른 빈 칸처럼 제목 + 설명). */
export const WORK_NEED_PROJECT = {
  title: "이슈를 만들려면 먼저 프로젝트가 필요해요",
  hint: "저장소를 붙이면 프로젝트가 같이 생기고, 저장소 없이 빈 프로젝트를 만들어도 돼요.",
  why: "프로젝트가 있어야 이슈를 만들 수 있어요",
} as const;

/** 관측 원천 더하기 1단계 — 프로젝트와 그 프로젝트의 일하는(active) 에이전트가 있어야 고를 수 있다. */
export function observeNeed(projects: readonly P[], agents: readonly A[], projectId: string): Need | null {
  if (projects.length === 0) return NEED_PROJECT;
  const active = agents.filter((a) => a.status === "active" && a.projectId !== null && projects.some((p) => p.id === a.projectId));
  if (active.length === 0) {
    return { text: "먼저 모니터링을 맡을 에이전트가 필요해요 - 프로젝트에 에이전트를 하나 만들어 주세요.", actions: [{ label: "에이전트 만들기", create: "agent", ...(projectId === "" ? {} : { preset: { projectId } }) }] };
  }
  if (projectId !== "" && !active.some((a) => a.projectId === projectId)) {
    return { text: "이 프로젝트에는 일하는 에이전트가 없어요 - 다른 프로젝트를 고르거나 이 프로젝트에 에이전트를 만들어 주세요.", actions: [{ label: "이 프로젝트에 에이전트 만들기", create: "agent", preset: { projectId } }] };
  }
  return null;
}

/** 일감 만들기 — 프로젝트가 없으면 칸 대신 안내와 단추. */
export const workNeed = (projects: readonly P[]): Need | null => (projects.length === 0 ? NEED_PROJECT : null);

/**
 * 프로젝트 0 개 화면의 빈 상태 글(ORB-329 덧붙임 1) — 이 사람이 할 수 있는 일만 안내하고, 저장소를 붙일 수 없는 이유는 여기 한 번만
 * (머리와 빈 상태 두 곳에, 켜진 단추 옆에 붙어 그 단추가 막힌 것처럼 읽히던 것). why = 저장소 붙이기를 못 하는 이유(할 수 있으면 null).
 */
export function projectsEmptyHint(canRepo: boolean, canProject: boolean, why: string | null): string {
  if (canRepo) return "이 PC 의 git 저장소를 붙이면 프로젝트가 생기고, 담당 에이전트가 지켜보기 시작해요.";
  const tail = why ?? "저장소 붙이기는 프로젝트 owner·전체 owner 가 해요.";
  return canProject ? `저장소 없는 빈 프로젝트는 만들 수 있어요. ${tail}` : tail; // GUARD:orb329-projects-empty
}

/**
 * 일감 목록에 열린 일감이 하나도 없고 끝·취소만 있으면(상태로 거르지 않았을 때) — 접힌 '취소 1' 줄만 남기지 않고 0건과 같은 빈 상태 안내와 「일감 만들기」(ORB-329 14).
 */
export const onlyClosedWork = (items: readonly { status: string }[], statusFilter: string): boolean =>
  statusFilter === "" && items.length > 0 && items.every((w) => w.status === "done" || w.status === "cancelled"); // GUARD:orb329-only-closed
export const ONLY_CLOSED_WORK = { title: "열린 이슈가 없어요", hint: "끝났거나 취소한 이슈만 있어요 - 아래 접힌 줄에서 볼 수 있어요. 새 일을 시키려면 이슈를 만들어요." };

/** 정기 점검 더하기(ORB-312 7) — 프로젝트가 없으면 '고르세요'뿐인 칸 대신 관측 1단계와 같은 안내와 단추(저장소 붙이기·빈 프로젝트 만들기). */
export const routineNeed = (projects: readonly P[]): Need | null => (projects.length === 0 ? NEED_PROJECT : null);

/**
 * 배포 대상 칸 맨 위 빈 상태(ORB-317 G-13) — 꺼진 대상만 있으면 '아직 없어요'로 새로 더하게 이끌지 않고, 바로 아래 '꺼진 대상 N개'를 다시 켜라고 한다
 * (카드 받기 칸 deployNeed 와 같은 말). 대상이 정말 없을 때만 「배포 대상 추가」 안내.
 */
export function deployTargetsEmpty(offTargets: number, canConfigure: boolean): { title: string; hint: string } {
  if (offTargets > 0) return { title: "켜진 배포 대상이 없어요", hint: canConfigure ? `아래 '꺼진 대상 ${offTargets}개'에서 다시 켜고 대상 확인을 해 주세요. 다른 Jenkins job 이면 「배포 대상 추가」를 써요.` : `꺼진 대상이 ${offTargets}개 있어요 - 다시 켜는 일은 이 프로젝트를 관리하는 사람에게 부탁해 주세요.` }; // GUARD:orb317-off-empty
  return { title: "아직 배포 대상이 없어요", hint: canConfigure ? "칸 머리의 「배포 대상 추가」를 눌러 Jenkins 주소와 job 을 넣고, 사용자 이름·토큰을 저장한 뒤 대상 확인을 눌러요." : "배포 대상은 이 프로젝트를 관리하는 사람이 추가해요." };
}

/** 프로젝트 화면의 배포 대상 칸 — 「배포 대상 추가」 양식과 「꺼진 대상」 접힘(같은 화면에서 펼치고 초점, ORB-292). */
export const deployAddId = (projectId: string): string => `deploy-add-${projectId}`;
export const deployOffId = (projectId: string): string => `deploy-off-${projectId}`;
export const deployListId = (projectId: string): string => `deploy-list-${projectId}`;
/** 다른 화면에서 프로젝트 화면의 배포 대상 칸 한 곳으로 가는 주소 - 도착하면 배포 칸이 그 자리를 펼치고 초점을 준다(DeployPanel 의 deploy= 처리). */
export type DeploySpot = "add" | "off" | "list";
export const deploySpotHref = (projectId: string, spot: DeploySpot): string => `#/projects/${encodeURIComponent(projectId)}?deploy=${spot}`;
export const deploySpotId = (projectId: string, spot: string | null): string | null =>
  spot === "add" ? deployAddId(projectId) : spot === "off" ? deployOffId(projectId) : spot === "list" ? deployListId(projectId) : spot === "panel" ? "deploy-panel" : null;

/**
 * 배포 카드 받기 — 쓸 수 있는(확인된·켜진) 대상과 저장소가 있어야 한다. 없으면 무엇이 먼저인지와 갈 곳.
 * 저장소는 이 프로젝트에 붙이고(preset — 비우면 새 프로젝트가 생긴다, Codex r1), 대상은 프로젝트 화면의 배포 대상 칸에서 더한다. 권한은 서버가 다시 본다.
 * 꺼진 대상만 있으면 새로 더하게 이끌지 않고 꺼진 대상을 가리킨다(ORB-292 G-13). here = 지금 그 프로젝트 화면(배포 대상 칸이 같은 화면 — 「배포 카드 받기」보다 위, ORB-312 5) —
 * 같은 주소로 가는 단추는 아무 일도 안 하니(S30) 그 칸을 펼치고 초점을 옮긴다.
 */
export function deployNeed(usableTargets: number, liveTargets: number, repos: number, projectId: string, o: { offTargets?: number; here?: boolean; manage?: boolean } = {}): Need | null {
  // 대상을 더하거나 켤 수 없는 사람(ORB-244)에게는 할 수 없는 단추 대신 누구에게 부탁할지.
  if (o.manage === false && repos > 0 && usableTargets === 0) return { text: liveTargets === 0 ? "켜진 배포 대상이 없어요 - 배포 대상은 이 프로젝트를 관리하는 사람이 더하거나 다시 켜요. 그분께 부탁해 주세요." : "쓸 수 있는 배포 대상이 없어요 - 대상 확인은 이 프로젝트를 관리하는 사람이 해요. 그분께 부탁해 주세요.", actions: [] };
  // 다른 화면이면 그 칸이 펼쳐져 보이는 주소로(프로젝트 화면 맨 위가 아니라 배포 대상 칸의 그 자리)
  const go = (label: string, spot: DeploySpot): NeedAction => {
    const focus = deploySpotId(projectId, spot)!;
    return o.here === true ? { label, focus } : { label, href: deploySpotHref(projectId, spot) };
  };
  const where = o.here === true ? "위 배포 대상 칸" : "프로젝트 화면의 배포 대상 칸";
  if (repos === 0) return { text: "먼저 이 프로젝트에 저장소가 필요해요 - 배포 카드는 저장소의 확정 커밋을 고정해요.", actions: [{ label: "저장소 붙이기", create: "repo", preset: { projectId } }] };
  if (liveTargets === 0 && (o.offTargets ?? 0) > 0) return { text: `켜진 배포 대상이 없어요 - ${where}에서 꺼진 대상을 다시 켜고 대상 확인을 해 주세요.`, actions: [go("꺼진 대상 보기", "off")] };
  if (liveTargets === 0) return { text: `아직 배포 대상이 없어요 - ${where}에서 Jenkins 배포 대상을 먼저 추가해 주세요.`, actions: [go("배포 대상 추가", "add")] };
  if (usableTargets === 0) return { text: `쓸 수 있는 배포 대상이 없어요 - ${where}에서 대상을 확인(대상 확인·사용)해 주세요.`, actions: [go(o.here === true ? "배포 대상 보기" : "배포 대상 보러 가기", "list")] };
  return null;
}

/** 홈 머리 한 줄(볼 일이 0건일 때) — 에이전트가 하나도 없으면 "지켜보고 있어요" 대신 첫 세팅 안내(ORB-247). 은퇴도 "있음"(첫 세팅과 같은 기준). */
export const quietLead = (agents: number): string =>
  agents === 0
    ? "아직 에이전트가 없어요. 아래 첫 세팅부터 해요."
    : "지금 기다리는 일이 없어요. 에이전트들이 지켜보고 있어요.";

type MonitoringIssues = { work: readonly Pick<WorkItem, "id" | "externalRef">[]; monitoringWork?: readonly Pick<WorkItem, "id" | "externalRef">[] | undefined };

/** 이미 별도 묶음에서 다루는 모니터링 이슈의 화면 주소. */
export function monitoringIssueHrefs({ work, monitoringWork }: MonitoringIssues): Set<string> {
  return new Set([...work, ...(monitoringWork ?? [])].filter((w) => w.externalRef?.startsWith("observe:")).map((w) => `#/work/${encodeURIComponent(w.id)}`));
}

/** 홈 머리와 메뉴의 볼 일: 결정·적용과 막힘·확인 필요. 알림의 로딩·페이지 수와는 무관하다. */
export function homeWaitingCount(items: readonly AttentionItem[], issues: MonitoringIssues): number {
  const monitoring = monitoringIssueHrefs(issues);
  return items.filter((i) => i.notificationId === undefined && !monitoring.has(i.href)).length;
}

/**
 * 홈 머리 부제의 뒷말(ORB-363 H1) — 기다리는 수. 읽는 중이면 "확인하는 중", 못 읽었으면 "확인하지 못했어요"(0건이라고 쓰지 않는다).
 * total 은 사이드바와 같은 대기열에서 센 수.
 */
export function homeLead(s: { loading: boolean; failed: boolean; total: number; agents: number }): string {
  if (s.loading) return "확인하는 중이에요.";
  if (s.failed) return "기다리는 일을 확인하지 못했어요.";
  return s.total > 0 ? `사람이 볼 일이 ${s.total}건 있어요.` : quietLead(s.agents);
}

/**
 * 기다리는 일이 없을 때 홈의 큰 빈 상태(ORB-363 H2) — 지금 데이터로만 고른다. 그림 있는 빈 상태는 화면에 하나.
 * - none: 그리지 않는다(첫 세팅 카드·"첫 세팅이 끝났어요" 안내가 다음 할 일을 이미 말한다 - 같은 주 단추를 두 번 두지 않는다)
 * - no-project: 프로젝트가 없다 → 저장소 붙이기
 * - has-issues: 이슈는 있고 기다리는 일만 없다 → 이슈 보기
 * - unknown: 이슈 목록을 못 읽었다 → 이슈가 있다/없다고 단정하지 않는 말 + 이슈 보기
 */
export type HomeQuiet = "none" | "no-project" | "has-issues" | "unknown";
export function homeQuiet(s: { firstSetup: boolean; setupDone: boolean; projects: number; workLoaded: boolean; work: number }): HomeQuiet {
  if (s.firstSetup || s.setupDone) return "none";
  if (s.projects === 0) return "no-project";
  if (!s.workLoaded) return "unknown";
  return s.work > 0 ? "has-issues" : "unknown";
}
export const HOME_QUIET = {
  "has-issues": { title: "지금 기다리는 일이 없어요", hint: "에이전트가 일하면 여기로 결정이 와요." },
  unknown: { title: "지금 기다리는 일이 없어요", hint: "에이전트가 일하면 여기로 결정이 와요. 시킬 일은 이슈로 만들어요." },
} as const;

/**
 * 홈의 "모니터링이 만든 이슈" 묶음(ORB-363 덧붙임 15:00) — useDir 가 이미 읽은 열린 모니터링 이슈만 쓴다(새 요청 없음).
 * 열린 것은 모두 센다 - 담당이 있어도 홈에서 사라지지 않는다(홈은 이 이슈들의 줄·알림을 따로 거른다). 담당 없는 것이 먼저 온다(사람이 정할 일).
 * 담당이 있는지는 assigneeAgentId 로 본다. 그 필드가 없는 응답이면(옛 서버) 판단하지 않는다(judged false - '담당 없음'을 지어내지 않는다).
 * 5건까지, 넘으면 more 에 남은 수.
 */
export const MONITORING_SHOW = 5;
export function monitoringRows<T extends { assigneeAgentId?: string | null }>(items: readonly T[]): { title: string; judged: boolean; rows: T[]; total: number; more: number } {
  const judged = items.every((w) => w.assigneeAgentId === null || typeof w.assigneeAgentId === "string");
  const pool = judged ? [...items.filter((w) => w.assigneeAgentId === null), ...items.filter((w) => w.assigneeAgentId !== null)] : [...items];
  return { title: "모니터링이 만든 이슈", judged, rows: pool.slice(0, MONITORING_SHOW), total: pool.length, more: Math.max(0, pool.length - MONITORING_SHOW) };
}

/**
 * 실행 기록 빈 상태(ORB-294 D-28·Z-26) — 일하는(은퇴 안 한) 에이전트가 없으면 "깨어나 일하면 남아요"가 아니라 그 일을 하러 가는 단추
 * (agentAction 과 같은 기준 — 두뇌가 없으면 두뇌 연결로), 있으면 언제 깨어나는지 보는 하트비트로.
 */
export function runsEmpty(agents: readonly Pick<A, "status">[], brainsRaw: unknown): { title: string; hint: string; action: NeedAction } {
  if (agents.some((a) => a.status !== "retired")) {
    return { title: "실행 기록이 없어요", hint: "담당 에이전트가 깨어나 일하면 여기에 남아요 - 언제 깨어나는지는 하트비트에서 볼 수 있어요.", action: { label: "하트비트로", href: "#/heartbeat" } };
  }
  const { action, hint } = agentAction(brainsRaw);
  return { title: "아직 일하는 에이전트가 없어요", hint: hint ?? "에이전트를 만들면 깨어나 일한 기록이 여기에 남아요.", action };
}

/**
 * 실행 기록 화면의 빈 상태 고르기(ORB-312 1) — 거른 목록이 비었을 때, 거르지 않은 전체도 0건이면 처음 빈 상태(할 일 + 단추)이고
 * 거르기에 가려진 실행이 있을 때만 '거르기를 풀면' 안내다. 전체를 아직 못 읽었거나 못 읽었으면(undefined) 지금처럼 거르기 안내(단정하지 않는다).
 */
export function runsListEmpty(shown: number, filtered: boolean, total: number | undefined): "rows" | "first" | "filtered" {
  if (shown > 0) return "rows";
  if (!filtered || total === 0) return "first";
  return "filtered";
}

/**
 * 에이전트 빈 상태의 단추 — 첫 세팅 ④와 같은 기준(canMakeAgent: 고를 수 있는 두뇌가 있어야). 없으면 두뇌 연결로 보낸다(ORB-247 B-30: 화면마다 말이 달랐다).
 * brainsRaw 를 아직 못 읽었으면(undefined) 에이전트 만들기 — 만들기 창이 두뇌 없음을 다시 안내한다.
 */
export function agentAction(brainsRaw: unknown, projectId?: string): { action: NeedAction; hint: string | null } {
  if (brainsRaw !== undefined && !canMakeAgent(brainsRaw)) return { action: { label: BRAIN_LINK, href: "#/brains" }, hint: AGENT_NEED_BRAIN };
  return { action: { label: "에이전트 만들기", create: "agent", ...(projectId ? { preset: { projectId } } : {}) }, hint: null };
}

/** 일감 담당 칸 '앞 일감 X …' 뒤 글 — 앞에 여럿이면 몇 개인지(ORB-329 덧붙임 3). ahead 는 첫 차례를 포함한 앞 일감 수(1 이하면 없음). */
export const pickupAheadText = (ahead: number | undefined): string =>
  ahead !== undefined && ahead > 1 ? `부터 앞에 할 일 ${ahead}개가 먼저 집혀요 - 그다음 차례예요(한 번에 하나씩 · 담당은 그대로)` : "다음 차례예요(한 번에 하나씩 · 담당은 그대로)"; // GUARD:orb329-ahead-text
