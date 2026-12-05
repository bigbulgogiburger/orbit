import assert from "node:assert/strict";
import test from "node:test";
import type { ActivityRun } from "../../ui/src/lib/activity.ts";
import { isEffective } from "../../ui/src/lib/decision.ts";
import { SHARED_STATUS } from "../../ui/src/lib/labels.ts";
import { att, chips, decisionLinks, decisionRows, headline, home, liveHtml, src, subtitle, textOf } from "./home-render.ts";

const now = Date.now();
const at = (seconds: number) => new Date(now + seconds * 1000).toISOString();
const running = (id: string, patch: Partial<ActivityRun> = {}): ActivityRun => ({
  id, agent: { id, name: `agent-${id}`, role: null, look: null },
  project: { id: "p", name: "shop-api" }, issue: { id, title: `주문 이슈 ${id}` },
  kind: "delegate", status: "running", stage: "brain", startedAt: at(-245),
  stageStartedAt: at(-245), lastProgressAt: at(-8), endedAt: null, waitingForHuman: false,
  activities: [{ at: at(-8), kind: "read", target: "orders.ts" }], ...patch,
});
const decision = att("decide", "#/approvals/c1", "정할 카드");
const blocked = att("blocked", "#/work/w1", "막힌 이슈");
const attention = (items: unknown[], running = 0) => ({ items, summary: { running } });

test("S6 R1: home puts three activity rows above the queue and setup, with who, issue, stage, time and last movement", () => {
  const runs = [running("one"), running("two", { stage: "check" }), running("three", { stage: "review" })];
  const nodes = home({ activity: { runs, connected: true } });
  const band = nodes.findIndex(n => n.type === "LiveBand");
  assert.ok(band >= 0 && band < nodes.findIndex(n => n.props.id === "wait-title"));
  assert.ok(band < nodes.findIndex(n => n.type === "SetupDone"));
  const rows = liveHtml(now, nodes[band]!).match(/<a[^>]+run-line--band.*?<\/a>/g) ?? [];
  assert.equal(rows.length, 3);
  for (const [i, id] of ["one", "two", "three"].entries()) {
    for (const expected of [
      `#/work/${id}`, `agent-${id}`, `주문 이슈 ${id}`, "shop-api",
      ["변경을 만드는 중", "검사하는 중", "AI 리뷰 중"][i]!, "4분째",
      i === 1 ? "Orbit 이 이 PC 에서 돌리는 단계예요" : "orders.ts",
    ]) assert.ok(rows[i]!.includes(expected), expected);
  }
});

test("S6 R2: failure, missing signal, long silence and SSE disconnect do not claim motion", () => {
  const rows = [running("missing", { lastProgressAt: null }), running("quiet", { lastProgressAt: at(-180) })];
  const band = (input: Parameters<typeof home>[0]) => {
    const node = home(input).find(n => n.type === "LiveBand");
    assert.ok(node);
    return liveHtml(now, node);
  };
  const unknown = band({ activity: { runs: rows, connected: true } });
  assert.match(unknown, /확인 못 함/);
  assert.match(unknown, /3분째 조용해요/);
  assert.match(unknown, /아직 실행 중/);
  const failed = band({ activity: { runs: [], connected: false, error: new Error("secret fixture") } });
  assert.match(failed, /활동을 확인하지 못했어요/);
  assert.doesNotMatch(failed, /없어요|secret fixture/);
  const off = band({ activity: { runs: [running("one")], connected: false, disconnected: true } });
  assert.match(off, /실시간 끊김/);
  for (const html of [unknown, failed, off]) assert.doesNotMatch(html, /data-mood="working"|움직이는 중/);
  assert.match(band({}), /지금 일하는 에이전트가 없어요/);
});

