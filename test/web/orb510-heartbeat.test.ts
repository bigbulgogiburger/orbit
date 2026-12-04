import assert from "node:assert/strict";
import test from "node:test";
import { activityRender } from "../helpers/activity-render.ts";
import { src } from "./home-render.ts";
import { pickedBy, wakeLine, wakeWho } from "../../ui/src/lib/pickup.ts";
import { SHARED_STATUS, STATE, type StateMeta } from "../../ui/src/lib/labels.ts";

const now = Date.parse("2026-12-03T00:00:00Z");
const project = {
  id: "p", name: "프로젝트", lead: { id: "a", name: "테스트 담당" }, repos: 0, watchBranches: [] as string[],
  currentRun: null, strikes: 0, cooldownUntil: null, lastWakeAt: null, dockerEngine: true,
  unattended: { ok: true, isolated: true, allowLocal: false, reason: "" },
};
const routine = { id: "r", projectId: "p", enabled: false, kind: "docs", schedule: "weekly", lastResult: null };
const wake = { id: "w", work: "watch", source: "change", trigger: "auto", status: "done", outcome: "PASS", error: null, reason: "새 변경을 확인해요", coalesced: 0, at: new Date(now).toISOString(), projectId: null, agentId: null, runId: null };
let overview = { estop: { on: false, broken: false, at: null }, tick: { running: false, intervalSec: null, nextAt: null }, projects: [project], wakes: [wake] };
const render = activityRender(now, {
  source: src("pages/heartbeat.tsx") + '\nexport { WakeRow };\nexport { TooltipProvider } from "./src/components/ui/tooltip.tsx";',
  wrapper: "TooltipProvider",
  mocks: {
    "@/hooks/use-api": { useApi: (p: string) => ({ data: p === "/api/heartbeat" ? overview : { routines: [routine] }, reload() {} }), useNow: () => now },
    "@/hooks/use-activity": { useActivity: () => ({ connected: true, runs: [] }) },
    "@/hooks/use-directory": { useDir: () => ({ ready: true, projects: [project], projectOf: () => project, agentOf: () => project.lead, moodOf: () => "idle",
      // ORB-537-9: 시작 카드 깨움은 그 카드(같은 이슈 · 같은 판)가 열린 목록에 있을 때만 결정 대기
      approvals: [{ id: "apr-1", kind: "delegate-start", subjectKey: "wi1", status: "open", payload: { workVersion: 3 } }],
      countReady: { attention: true, approvals: true, work: true, agents: true } }) },
    "@/hooks/use-permit": { usePermit: () => ({ projectsFor: () => [project], why: () => null }) },
    "@/lib/store": { useStore: () => ({ person: { role: "owner" } }) },
  },
});

const badge = ({ sym, text }: StateMeta) => new RegExp(`${sym.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}</span>.*?${text}`);

test("R10 heartbeat shares the idle, running, success, held and off badges", () => {
  const idle = render("HeartbeatPage", {});
  assert.deepEqual(STATE.succeeded, { sym: "✓", text: "성공", tone: "ok" });
  for (const status of [SHARED_STATUS.idle, STATE.succeeded!, SHARED_STATUS.disabled]) assert.match(idle, badge(status));
  overview = { ...overview, tick: { ...overview.tick, running: true } };
  const running = render("HeartbeatPage", {});
  overview = { ...overview, tick: { ...overview.tick, running: false } };
  assert.match(running, badge(SHARED_STATUS.running));
  assert.doesNotMatch(running, badge(SHARED_STATUS.idle));
  const held = render("WakeRow", { w: { ...wake, outcome: "held" } });
  assert.match(held, badge(SHARED_STATUS.held));
  assert.doesNotMatch(held, badge(SHARED_STATUS.done));
  assert.doesNotMatch(held, badge(STATE.succeeded!));
  assert.match(render("WakeRow", { w: { ...wake, status: "failed", outcome: null } }), badge(SHARED_STATUS.failed));
});

test("fix1 위임 실행을 만들지 않고 거절을 확인한 깨움은 건너뜀으로 보여요", () => {
  const html = render("WakeRow", { w: { ...wake, work: "pickup", outcome: "declined", runId: null } });
  assert.match(html, /같은 시작 카드가 보류되거나 거절돼 다시 묻지 않았어요/);
  assert.doesNotMatch(html, badge(STATE.succeeded!));
  assert.match(html, /↷<\/span>.*?건너뜀/);
});

