// 목표 — 큰 목표 → 하위 목표 → 일감. 일감이 "왜 하는지"를 달고 다니게 한다.
import { type App, newId } from "../core/app.ts";
import { audit } from "../core/audit.ts";
import { all, one, run, tx } from "../core/db.ts";
import { OrbitError, idOf, oneOfValue, optText, text } from "../core/errors.ts";
import { GOAL_STATUSES, ensureOrg } from "./schema.ts";

export type GoalStatus = (typeof GOAL_STATUSES)[number];
export type Goal = { id: string; title: string; body: string; parentId: string | null; status: GoalStatus; createdAt: string; updatedAt: string };
export type GoalProgress = Goal & { total: number; done: number; blocked: number; children: GoalProgress[] };

const toGoal = (r: Record<string, unknown>): Goal => ({
  id: String(r.id),
  title: String(r.title),
  body: String(r.body),
  parentId: r.parent_id === null ? null : String(r.parent_id),
  status: String(r.status) as GoalStatus,
  createdAt: String(r.created_at),
  updatedAt: String(r.updated_at),
});

export function getGoal(app: App, id: string): Goal {
  ensureOrg(app);
  const r = one<Record<string, unknown>>(app.db, "SELECT * FROM goals WHERE id = ?", id);
  if (r === undefined) throw new OrbitError("NOT_FOUND", `목표가 없어요: ${id}`);
  return toGoal(r);
}

export function createGoal(app: App, input: { title: unknown; body?: unknown; parentId?: unknown }, actor: string): Goal {
  ensureOrg(app);
  const title = text(input.title, "목표 제목", { max: 120 });
  const body = optText(input.body, "설명", { max: 8000, multiline: true }) ?? "";
  const parentId = input.parentId === undefined || input.parentId === null || input.parentId === "" ? null : idOf(input.parentId, "상위 목표");
  const id = newId("goal", app.now());
  const at = app.now().toISOString();
  return tx(app.db, () => {
    if (parentId !== null) {
      // 깊이 상한 5 — 목표 트리가 끝없이 깊어지지 않게.
      let depth = 1;
      let cur: string | null = parentId;
      while (cur !== null) {
        const r: { parent_id: string | null } | undefined = one(app.db, "SELECT parent_id FROM goals WHERE id = ?", cur);
        if (r === undefined) throw new OrbitError("NOT_FOUND", `상위 목표가 없어요: ${cur}`);
        cur = r.parent_id;
        if (++depth > 5) throw new OrbitError("CONFLICT", "목표는 5단계까지만 쌓아요");
      }
    }
    run(app.db, "INSERT INTO goals (id, title, body, parent_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)", id, title, body, parentId, at, at);
    audit(app, actor, "goal.create", id, { title });
    app.bus.emit("goal", { id });
    return getGoal(app, id);
  });
}

export function setGoalStatus(app: App, id: string, status: unknown, actor: string): Goal {
  const next = oneOfValue(status, GOAL_STATUSES, "목표 상태");
  getGoal(app, id);
  run(app.db, "UPDATE goals SET status = ?, updated_at = ? WHERE id = ?", next, app.now().toISOString(), id);
  audit(app, actor, "goal.status", id, { to: next });
  app.bus.emit("goal", { id });
  return getGoal(app, id);
}

/** 그 목표와 모든 하위 목표의 id(ORB-257 — 일감 목록의 목표 거르기가 진척 숫자와 같은 범위를 보게). 없는 목표면 그 id 하나. */
export function goalSubtreeIds(app: App, id: string): string[] {
  ensureOrg(app);
  const rows = all<{ id: string }>(app.db, "WITH RECURSIVE t(id) AS (SELECT ? UNION SELECT g.id FROM goals g JOIN t ON g.parent_id = t.id) SELECT id FROM t", id);
  return rows.map((r) => r.id);
}

/** 목표 트리와 진척(하위 목표의 일감까지 합친 완료/전체/막힘). 취소된 일감은 세지 않는다. */
export function goalTree(app: App): GoalProgress[] {
  ensureOrg(app);
  const goals = all<Record<string, unknown>>(app.db, "SELECT * FROM goals ORDER BY created_at").map(toGoal);
  const counts = new Map<string, { total: number; done: number; blocked: number }>();
  for (const r of all<{ goal_id: string; status: string; n: number }>(app.db, "SELECT goal_id, status, COUNT(*) AS n FROM work_items WHERE goal_id IS NOT NULL AND status <> 'cancelled' GROUP BY goal_id, status")) {
    const c = counts.get(r.goal_id) ?? { total: 0, done: 0, blocked: 0 };
    c.total += Number(r.n);
    if (r.status === "done") c.done += Number(r.n);
    if (r.status === "blocked") c.blocked += Number(r.n);
    counts.set(r.goal_id, c);
  }
  const nodes = new Map<string, GoalProgress>(goals.map((g) => [g.id, { ...g, ...(counts.get(g.id) ?? { total: 0, done: 0, blocked: 0 }), children: [] }]));
  const roots: GoalProgress[] = [];
  for (const n of nodes.values()) {
    const p = n.parentId === null ? undefined : nodes.get(n.parentId);
    if (p === undefined) roots.push(n);
    else p.children.push(n);
  }
  const roll = (n: GoalProgress): void => {
    for (const c of n.children) {
      roll(c);
      n.total += c.total;
      n.done += c.done;
      n.blocked += c.blocked;
    }
  };
  roots.forEach(roll);
  return roots;
}