test("S8 home classifies a model failure from the matching execution and labels the issue link", () => {
  const failed = running("failed", { status: "held", stage: "done", endedAt: at(-1) });
  const held = running("held", { status: "held", stage: "done", endedAt: at(-2) });
  const unknown = running("unknown", { status: "failed", stage: "done", endedAt: at(-3) });
  const stopping = running("stopping", { status: "held", stage: "done", endedAt: at(-4) });
  const sandboxNote = " - worktree 는 보안 샌드박스가 아니에요 - 모델은 내 OS 계정 권한으로 돌아요";
  const records = [
    { id: "stopping", outcome: "brain:failed", summary: "모델이 끝났는지(자식 프로세스가 멈췄는지) 확인하지 못했어요" + sandboxNote },
    { id: "failed", outcome: "brain:failed", summary: "모델이 일을 마치지 못했어요(failed)" + sandboxNote },
    { id: "unknown", outcome: "fixture-raw-secret", summary: null },
    { id: "held", outcome: "admission:BUDGET_HARD", summary: null },
  ].map(record => ({ ...record, kind: "delegate", status: record.id === "unknown" ? "failed" : "held", refs: {}, startedAt: at(-8) }));
  const band = home({ runs: records, activity: { runs: [failed, held, unknown, stopping], connected: true } }).find(n => n.type === "LiveBand")!;
  const rows = liveHtml(now, band).match(/<a[^>]+run-line--band.*?<\/a>/g) ?? [];
  assert.equal(rows.length, 4);
  // #536-1 · #536-2: 상태 이름 · 기호는 실행 기록 표(✕ 실패 · ◇ 보류)로 오른쪽 표지 한 곳에만 - 가운데 단계 칸의 같은 말(옛 '실패했어요' 앞머리)은 없다
  // 모델 실패로 보류된 실행은 실행 기록(runBadge = held)처럼 ◇ 보류 - 이유 문장은 모델 실패 그대로(ORB-536-1, Codex r1)
  assert.match(rows[0]!, /모델이 일을 마치지 못했어요.*이슈 보기.*◇ <\/span>보류</);
  assert.doesNotMatch(rows[0]!, /✕|brain:failed|실패했어요/);
  assert.match(rows[1]!, /예산 한도에 닿아.*이슈 보기.*◇ <\/span>보류</);
  assert.match(rows[2]!, /실패 이유를 확인 못 했어요/);
  assert.doesNotMatch(rows[2]!, /fixture-raw-secret/);
  assert.match(rows[3]!, /모델 실행이 끝났는지 확인하지 못했어요.*◇ <\/span>보류</);
  assert.doesNotMatch(rows[3]!, /✕|실패/);
});

test("S8 compact activity keeps the filename, project chip and disconnected label readable", () => {
  const css = src("index.css");
  assert.match(css, /\.rl-verb\s*\{[^}]*min-width:\s*0/);
  assert.match(css, /\.rl-project-inline\s*\{[^}]*white-space:\s*nowrap/);
  assert.match(src("components/issue-activity.css"), /\.al-text\s*\{[^}]*flex-wrap:\s*wrap/);
  assert.match(src("components/topbar.tsx"), /on \? "hidden sm:inline" : undefined/);
  assert.match(src("pages/runs.tsx"), /live\?\.project\?\.name[^\n]*rl-project/);
});