test("fix3 시작 카드를 낸 깨움은 결정 대기로 보여요", () => {
  const html = render("WakeRow", { w: { ...wake, work: "pickup", outcome: "proposed", runId: null, target: { workItemId: "wi1", workVersion: 3 } } });
  assert.match(html, /시작 카드를 냈어요 - 결정을 기다려요/);
  assert.match(html, badge(SHARED_STATUS.open));
  assert.doesNotMatch(html, badge(STATE.succeeded!));
});

test("fix3 적용된 카드의 실행을 기다리는 깨움은 시작 대기로 보여요", () => {
  const html = render("WakeRow", { w: { ...wake, work: "pickup", outcome: "queued", runId: null } });
  assert.match(html, /시작 카드가 이미 적용돼 시작을 기다려요/);
  assert.match(html, /◌<\/span>시작 대기<\/span>/);
  assert.doesNotMatch(html, badge(STATE.succeeded!));
});

test("fix3 완료된 이슈 가져오기는 위임 실행이 있으면 성공이고 실행이 없으면 건너뜀이에요", () => {
  const picked = { ...wake, work: "pickup" };
  const started = render("WakeRow", { w: { ...picked, outcome: "started", runId: "run-delegated" } });
  assert.match(started, /위임을 시작했어요/);
  assert.match(started, badge(STATE.succeeded!));
  const noRun = render("WakeRow", { w: { ...picked, outcome: null, runId: null } });
  assert.match(noRun, /↷<\/span>건너뜀<\/span>/);
  assert.doesNotMatch(noRun, badge(STATE.succeeded!));
});

test("R6 the wake shows diagnosis and check results as text and keeps the tokens in code hints", () => {
  for (const [outcome, label] of [["diagnosed", "장애 진단을 마쳤어요"], ["PASS", "검사를 통과했어요"]] as const) {
    const html = render("WakeRow", { w: { ...wake, reason: outcome, outcome } });
    assert.match(html, new RegExp(label));
    assert.equal((html.match(new RegExp(`>${outcome}<`, "g")) ?? []).length, 1);
    assert.match(html, new RegExp(`<span[^>]*class="[^"]*font-mono[^"]*">${outcome}</span>`));
    assert.doesNotMatch(html, new RegExp(` · ${outcome}`));
  }
  assert.doesNotMatch(render("WakeRow", { w: { ...wake, status: "claimed" } }), /검사를 통과했어요|>PASS</);
});

test("R11 pickup uses the approved vocabulary and keeps the decision pending", () => {
  const who = wakeWho({ source: "timer", work: "pickup", trigger: "auto" });
  assert.match(`${who.source} ${who.work}`, /가져오기/);
  assert.doesNotMatch(`${who.source} ${who.work}`, /집기/);
  assert.equal(pickedBy([{ id: "approval-1", status: "open", payload: { agentId: "a" } }])?.text, "시작 카드 결정 대기");
  assert.equal(pickedBy([{ id: "approval-1", status: "rejected", payload: { agentId: "a" } }]), null);
  assert.match(wakeLine({ ...wake, work: "pickup", outcome: "declined" }).text ?? "", /보류되거나 거절돼/);
});

test("R12 and R17 the header uses the main button size and the assignee line exposes its full text", () => {
  const html = render("HeartbeatPage", {});
  assert.match(html, /<button[^>]*data-variant="default"[^>]*data-size="default"[^>]*>[\s\S]*?점검 추가<\/button>/);
  assert.match(html, /title="테스트 담당 · 실행 중인 일 없음 · 저장소 없음 · 지켜볼 branch 없음"/);
  assert.doesNotMatch(html, /title="undefined"/);
  const branch = `feature/${"very-long-token".repeat(12)}`;
  overview = { ...overview, projects: [{ ...project, repos: 1, watchBranches: [branch] }] };
  const long = render("HeartbeatPage", {});
  overview = { ...overview, projects: [project] };
  const meta = long.match(/<span title="테스트 담당 · 실행 중인 일 없음 · 저장소 1개 · 지켜보는 branch [^"]+"[^>]*><span[^>]*>/)?.[0] ?? "";
  assert.ok(meta.includes(branch));
  assert.match(meta, /flex-wrap.*overflow-wrap:anywhere/);
  assert.doesNotMatch(meta, /truncate/);
});
