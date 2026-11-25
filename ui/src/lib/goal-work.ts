// 목표 → 이어진 일감(ORB-257) - 목표 화면의 숫자만 보고는 어느 일감이 막혔는지 찾아갈 길이 없었다.
// 목표 진척(서버 goalTree)은 하위 목표의 일감까지 합쳐 세므로, 여기서도 하위 목표까지 같이 본다. 취소된 일감은 세지 않는다(서버와 같음).
// React 없는 순수 함수(시험이 직접 import).
import { WORK } from "./labels.ts";

type G = { id: string; title: string; children: readonly G[] };
type W = { goalId: string | null; status: string };

/** 목표 트리에서 id 하나 찾기. 없으면 null. */
export function findGoal<T extends G>(roots: readonly T[], id: string): T | null {
  for (const g of roots) {
    if (g.id === id) return g;
    const hit = findGoal(g.children as readonly T[], id);
    if (hit !== null) return hit;
  }
  return null;
}

/** 그 목표와 모든 하위 목표의 id. */
export function subtreeIds(g: G): Set<string> {
  const out = new Set<string>([g.id]);
  for (const c of g.children) for (const id of subtreeIds(c)) out.add(id);
  return out;
}

/** 이어진 일감을 보여 줄 순서 - 막힘을 맨 위로, 끝난 것은 맨 아래로. */
export const GOAL_WORK_ORDER = ["blocked", "in_review", "in_progress", "todo", "backlog", "done"] as const;

/** 목표(하위 목표 포함)에 이어진 일감 - 취소 빼고, 막힘이 위로. 같은 상태 안에서는 받은 순서(서버: 우선순위 순). */
export function goalWork<T extends W>(g: G, items: readonly T[]): T[] {
  const ids = subtreeIds(g);
  const rank = (s: string): number => {
    const i = (GOAL_WORK_ORDER as readonly string[]).indexOf(s);
    return i === -1 ? GOAL_WORK_ORDER.length : i;
  };
  return items
    .map((w, i) => ({ w, i }))
    .filter(({ w }) => w.goalId !== null && ids.has(w.goalId) && w.status !== "cancelled")
    .sort((a, b) => rank(a.w.status) - rank(b.w.status) || a.i - b.i)
    .map(({ w }) => w);
}

/** 일감 목록 거르기 - 주소(#/work?project=&goal=&status=)에 남긴다. 모르는 상태 값은 버린다. */
export type WorkFilter = { projectId: string; goalId: string; status: string; monitoring?: boolean; sourceId?: string };

export function workFilterOf(query: URLSearchParams): WorkFilter {
  const status = query.get("status") ?? "";
  // 자기 키만 - toString·__proto__ 같은 물려받은 이름은 상태가 아니다(Codex r2)
  const sourceId = query.get("sourceId");
  return { projectId: query.get("project") ?? "", goalId: query.get("goal") ?? "", status: Object.hasOwn(WORK, status) ? status : "", ...(query.get("monitoring") === "1" ? { monitoring: true } : {}), ...(sourceId === null ? {} : { sourceId }) };
}

/** 거르기 → 주소. 빈 칸은 빼고, 늘 project → goal → status 순서. */
export function workListHref(f: Partial<WorkFilter>): string {
  const q = new URLSearchParams();
  if (f.projectId) q.set("project", f.projectId);
  if (f.goalId) q.set("goal", f.goalId);
  if (f.status) q.set("status", f.status);
  if (f.monitoring) q.set("monitoring", "1");
  if (f.sourceId !== undefined) q.set("sourceId", f.sourceId);
  const s = q.toString();
  return s === "" ? "#/work" : `#/work?${s}`;
}

/**
 * 일감 목록 API 주소 - 목표(하위 목표 포함)·상태 거르기를 서버가 상한(500) 전에 한다(ORB-257 Codex r1: 화면에서 거르면 잘린 뒤라 막힌 일감이 빠질 수 있다).
 * statuses 를 주면 그 상태들만(목표 화면 펼치기 - 취소 뺌).
 */
export function workApiPath(f: Partial<WorkFilter>, statuses: readonly string[] = f.status ? [f.status] : []): string {
  const q = new URLSearchParams();
  if (f.projectId) q.set("projectId", f.projectId);
  if (f.goalId) {
    q.set("goalId", f.goalId);
    q.set("subgoals", "1");
  }
  for (const st of statuses) q.append("status", st);
  if (f.monitoring) q.set("monitoring", "1");
  if (f.sourceId !== undefined) q.set("sourceId", f.sourceId);
  const s = q.toString();
  return s === "" ? "/api/work" : `/api/work?${s}`;
}

/** 서버 일감 목록 상한(src/org/work.ts listWork 기본 500) - 닿으면 화면이 "더 있을 수 있어요"를 숨기지 않고 알린다. */
export const WORK_LIST_CAP = 500;
/** 받은 목록이 상한에 닿았는가 - 닿았으면 우선순위 순으로 잘렸을 수 있다(Codex r3). */
export const workListCapped = (n: number): boolean => n >= WORK_LIST_CAP;