test("S8 organization labels enabled agents and heartbeat links to active delegations", () => {
  assert.match(src("pages/org.tsx"), /active:\s*SHARED_STATUS\.enabled/);
  assert.deepEqual(SHARED_STATUS.enabled, { sym: "●", text: "켜짐", tone: "ok" });
  assert.match(src("pages/heartbeat.tsx"), /status === "running" && run.kind === "delegate"/);
  assert.match(src("pages/heartbeat.tsx"), /href="#\/"[^>]*>지금 · 방금 끝난 일/);
  assert.match(src("pages/org.tsx"), /if \(\(!q.data \|\| unavailable\) && q.error\)/);
  assert.match(src("pages/heartbeat.tsx"), /if \(!q.data\) return q.error \?/);
  assert.match(src("pages/heartbeat.tsx"), /!routines \? \(rq.error \?/);
});

test("S6 header, three chip counts, and feed links use the displayed queue and the activity API", () => {
  const render = (items: unknown[], runs: ActivityRun[] = []) => home({ dir: { attention: attention(items, runs.length) }, activity: { runs, connected: true } });
  const n = render([decision, blocked], [running("one")]);
  assert.equal(headline(n), "결정 1건이 기다려요");
  assert.equal(subtitle(n), "에이전트 1명이 일하는 중이에요. 막혔거나 확인할 일이 1건 있어요.");
  assert.equal(headline(render([blocked])), "막힌 일이 1건 있어요");
  assert.equal(subtitle(render([blocked])), "지금 일하는 에이전트는 없어요. 막혔거나 확인할 일이 1건 있어요.");
  assert.equal(headline(render([])), "지금 정할 일이 없어요");
  assert.equal(subtitle(render([], [running("one")])), "에이전트 1명이 일하는 중이에요.");
  assert.deepEqual(chips(n).map(c => [c.props.href, c.props["aria-pressed"], textOf(c)]), [
    ["#/?feed=decide", false, "◆ 결정 1"], ["#/?feed=alert", false, "■ 막힘·확인 1"], ["#/?feed=run", false, "▶ 일하는 중 1"],
  ]);
  let filter = "run";
  const selected = chips(home({ feed: filter, setFeed: f => { filter = f; } })).find(c => c.props["aria-pressed"]);
  assert.equal(selected?.props.href, "#/");
  selected?.props.onClick({ button: 0, preventDefault() {} });
  assert.equal(filter, "all");
  assert.match(src("pages/home.tsx"), /useQueryState\("feed", "all"\)/);
});

test("S6 moves all six counts to chips, queue headers, and the activity band", () => {
  const items = [decision, ...Array.from({ length: 2 }, (_, i) => att("apply", `#/approvals/apply-${i}`, "접수 카드")),
    ...Array.from({ length: 3 }, () => blocked), ...Array.from({ length: 4 }, () => att("gap", "#/projects/p/repos/root", "미확인 항목")),
    ...Array.from({ length: 5 }, () => att("alert", "#/runs", "실행 경고"))];
  const runs = Array.from({ length: 6 }, (_, i) => running(`${i}`, { agent: { id: "agent", name: "backend-dev", look: null, role: null } }));
  const nodes = home({ dir: { attention: attention(items) }, activity: { runs, connected: true } });
  assert.deepEqual(chips(nodes).map(textOf), ["◆ 결정 3", "■ 막힘·확인 12", "▶ 일하는 중 1"]);
  assert.equal(nodes.some(n => n.type === "StateBadge" && n.props.text === "결정 대기 1"), true);
  assert.equal(nodes.some(n => n.type === "StateBadge" && n.props.text === "적용 대기 2"), true);
  assert.match(textOf(nodes.find(n => n.type === "ListGroup" && n.props.title === "막힘·확인 필요")?.props.action), /막힘 3 · 미확인 4 · 경고 5/);
  assert.match(liveHtml(now, nodes.find(n => n.type === "LiveBand")!), /class="lb-count">실행 중 6<\/span>/);
});

test("S6 decision rows are links for viewers and distinguish receipt from effective approval", () => {
  const last = { state: "ANSWERED", applied: false, fresh: true, answer: "approve", identityVerified: true } as const;
  const open = { ...decision, href: "#/projects/p/repos/root", title: "청구 안내", why: "이 변경을 merge 할지 정해 주세요" };
  const received = att("apply", "#/approvals/c2", "접수된 카드");
  const nodes = home({ viewer: true, dir: { attention: { ...attention([received]), readOnlyDecisions: [open] } } });
  const rows = decisionRows(nodes);
  assert.deepEqual(decisionLinks(nodes).map(r => r.props.href), [received.href, open.href]);
  assert.deepEqual(decisionLinks(nodes).map(r => textOf(r)), ["이어서 적용", "보기"]);
  assert.match(textOf(rows[1]), /‘청구 안내’를 merge 할까요\?/);
  assert.equal(nodes.find(n => n.type === "ListGroup" && n.props.title === "결정")?.props.count, 1);
  assert.equal(nodes.find(n => n.type === "ListGroup" && n.props.title === "볼 수 있는 결정")?.props.count, 1);
  assert.match(headline(nodes), /1건/);
  const onlyReadOnly = home({ viewer: true, dir: { attention: { ...attention([]), readOnlyDecisions: [open] } } });
  assert.deepEqual(decisionLinks(onlyReadOnly).map(r => textOf(r)), ["보기"]);
  assert.doesNotMatch(headline(onlyReadOnly), /결정.*1건/);
  assert.match(textOf(decisionRows(home({ dir: { attention: attention([{ ...open, title: "새 작업" }]) } }))[0]), /‘새 작업’을 merge 할까요\?/);
  assert.equal(isEffective(last), false);
  assert.equal(isEffective({ ...last, applied: true }), false, "적용 플래그만으로 효력이 생기면 안 된다");
  assert.equal(isEffective({ ...last, state: "APPLIED", applied: true }), true);
  assert.ok(nodes.some(n => n.type === "StateBadge" && n.props.k === "answered"));
  assert.doesNotMatch(textOf(rows[0]), /효력 있음|검사 .*통과|리뷰 지적/);
  for (const row of rows) assert.doesNotMatch(JSON.stringify(row.children), /"type":"(?:button|ActionButton)"/);
});

test("S6 setup stays reachable below the queue and collapses for either active runs or waiting decisions", () => {
  for (const o of [
    { activity: { runs: [running("one")], connected: true } },
    { dir: { attention: attention([decision]) } },
  ]) {
    const nodes = home(o);
    assert.equal(nodes.find(n => n.type === "details" && n.props.className === "home-setup")?.props.open, undefined);
    assert.ok(nodes.some(n => n.type === "SetupDone"));
    assert.ok(nodes.some(n => n.type === "summary" && textOf(n).includes("이어서 하기")));
  }
  const first = home({ dir: { agents: [] } });
  assert.ok(first.some(n => n.type === "FirstSetup"));
  assert.ok(!first.some(n => n.type === "details" && n.props.className === "home-setup"));
});

test("S6 responsive class rules and motion preferences cover the home and sidebar without inline styles", () => {
  const css = src("index.css");
  assert.match(css, /@container home \(width >= 940px\)[\s\S]*?\.home-cols[^}]+minmax\(0, 1fr\) 300px/);
  assert.match(css, /@media \(768px <= width < 1024px\)[\s\S]*?\[data-slot="sidebar-gap"\] \{ width: 0; \}/);
  assert.match(css, /@container activity-band \(width < 860px\)[\s\S]*?"orb who pulse" "orb track track" "orb now now"/);
  assert.match(css, /@container activity-band \(width < 560px\)[\s\S]*?"orb who pulse" "orb now now"/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*?animation: none !important/);
  assert.match(src("components/app-sidebar.tsx"), /<RunLine[^>]+variant="mini"/);
  for (const file of ["pages/home.tsx", "components/app-sidebar.tsx"]) assert.doesNotMatch(src(file), /\bstyle=|innerHTML/);
});

