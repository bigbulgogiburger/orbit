import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test, { after } from "node:test";
import { saveBrain } from "../../src/brains/index.ts";
import { createBudget } from "../../src/budget/budget.ts";
import { endRun, getRun, startRun } from "../../src/org/runs.ts";
import { checkoutWork, finishCheckout } from "../../src/org/work.ts";
import { OBSERVE_DECISION_TEXT } from "../../ui/src/lib/card-text.ts";
import { activityRender } from "../helpers/activity-render.ts";
import { world, cleanup as cleanupDelegate } from "../delegate/helpers.ts";
import { cleanup, client, login, serve } from "./helpers.ts";

after(async () => { await cleanup(); cleanupDelegate(); });

test("R25 실제 POST는 모델이 멈추기 전에 실행 ID를 돌려줘요", async () => {
  const w = world({ brain: "orb512-hang", env: { ...process.env, ORBIT_DEV: "1" } });
  saveBrain(w.app, { name: "orb512-hang", kind: "fake", permission: "workspace-write", timeoutSec: 30, inactivitySec: 30, options: { scenario: "hang" } }, "test");
  createBudget(w.app, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
  const ws = await serve(w.app);
  const api = client(ws, await login(w.app, ws, w.owner.id));
  const started = await api.post(`/api/work/${w.work.id}/delegate`, { version: w.work.version });
  assert.equal(started.status, 200, started.text);
  const { runId, status } = started.json as { runId: string; status: string };
  assert.equal(status, "running", started.text);
  assert.equal(getRun(w.app, runId).status, "running", "POST가 모델 종료까지 기다렸어요");
  assert.equal((await api.post(`/api/runs/${runId}/cancel`, {})).status, 200);
});

test("R22 위임 기록 API는 실제 점유 중인 진단 실행 ID만 돌려줘요", async () => {
  const w = world();
  const ws = await serve(w.app);
  const api = client(ws, await login(w.app, ws, w.owner.id));
  const readDiagnosis = async () => {
    const response = await api.get(`/api/work/${w.work.id}/runs`);
    assert.equal(response.status, 200, response.text);
    return (response.json as { diagnosisRunId?: string | null }).diagnosisRunId;
  };
  const diagnostic = startRun(w.app, { kind: "manual", workItemId: w.work.id, projectId: w.project.id, refs: { observe: true, operation: "diagnosis" } });
  assert.equal(await readDiagnosis(), null, "점유하지 않은 진단 실행은 위임을 막지 않아요");
  assert.ok(checkoutWork(w.app, w.work.id, diagnostic.id, w.agent.id));
  assert.equal(await readDiagnosis(), diagnostic.id);
  finishCheckout(w.app, w.work.id, diagnostic.id, "todo", "test");
  endRun(w.app, diagnostic.id, { status: "succeeded", outcome: "diagnosed" });
  assert.equal(await readDiagnosis(), null);
});

const read = (path: string) => readFileSync(new URL(`../../ui/src/${path}`, import.meta.url), "utf8");
const now = Date.parse("2026-12-02T12:00:00.000Z");
const at = "2026-12-02T11:30:00.000Z";
const hash = "a".repeat(40);
const agent = { id: "agent", name: "담당", status: "active", projectId: "p", role: "lead", brain: "fake" };
const project = { id: "p", name: "상점", repos: [{ rootCommit: hash, name: "저장소" }] };
const work = { id: "w", projectId: "p", projectName: "상점", title: "이슈", status: "todo", kind: "incident", priority: "P2", version: 3,
  externalRef: "observe:test", source: "local", assigneeAgentId: agent.id, checkoutRunId: null, createdBy: "observe", labels: [] };
const view = { runs: [], startCards: [], queue: [] };
const incident = { incident: { count: 1, firstAt: at, lastAt: at, snippet: "test", routeReason: "담당" }, estop: false, sources: [], diagnoses: [], actions: [], executions: [] };
const req = createRequire(new URL("../../ui/package.json", import.meta.url));
const react = req("react");
const jsx = req("react/jsx-runtime");

type Action = { busyLabel?: string; confirmLabel?: string; freeze?: () => unknown; onAct: (value?: unknown) => unknown; after?: (value: unknown) => void; disabled?: boolean; disabledReason?: string };

function screen() {
  const reads: Record<string, unknown> = { "/api/work/w": work, "/api/work/w/runs": view, "/api/observe/work/w": incident };
  const actions: Action[] = [];
  const states: unknown[] = [];
  let cursor = 0;
  let stateful = false;
  let response: unknown = { runId: "run-new", status: "running", hold: null };
  const calls: string[] = [];
  const render = activityRender(now, {
    source: `${read("pages/work.tsx")}\nexport { DelegateRuns };\nexport { ObservationNote } from "@/pages/observe";\nexport { TooltipProvider } from "@/components/ui/tooltip";`,
    wrapper: "TooltipProvider",
    mocks: {
      react: { ...react, useState(initial: unknown) {
        if (!stateful || cursor >= 4) return react.useState(initial);
        const index = cursor++;
        if (index === states.length) states.push(typeof initial === "function" ? initial() : initial);
        return [states[index], (update: unknown) => { states[index] = typeof update === "function" ? update(states[index]) : update; }];
      } },
      "react/jsx-runtime": { ...jsx,
        jsx(type: unknown, props: Action, key?: string) { if (typeof props.onAct === "function") actions.push(props); return jsx.jsx(type, props, key); },
        jsxs(type: unknown, props: Action, key?: string) { if (typeof props.onAct === "function") actions.push(props); return jsx.jsxs(type, props, key); },
      },
      "@/hooks/use-activity": { useActivity: () => ({ runs: [], connected: false }), useActivityClock: (fn: (time: number) => unknown) => fn(now) },
      "@/hooks/use-api": { useNow: () => now, useApi: (path: string) => ({ data: reads[path], reload() {} }) },
      "@/hooks/use-directory": { useDir: () => ({ agents: [agent], work: [], ready: true, projects: [project], myRoles: {}, projectOf: () => project, leadOf: () => agent, agentOf: () => agent, moodOf: () => "idle" }) },
      "@/hooks/use-permit": { usePermit: () => ({ why: () => null, estop: {}, person: null }) },
      "@/components/deploy": { DeployPanel: () => null },
      "@/lib/api": { ApiError: class extends Error {}, enc: encodeURIComponent, async post(path: string) { calls.push(path); return response; } },
      "@/lib/store": { useStore: () => null, sessionStore: {}, bumpChange() {} },
    },
  });
  return { reads, actions, calls, setResponse(value: unknown) { response = value; },
    draw(name = "WorkItemPage", props: object = { id: "w" }) {
      actions.length = 0;
      cursor = 0;
      stateful = name === "WorkItemPage";
      return render(name, props).replaceAll("<!-- -->", "");
    },
  };
}

test("R22 진단 중이면 위임을 막고, 끝났거나 다른 실행이면 진단 안내가 없어요", () => {
  const s = screen();
  s.reads["/api/work/w"] = { ...work, status: "in_progress", checkoutRunId: "diag" };
  const advice = "진단 중이에요. 끝나면 위임할 수 있어요.";
  for (const [diagnosisRunId, show] of [["diag", true], [null, false], ["other", false]] as const) {
    s.reads["/api/work/w/runs"] = { ...view, diagnosisRunId };
    s.draw();
    const button = s.actions.find(a => a.busyLabel === "위임 요청 중…");
    assert.equal(button?.disabled, true);
    assert.equal(button?.disabledReason === advice, show);
  }
});

test("R23 행동 카드가 있을 때만 선택지 안내가 보여요", () => {
  const s = screen();
  const draw = () => s.draw("ObservationNote", { workId: "w", projectId: "p" });
  assert.ok(!draw().includes(OBSERVE_DECISION_TEXT));
  s.reads["/api/observe/work/w"] = { ...incident, actions: [{ sourceId: "s", name: "상태 보기" }] };
  assert.ok(draw().includes(OBSERVE_DECISION_TEXT));
});

const finished = { id: "result", kind: "delegate", status: "succeeded", outcome: "candidate", startedAt: at, endedAt: at,
  refs: { repoRoot: hash, commit: "b".repeat(40), base: "c".repeat(40), cardIds: ["card-result"] } };

test("R24 직전 완료와 결정 카드 링크가 접힘 바깥에 한 번만 보여요", () => {
  const s = screen();
  const draw = (runs: unknown[]) => s.draw("DelegateRuns", { w: work, v: { ...view, runs }, reload() {}, stopWhy: null });
  assert.doesNotMatch(draw([]), /card-result|방금 끝난 위임/);
  const html = draw([{ ...finished, id: "older", endedAt: "2026-12-02T11:00:00.000Z", refs: {} }, finished]);
  const [visible, folded] = html.split('<details id="work-delegate-runs">');
  assert.match(visible ?? "", /card-result/);
  assert.match(visible ?? "", /바뀐 내용 보고 결정하기/);
  assert.doesNotMatch(visible ?? "", /older/);
  assert.doesNotMatch(folded ?? "", /card-result/);
  assert.match(folded ?? "", /older/);
});

test("R21 진단 만료 이유는 한 번만 보이고 일반 만료는 이 안내를 띄우지 않아요", () => {
  const s = screen();
  const reason = "진단하는 동안 이슈가 진행 중이 되어 이 카드를 닫았어요. 진단이 끝나면 다시 물어요.";
  const card = { id: "a", status: "expired", expiredReason: reason };
  const draw = (startCards: unknown[]) => s.draw("DelegateRuns", { w: work, v: { ...view, startCards }, reload() {}, stopWhy: null });
  assert.equal(draw([card, { ...card, id: "b" }]).split(reason).length - 1, 1);
  assert.ok(!draw([{ ...card, expiredReason: "deadline" }]).includes(reason));
});

test("R25 응답 직후 오래된 GET/SSE 상태에서도 실행 줄과 멈추기가 나와요", async () => {
  const s = screen();
  assert.doesNotMatch(s.draw(), /실행 중/);
  const delegate = s.actions.find(a => a.busyLabel === "위임 요청 중…");
  assert.ok(delegate?.after);
  delegate.after(await delegate.onAct(delegate.freeze!()));
  const immediate = s.draw();
  assert.match(immediate, /실행 중/);
  assert.doesNotMatch(immediate, /담당에게 위임<\/button>/);
  const stop = s.actions.find(a => a.confirmLabel === "멈추기");
  assert.ok(stop?.after);
  assert.equal(stop.disabled, false);
  s.setResponse({ settled: true, run: { status: "cancelled" } });
  stop.after(await stop.onAct(stop.freeze!()));
  assert.deepEqual(s.calls, ["/api/work/w/delegate", "/api/runs/run-new/cancel"]);
  assert.doesNotMatch(s.draw(), /실행 중/);
});

test("R25 보류 응답이나 이미 끝난 실행에는 멈추기가 없어요", async () => {
  const s = screen();
  const start = async () => {
    s.draw();
    const delegate = s.actions.find(a => a.busyLabel === "위임 요청 중…");
    assert.ok(delegate?.after);
    delegate.after(await delegate.onAct(delegate.freeze!()));
  };
  s.setResponse({ runId: "run-held", status: "held", hold: "보류" });
  await start();
  assert.doesNotMatch(s.draw(), /실행 중|멈추기/);
  s.setResponse({ runId: "run-new", status: "running", hold: null });
  await start();
  s.reads["/api/work/w/runs"] = { ...view, runs: [{ ...finished, id: "run-new" }] };
  assert.doesNotMatch(s.draw(), /실행 중|멈추기/);
  s.reads["/api/work/w/runs"] = view;
  assert.doesNotMatch(s.draw(), /실행 중|멈추기/, "종료된 실행이 최근 기록에서 빠져도 되살아나지 않아요");
});
