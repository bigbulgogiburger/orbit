// 목표(org/goals) - 5단계까지만 쌓이고, goalTree 는 하위 목표의 일감까지 합쳐 완료/전체/막힘을 센다(취소는 세지 않는다).
import assert from "node:assert/strict";
import test from "node:test";
import { one } from "../../src/core/db.ts";
import { createAgent } from "../../src/org/agents.ts";
import { type GoalProgress, createGoal, getGoal, goalTree, setGoalStatus } from "../../src/org/goals.ts";
import { createProject } from "../../src/org/projects.ts";
import { checkoutWork, createWork, finishCheckout, transitionWork } from "../../src/org/work.ts";
import { orgApp, throwsCode } from "./helpers.ts";

const goalCount = (app: ReturnType<typeof orgApp>): number => Number(one<{ n: number }>(app.db, "SELECT COUNT(*) AS n FROM goals")?.n);

test("createGoal: 5단계까지 쌓이고 6단계째는 CONFLICT - 거절된 목표는 남지 않는다", () => {
  const app = orgApp();
  let parent: string | undefined;
  const ids: string[] = [];
  for (let level = 1; level <= 5; level++) {
    const g = createGoal(app, { title: `${level}단계`, parentId: parent }, "x");
    ids.push(g.id);
    parent = g.id;
  }
  assert.equal(goalCount(app), 5);
  throwsCode(() => createGoal(app, { title: "6단계", parentId: parent }, "x"), "CONFLICT", "6단계");
  assert.equal(goalCount(app), 5);
  // 같은 깊이의 형제는 된다(깊이는 줄기마다 센다).
  assert.equal(createGoal(app, { title: "5단계 형제", parentId: ids[3] }, "x").parentId, ids[3]);
});

test("reject: 없는 상위 목표는 NOT_FOUND, 모양이 틀린 id 는 BAD_INPUT, 빈 제목은 BAD_INPUT", () => {
  const app = orgApp();
  throwsCode(() => createGoal(app, { title: "x", parentId: "goal-zz-00000000" }, "x"), "NOT_FOUND");
  throwsCode(() => createGoal(app, { title: "x", parentId: "../goal" }, "x"), "BAD_INPUT");
  throwsCode(() => createGoal(app, { title: "   " }, "x"), "BAD_INPUT");
  throwsCode(() => createGoal(app, { title: "a".repeat(121) }, "x"), "BAD_INPUT");
  assert.equal(goalCount(app), 0);
});

test("setGoalStatus: 있는 상태로만 - 없는 상태는 BAD_INPUT, 없는 목표는 NOT_FOUND", () => {
  const app = orgApp();
  const g = createGoal(app, { title: "g" }, "x");
  assert.equal(setGoalStatus(app, g.id, "done", "x").status, "done");
  throwsCode(() => setGoalStatus(app, g.id, "finished", "x"), "BAD_INPUT");
  throwsCode(() => setGoalStatus(app, "goal-zz-00000000", "done", "x"), "NOT_FOUND");
  assert.equal(getGoal(app, g.id).status, "done");
});

test("goalTree: 하위 목표의 이슈까지 합쳐 완료·전체·막힘을 세고, 취소된 이슈는 세지 않는다", () => {
  const app = orgApp();
  const P = createProject(app, { name: "P" }, "x").id;
  const agent = createAgent(app, { name: "builder", role: "builder", projectId: P }, "x").id;
  let runNo = 0;
  const work = (goalId: string, end: "todo" | "done" | "blocked" | "cancelled" | "in_progress" | "in_review"): void => {
    const w = createWork(app, { projectId: P, title: `${end}-${runNo}`, goalId }, "x");
    const runId = `run-t-${String(++runNo).padStart(8, "0")}`;
    if (end === "blocked" || end === "cancelled") transitionWork(app, w.id, end, "x");
    if (end === "in_progress" || end === "in_review" || end === "done") assert.ok(checkoutWork(app, w.id, runId, agent));
    if (end === "in_review" || end === "done") finishCheckout(app, w.id, runId, "in_review", "x");
    if (end === "done") transitionWork(app, w.id, "done", "x");
  };

  const root = createGoal(app, { title: "분기 목표" }, "x").id;
  const child = createGoal(app, { title: "하위", parentId: root }, "x").id;
  const grand = createGoal(app, { title: "하위의 하위", parentId: child }, "x").id;
  const other = createGoal(app, { title: "다른 목표" }, "x").id;
  createWork(app, { projectId: P, title: "목표 없는 이슈" }, "x");

  work(root, "todo");
  work(root, "done");
  work(root, "cancelled");
  work(child, "blocked");
  work(child, "done");
  work(child, "in_review");
  work(grand, "in_progress");
  work(grand, "done");
  work(grand, "cancelled");
  work(other, "blocked");

  const tree = goalTree(app);
  const byTitle = new Map<string, GoalProgress>();
  const walk = (ns: GoalProgress[]): void => {
    for (const n of ns) {
      byTitle.set(n.title, n);
      walk(n.children);
    }
  };
  walk(tree);
  const sum = (t: string): [number, number, number] => {
    const n = byTitle.get(t);
    assert.ok(n !== undefined, t);
    return [n.done, n.total, n.blocked];
  };
  assert.deepEqual(
    tree.map((n) => n.title),
    ["분기 목표", "다른 목표"],
  );
  assert.deepEqual(sum("하위의 하위"), [1, 2, 0], "in_progress·done (cancelled 제외)");
  assert.deepEqual(sum("하위"), [2, 5, 1], "자기 3 + 하위의 하위 2");
  assert.deepEqual(sum("분기 목표"), [3, 7, 1], "자기 2 + 하위 5");
  assert.deepEqual(sum("다른 목표"), [0, 1, 1]);
});

test("goalTree: 이슈가 없는 목표는 0/0/0 이고, 막힘이 풀리면 막힘 수도 줄어든다", () => {
  const app = orgApp();
  const P = createProject(app, { name: "P" }, "x").id;
  const g = createGoal(app, { title: "g" }, "x").id;
  assert.deepEqual(
    goalTree(app).map((n) => [n.done, n.total, n.blocked]),
    [[0, 0, 0]],
  );
  const w = createWork(app, { projectId: P, title: "w", goalId: g }, "x");
  transitionWork(app, w.id, "blocked", "x");
  assert.deepEqual(
    goalTree(app).map((n) => [n.done, n.total, n.blocked]),
    [[0, 1, 1]],
  );
  transitionWork(app, w.id, "todo", "x");
  assert.deepEqual(
    goalTree(app).map((n) => [n.done, n.total, n.blocked]),
    [[0, 1, 0]],
  );
});
