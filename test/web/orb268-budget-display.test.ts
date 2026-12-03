// ORB-268 - 예산·하트비트 표시: 원장 '두뇌 줄만' 거르기와 보류 표지(서버가 run 끝 상태로) · 상태 막대 색이 그라데이션에 덮이지 않음 ·
// 사건 표지 한국어 먼저 · 같은 범위 정책은 만들기 전에 알림 · 카드에서 경고%·멈춤 여부 고치기 · ESTOP 중 하트비트 머리 '모두 멈춤'.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { heldOf, listCosts } from "../../src/budget/ledger.ts";
import { createProject } from "../../src/org/projects.ts";
import { endRun, startRun } from "../../src/org/runs.ts";
import { HELD_LABEL, samePolicy } from "../../ui/src/lib/budget-view.ts";
import { SHARED_STATUS } from "../../ui/src/lib/labels.ts";
import { cleanup, memApp } from "./helpers.ts";

after(cleanup);
const ui = (p: string): string => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const zero = { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 };

test("ORB-268 원장: '모델 줄만'은 모델 없는 모니터링 읽기 줄을 빼고, 모델 부르기 전에 보류된 줄은 모두 멈춤·시작 전 보류로 표지", () => {
  const app = memApp();
  const p = createProject(app, { name: "원장" }, "test");
  const observe = startRun(app, { kind: "manual", projectId: p.id, refs: { observe: true, sourceId: "src-x", operation: "read", connection: "ssh" } });
  endRun(app, observe.id, { status: "succeeded", outcome: "observed", usage: zero, costStatus: "none" });
  const estop = startRun(app, { kind: "manual", projectId: p.id, brain: "codex" });
  endRun(app, estop.id, { status: "held", outcome: "ESTOP", error: "모두 멈춤", costStatus: "none" });
  const blocked = startRun(app, { kind: "delegate", projectId: p.id, brain: "codex" });
  endRun(app, blocked.id, { status: "held", outcome: "admission:BUDGET_HARD", error: "예산", costStatus: "none" });
  const real = startRun(app, { kind: "manual", projectId: p.id, brain: "codex" });
  endRun(app, real.id, { status: "succeeded", outcome: "completed", usage: { in: 3, out: 4, cacheRead: 0, cacheWrite: 0 }, costUsd: 0.01, costStatus: "estimated" });
  const range = { from: "2000-01-01T00:00:00.000Z", to: "9999-01-01T00:00:00.000Z" };
  const all = listCosts(app, range).events;
  assert.equal(all.length, 4, JSON.stringify(all.map((e) => e.runId)));
  const brain = listCosts(app, { ...range, brainOnly: true }).events;
  assert.deepEqual(new Set(brain.map((e) => e.runId)), new Set([estop.id, blocked.id, real.id]), "모델 줄만에 모니터링 읽기가 남았다");
  const by = new Map(all.map((e) => [e.runId, e.held]));
  assert.equal(by.get(estop.id), "estop");
  assert.equal(by.get(blocked.id), "blocked");
  assert.equal(by.get(real.id), null);
  assert.equal(by.get(observe.id), null, "모델 없는 모니터링 읽기를 보류로 표지했다");
  assert.equal(heldOf("none", "held", "admission:ESTOP"), "estop");
  assert.equal(heldOf("reported", "held", "ESTOP"), null, "비용이 있는 줄은 보류 표지가 아니다");
  assert.equal(heldOf("none", "succeeded", "ESTOP"), null);
  assert.equal(HELD_LABEL.estop, "모두 멈춤으로 보류");
  const api = readFileSync(new URL("../../src/web/api/budget.ts", import.meta.url), "utf8").replaceAll("\r\n", "\n");
  assert.match(api, /brainOnly: query\.get\("brainOnly"\) === "1",/);
  const b = ui("pages/budget.tsx");
  assert.match(b, /useState\(true\);\n {2}const q = useApi<\{ events: CostEvent\[\]; totals: Sum \}>\(`\/api\/costs\?limit=100\$\{brainOnly \? "&brainOnly=1" : ""\}`\);/, "기본이 '모델 줄만'이 아니다");
  assert.match(b, /description="이번 달 모델 실행과 모니터링 읽기의 기록이에요\./, "부제가 실제 줄(모니터링 읽기 포함)과 맞지 않는다");
  assert.match(b, /\{HELD_LABEL\[e\.held\]\}/);
});

test("ORB-268 막대: 멈춤·경고 상태 색이 채움 위에 보인다(단색 채움 + bg-none) · 빈 트랙은 카드 바탕과 구별 · 표지 글은 한국어 먼저", () => {
  const b = ui("pages/budget.tsx");
  const bar = b.slice(b.indexOf("function LimitBar"), b.indexOf("function PolicyCard"));
  assert.match(bar, /"h-1 bg-muted \[&_\[data-slot=progress-indicator\]\]:bg-ok \[&_\[data-slot=progress-indicator\]\]:bg-none"/);
  assert.match(bar, /\[&_\[data-slot=progress-indicator\]\]:bg-bad \[&_\[data-slot=progress-indicator\]\]:bg-none/);
  assert.match(bar, /\[&_\[data-slot=progress-indicator\]\]:bg-warn \[&_\[data-slot=progress-indicator\]\]:bg-none/);
  // 채움의 기본은 단색이다(공용 틀에서 그라데이션을 걷었다 - ORB-362). 상태 색(bg-ok·bg-bad·bg-warn)은 background-color 만 바꾸므로,
  // 기본 채움이 다시 그라데이션(background 단축 속성의 이미지)이 되면 상태 색이 가려진다 - 그 길을 막는다. bg-none 은 그때를 위한 안전줄로 남긴다.
  assert.match(ui("components/ui/progress.tsx"), /className="bg-primary /);
  assert.match(ui("index.css"), /@utility bg-brand \{ background: var\(--primary\); \}/);
  assert.doesNotMatch(ui("index.css"), /--grad-brand/);
  assert.match(b, /hard: \{ sym: "■", text: "멈춤", tone: "bad" \},\n {2}soft: \{ sym: "▲", text: "경고", tone: "warn" \},/);
  assert.match(b, /경고 비율 \{p\.softPct\}%/);
  assert.match(b, /경고 알림\(%\)/);
  assert.doesNotMatch(b, /soft 알림\(%\)|title=\{`soft /);
});

test("ORB-268 정책: 같은 범위·지표·창이면 만들기 전에 알리고 만들기를 잠근다 · 카드에서 경고%·멈춤 여부를 고친다(멈춘 동안은 멈춤 여부 잠금)", () => {
  const ps = [
    { id: "b-global", scope: "global", scopeId: null, metric: "runs", window: "day" },
    { id: "b-agent", scope: "agent", scopeId: "agt-1", metric: "runs", window: "day" },
  ];
  assert.equal(samePolicy(ps, { scope: "global", scopeId: "", metric: "runs", window: "day" }), "b-global");
  assert.equal(samePolicy(ps, { scope: "global", scopeId: "", metric: "runs", window: "month" }), null);
  assert.equal(samePolicy(ps, { scope: "agent", scopeId: "agt-1", metric: "runs", window: "day" }), "b-agent");
  assert.equal(samePolicy(ps, { scope: "agent", scopeId: "", metric: "runs", window: "day" }), null, "대상을 안 골랐는데 같다고 했다");
  assert.equal(samePolicy(ps, { scope: "project", scopeId: "agt-1", metric: "runs", window: "day" }), null, "범위가 다른데 같다고 했다");
  const b = ui("pages/budget.tsx");
  assert.match(b, /disabled=\{!ready \|\| dup !== null\}/);
  assert.match(b, /onClick=\{\(\) => focusPolicy\(dup\)\}/);
  // 정책 줄은 details 가 아니라 펼치기 버튼(O3a-10) - 「그 정책 고치기」는 그 줄을 찾아 접혀 있으면 그 버튼으로 펼친다
  assert.match(b, /<div id=\{`policy-\$\{p\.id\}`\}/);
  assert.match(b, /function focusPolicy[\s\S]{0,300}button\[aria-controls="policy-\$\{id\}-detail"\]\[aria-expanded="false"\]`\)\?\.click\(\)/);
  assert.match(b, /\{canEdit && creating && <NewPolicy reload=\{q\.reload\} policies=\{o\.policies\} \/>\}/);
  const card = b.slice(b.indexOf("function PolicyCard"), b.indexOf("function NewPolicy"));
  assert.match(card, /api\("PATCH", `\/api\/budgets\/\$\{enc\(f\.id\)\}`, \{ version: f\.version, softPct: f\.softPct, \.\.\.\(f\.hardStop !== p\.hardStop \? \{ hardStop: f\.hardStop \} : \{\}\) \}\)/);
  assert.match(card, /<Checkbox checked=\{hardStop\} disabled=\{hard\}/, "멈춘 동안 멈춤 여부를 바꿀 수 있게 열었다(서버가 거절한다)");
});

test("ORB-268 하트비트: 모두 멈춤(ESTOP) 중이면 머리 표지가 '쉬는 중'이 아니라 '■ 모두 멈춤'", () => {
  const h = ui("pages/heartbeat.tsx");
  // ORB-510 R10: 띠는 공용 상태 표(TICK_STATE)로 - 멈춤이면 'stopped' = 막힘(■ · bad)에 글 '모두 멈춤', 쉬는 중은 따로(idle)
  assert.match(h, /<StatusStrip state=\{o\.estop\.on \? "stopped" : o\.tick\.running \? "running" : "idle"\} table=\{TICK_STATE\}/);
  assert.match(h, /const TICK_STATE = \{ idle: SHARED_STATUS\.idle, running: SHARED_STATUS\.running, stopped: \{ \.\.\.SHARED_STATUS\.blocked, text: "모두 멈춤" \} \};/);
  assert.deepEqual([SHARED_STATUS.blocked.sym, SHARED_STATUS.blocked.tone, SHARED_STATUS.idle.text], ["■", "bad", "쉬는 중"]);
});
