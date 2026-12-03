import assert from "node:assert/strict";
import test from "node:test";
import { activityRender } from "../helpers/activity-render.ts";
import { src } from "./home-render.ts";
import { pickedBy, wakeLine, wakeWho } from "../../ui/src/lib/pickup.ts";
import { SHARED_STATUS } from "../../ui/src/lib/labels.ts";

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
    "@/hooks/use-directory": { useDir: () => ({ ready: true, projects: [project], projectOf: () => project, agentOf: () => project.lead, moodOf: () => "idle" }) },
    "@/hooks/use-permit": { usePermit: () => ({ projectsFor: () => [project], why: () => null }) },
    "@/lib/store": { useStore: () => ({ person: { role: "owner" } }) },
  },
});

const badge = (key: keyof typeof SHARED_STATUS) => new RegExp(`${SHARED_STATUS[key].sym.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}</span>.*?${SHARED_STATUS[key].text}`);

test("R10 heartbeat shares the idle, running, complete, held and off badges", () => {
  const idle = render("HeartbeatPage", {});
  for (const key of ["idle", "done", "disabled"] as const) assert.match(idle, badge(key));
  overview = { ...overview, tick: { ...overview.tick, running: true } };
  const running = render("HeartbeatPage", {});
  overview = { ...overview, tick: { ...overview.tick, running: false } };
  assert.match(running, badge("running"));
  assert.doesNotMatch(running, badge("idle"));
  const held = render("WakeRow", { w: { ...wake, outcome: "held" } });
  assert.match(held, badge("held"));
  assert.doesNotMatch(held, badge("done"));
  assert.match(render("WakeRow", { w: { ...wake, status: "failed", outcome: null } }), badge("failed"));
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