test("S6 feedback: each waiting row has one outlined or primary destination and a separate state pill", () => {
  const items = [decision, att("apply", "#/approvals/c2", "접수된 카드"), { ...blocked, href: "#/budget", why: "BUDGET_HARD: 한도가 다 찼어요" }];
  const rendered = home({ dir: { attention: attention(items) } });
  const buttons = rendered.filter(n => n.type === "Button" && n.props.className === "queue-action");
  const anchors = rendered.filter(n => n.type === "a" && n.props["data-queue-action"] !== undefined);
  assert.deepEqual(anchors.map(n => [n.props.href, textOf(n)]), [["#/approvals/c1", "정하기"], ["#/approvals/c2", "이어서 적용"], ["#/budget", "예산 정하기"]]);
  assert.deepEqual(buttons.map(n => n.props.variant), ["default", "outline", "outline"]);
  assert.ok(buttons.every(n => n.props.asChild && n.props.size === "sm"));
  for (const a of anchors) assert.match(a.props["aria-label"], /.+ (정하기|이어서 적용|예산 정하기)$/);
  for (const row of rendered.filter(n => n.props.className === "d-row")) {
    assert.equal(row.type, "div");
    const tags = JSON.stringify(row.children);
    assert.equal(tags.match(/"type":"a"/g)?.length, 1);
    assert.doesNotMatch(tags, /"type":"(?:ActionButton|button)"/);
  }
  // ORB-525-1: 결정 대기 표지는 다른 화면과 같은 공용 표 한 꼴 - 둥근 테두리 · 보라 바탕(queue-badge · queue-badge-open)을 따로 붙이지 않는다
  const isQueueBadge = (n: ReturnType<typeof home>[number]) => n.type === "StateBadge" && n.props.table?.open === SHARED_STATUS.open && n.props.table?.gap !== undefined;
  const badges = rendered.filter(isQueueBadge);
  assertReceivedBadge(badges);
  assert.ok(badges.some(n => n.props.k === "open" && n.props.table.open.tone === "info" && n.props.table.open.sym === "◆"));
  assert.ok(badges.every(n => n.props.className === undefined), "대기열 표지에 특별 클래스가 붙었다");
  assert.doesNotMatch(src("index.css"), /\.queue-badge(?:-open)?\b/);
  const headerBadges = (nodes: ReturnType<typeof home>) => nodes.filter(n => isQueueBadge(n) && n.props.text);
  assert.deepEqual(headerBadges(rendered).map(n => n.props.text), ["결정 대기 1", "적용 대기 1"]);
  assert.deepEqual(headerBadges(home({ dir: { attention: attention([decision]) } })).map(n => n.props.text), ["결정 대기 1"]);
  assert.match(src("index.css"), /\.queue-action \{ min-height: 32px; \}/);
  assert.match(src("index.css"), /\.queue-action \{ min-height: 36px; \}/);
});

