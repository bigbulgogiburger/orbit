// 리드 스스로 집기의 대상(ORB-300 Z-05) — 담당이 없거나 리드 자신, 또는 리드의 직속 에이전트가 담당인 할 일.
// 관측이 만든 일감은 수리 담당(ops)이 정해져 있어 예전 규칙(빈 담당·리드만)으로는 끝내 집히지 않았다. 담당은 바꾸지 않는다 —
// 착수 카드는 그 담당이 일하는 카드로 나간다. 일감 화면은 같은 규칙으로 '누가 집는지 / 왜 안 집는지'를 말한다.
import type { App } from "../core/app.ts";
import { type Agent, canWork, getAgent, leadOf } from "../org/agents.ts";
import type { WorkItem } from "../org/work.ts";

function agentOrNull(app: App, id: string): Agent | null {
  try {
    return getAgent(app, id);
  } catch {
    return null;
  }
}

/** 이 리드가 스스로 집을 수 있는 담당인가 — 없음·리드 자신·리드 직속. */
export function pickupCovers(app: App, lead: Agent, w: Pick<WorkItem, "assigneeAgentId">): boolean {
  if (w.assigneeAgentId === null || w.assigneeAgentId === lead.id) return true;
  return agentOrNull(app, w.assigneeAgentId)?.reportsTo === lead.id;
}

/** 집으면 실제로 일할 에이전트 — 담당이 있으면 그 담당, 없으면 리드. */
export const pickupWorker = (lead: Agent, w: Pick<WorkItem, "assigneeAgentId">): string => w.assigneeAgentId ?? lead.id;

/**
 * 이 run 이 이 집기(wake)의 일인가 — 리드 자신이 일했거나, 리드가 집은 직속 담당(지금 일감의 담당)이 일했을 때만.
 * 담당이 그 사이 바뀌었으면 맞지 않는다(그 run 의 종료로 리드의 집기를 닫지 않는다).
 */
export function pickupRunOwner(app: App, wakeAgentId: string | null, runAgentId: string | null, w: Pick<WorkItem, "assigneeAgentId">): boolean {
  if (wakeAgentId === null || runAgentId === null) return false;
  if (runAgentId === wakeAgentId) return true;
  return w.assigneeAgentId === runAgentId && agentOrNull(app, runAgentId)?.reportsTo === wakeAgentId;
}

export type PickupStatus = { by: string | null; why: string | null };
/**
 * 일감 화면용 — 할 일이고 아무도 안 집었을 때만. by: 스스로 집을 리드, why: 스스로 집지 않는 이유(그러면 사람이 「담당에게 맡기기」).
 * 집는다고 바로 시작하는 것은 아니다(무인 조건·예산·카드는 따로) — 그건 집은 뒤 깨우기 줄·착수 카드가 말한다.
 */
export function pickupStatus(app: App, w: WorkItem): PickupStatus | null {
  if (w.status !== "todo" || w.checkoutRunId !== null) return null;
  const lead = leadOf(app, w.projectId);
  if (lead === null) return { by: null, why: "이 프로젝트에 담당 리드가 없어 스스로 집는 에이전트가 없어요" };
  if (!lead.autoPickup) return { by: null, why: `리드 ${lead.name} 의 스스로 집기가 꺼져 있어요` };
  if (!canWork(lead)) return { by: null, why: `리드 ${lead.name} — 지금 쉬는 중이라 스스로 집지 않아요` };
  if (!pickupCovers(app, lead, w)) return { by: null, why: `담당이 리드 ${lead.name} 의 직속이 아니라 스스로 집지 않아요` };
  return { by: lead.id, why: null };
}