function assertReceivedBadge(nodes: ReturnType<typeof home>) {
  const received = nodes.find(n => n.type === "StateBadge" && n.props.className === undefined && n.props.k === "answered")!;
  assert.deepEqual([received.props.table.answered.tone, received.props.table.answered.sym], ["warn", "▲"]);
}

test("S6 weakened copies fail when a disconnect permits motion or an unapplied answer looks successful", () => {
  const source = src("pages/home.tsx");
  const motion = source.replace("connected={activity.connected}", "connected={true}");
  const receipt = source.replace('answered: SHARED_STATUS.answered', 'answered: { ...SHARED_STATUS.answered, tone: "ok", sym: "✓" }');
  assert.notEqual(motion, source);
  assert.notEqual(receipt, source);
  const off = { runs: [running("one")], connected: false, disconnected: true };
  const markup = (source: string) => liveHtml(now, home({ source, activity: off }).find(n => n.type === "LiveBand")!);
  const noMovement = (html: string) => assert.doesNotMatch(html, /data-mood="working"|움직이는 중/);
  noMovement(markup(source));
  assert.throws(() => noMovement(markup(motion)), { code: "ERR_ASSERTION" });
  const dir = { attention: attention([att("apply", "#/approvals/c2", "접수된 카드")]) };
  assertReceivedBadge(home({ source, dir }));
  assert.throws(() => assertReceivedBadge(home({ source: receipt, dir })), { code: "ERR_ASSERTION" });
});
