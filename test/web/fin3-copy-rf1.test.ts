import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { activityRender } from "../helpers/activity-render.ts";
import { bannedHits } from "../helpers/voice.ts";
import { att, home, homeHtml, src, subtitle, textOf } from "./home-render.ts";
import { approvalDecisionWhy } from "../../ui/src/lib/one-act-card.ts";
import { candidateText, reviewBadge, runBadge, runHeadWraps, runLine, storedSummaryText } from "../../ui/src/lib/run-text.ts";
import { STATE } from "../../ui/src/lib/labels.ts";
import { cardBadge } from "../../ui/src/lib/skills.ts";
import type { Approval } from "../../ui/src/lib/types.ts";

const iso = "2026-11-25T00:00:00.000Z";
const base = {
  projectId: null, workItemId: null, agentId: null, brain: null, refs: {},
  status: "succeeded", usage: null, costUsd: null, costStatus: "none",
  error: null, startedAt: iso, endedAt: iso,
};

// Read the rendered badge cell. Its symbol is inside a separate, aria-hidden span.
const badgeCells = (html: string) => [...html.matchAll(/data-list-row-end=""[^>]*>([\s\S]*?)<span data-list-row-time=/g)].map(match => match[1]!);
function assertCheckFailedBadge(cell: string) {
  assert.match(cell, /<span aria-hidden="true">✕<\/span>검사 실패<\/span>/);
  assert.doesNotMatch(cell, /성공/);
}

test("FIN3 RF1 실행 줄 360px: 검사 실패와 AI 지적은 말줄임 없이 줄을 바꿔 보인다", () => {
  const runs = [
    { ...base, id: "run-old-candidate", kind: "delegate", outcome: "candidate",
      summary: "후보 cf862a597f22 · 검사 FAILED · 리뷰 있음 · 결정 카드 v1" },
    { ...base, id: "run-new-candidate", kind: "delegate", outcome: "candidate", refs: { checkState: "FAILED" },
      summary: "검사 실패. AI 리뷰 지적 2개예요. 결정 카드에서 변경을 보고 정해 주세요." },
    { ...base, id: "run-review", kind: "review", outcome: "FINDINGS",
      summary: "AI 리뷰를 마쳤어요. 변경에 확인할 부분이 있어요. AI 리뷰 지적 3개예요." },
  ];
  const now = Date.parse(iso);
  const render = activityRender(now, { components: ["../pages/runs", "ui/tooltip"], wrapper: "TooltipProvider",
    mocks: { "@/hooks/use-api": { useNow: () => now } } });
  const html = render("RunRows", { runs, showAgent: false });
  const rows = [...html.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/g)].map(match => match[1]!);
  assert.equal(rows.length, 3);
  for (const [i, expected] of [/검사 실패\. AI 리뷰 기록이 있어요/, /검사 실패\. AI 리뷰 지적 2개/, /AI 리뷰 지적 3개/].entries()) {
    const row = rows[i]!;
    assert.match(row, /flex-wrap items-center/);
    const summary = /<span class="([^"]*break-keep[^"]*)">([^<]*)<\/span>/.exec(row);
    assert.ok(summary, "본문을 줄바꿈하는 칸이 있어요");
    assert.match(summary[1]!, /overflow-wrap:anywhere/);
    assert.match(summary[2]!, expected);
    assert.doesNotMatch(summary[1]!, /text-ellipsis|\btruncate\b/);
    if (i < 2) assertCheckFailedBadge(badgeCells(row)[0]!);
    else assert.match(badgeCells(row)[0]!, /지적 있음/);
  }
  assert.match(rows[0]!, /커밋 <code[^>]*>cf862a597f22<\/code>/);
  const news = homeHtml(now, { feed: "run", runs });
  const badges = badgeCells(news);
  assert.equal(badges.length, 3);
  for (const cell of badges.slice(0, 2)) assertCheckFailedBadge(cell);
  assert.match(badges[2]!, /지적 있음/);
  assert.doesNotMatch(badges[2]!, /성공/);
});

test("FIN5 D6-1 · D6-2 검사 실패 위임은 이슈 위임 줄 · 에이전트 실행 줄 · 대화 결과 칸에서도 '검사 실패'예요", () => {
  // 새 요약 꼴(refs.checkState)과 옛 요약 꼴(요약 글의 '검사 FAILED'만) 둘 다 - 옛 꼴은 candidateText 를 거쳐야 잡혀요.
  const runs = [
    { ...base, id: "run-new-candidate", kind: "delegate", outcome: "candidate", refs: { checkState: "FAILED" },
      summary: "검사 실패. AI 리뷰 지적 2개예요. 결정 카드에서 변경을 보고 정해 주세요." },
    { ...base, id: "run-old-candidate", kind: "delegate", outcome: "candidate",
      summary: "후보 cf862a597f22 · 검사 FAILED · 리뷰 있음 · 결정 카드 v1" },
  ];
  const now = Date.parse(iso);
  const useApi = () => ({ data: { runs, startCards: [] }, error: null, reload() {} });

  // 에이전트 화면 대화의 위임 결과 칸(WorkResult)
  const chat = activityRender(now, { components: ["work-chat", "ui/tooltip"], wrapper: "TooltipProvider",
    mocks: { "@/hooks/use-api": { useApi, useNow: () => now } } })("WorkResult", { workItemId: "w1" });
  const chatRows = [...chat.matchAll(/<p class="flex flex-wrap items-center gap-2">([\s\S]*?)<\/p>/g)].map(match => match[1]!);
  assert.equal(chatRows.length, 2);
  for (const row of chatRows) assertCheckFailedBadge(row);

  // 에이전트 상세의 실행 줄(AgentRunRows)
  const agentRows = activityRender(now, { components: ["../pages/org", "ui/tooltip"], wrapper: "TooltipProvider",
    mocks: { "@/hooks/use-api": { useApi, useNow: () => now }, "@/hooks/use-permit": { usePermit: () => ({ estop: undefined }) } } })(
    "AgentRunRows", { runs, agent: { id: "a1", role: "dev", projectId: "p" } });
  const agentBadges = badgeCells(agentRows);
  assert.equal(agentBadges.length, 2);
  for (const cell of agentBadges) assertCheckFailedBadge(cell);

  // 이슈 화면의 위임 줄(DelegateRunRow) - 내보내지 않은 부품이라 시험 쪽에서만 export 를 붙여 그려요.
  const work = readFileSync(new URL("../../ui/src/pages/work.tsx", import.meta.url), "utf8");
  const delegateRow = activityRender(now, { source: `${work}\nexport { DelegateRunRow };\nexport { TooltipProvider } from "@/components/ui/tooltip";`, wrapper: "TooltipProvider",
    mocks: { "@/hooks/use-api": { useApi, useNow: () => now } } });
  for (const run of runs) {
    const row = delegateRow("DelegateRunRow", { r: { ...run, live: false }, w: { id: "w1", projectId: "p" }, reload() {} });
    const head = /<div class="flex min-w-0 flex-wrap items-center gap-2">([\s\S]*?)<\/div>/.exec(row);
    assert.ok(head, run.id);
    assertCheckFailedBadge(head[1]!);
  }
});

// FIN6 D7-2: 다섯 자리(홈 · 실행 기록 · 이슈 위임 줄 · 에이전트 실행 줄 · 대화 결과 칸)의 표지 칸을 실행마다 하나씩 모아요.
function fiveBadgeCells(runs: Record<string, unknown>[]): Record<string, string[]> {
  const now = Date.parse(iso);
  const useApi = () => ({ data: { runs, startCards: [] }, error: null, reload() {} });
  const home = badgeCells(homeHtml(now, { feed: "run", runs }));
  const runRows = badgeCells(activityRender(now, { components: ["../pages/runs", "ui/tooltip"], wrapper: "TooltipProvider",
    mocks: { "@/hooks/use-api": { useNow: () => now } } })("RunRows", { runs, showAgent: false }));
  const work = readFileSync(new URL("../../ui/src/pages/work.tsx", import.meta.url), "utf8");
  const delegateRow = activityRender(now, { source: `${work}\nexport { DelegateRunRow };\nexport { TooltipProvider } from "@/components/ui/tooltip";`, wrapper: "TooltipProvider",
    mocks: { "@/hooks/use-api": { useApi, useNow: () => now } } });
  const issue = runs.map(run => /<div class="flex min-w-0 flex-wrap items-center gap-2">([\s\S]*?)<\/div>/
    .exec(delegateRow("DelegateRunRow", { r: { ...run, live: false }, w: { id: "w1", projectId: "p" }, reload() {} }))?.[1] ?? "");
  const agent = badgeCells(activityRender(now, { components: ["../pages/org", "ui/tooltip"], wrapper: "TooltipProvider",
    mocks: { "@/hooks/use-api": { useApi, useNow: () => now }, "@/hooks/use-permit": { usePermit: () => ({ estop: undefined }) } } })(
    "AgentRunRows", { runs, agent: { id: "a1", role: "dev", projectId: "p" } }));
  const chatHtml = activityRender(now, { components: ["work-chat", "ui/tooltip"], wrapper: "TooltipProvider",
    mocks: { "@/hooks/use-api": { useApi, useNow: () => now } } })("WorkResult", { workItemId: "w1" });
  const chat = [...chatHtml.matchAll(/<p class="flex flex-wrap items-center gap-2">([\s\S]*?)<\/p>/g)].map(match => match[1]!);
  return { home, runRows, issue, agent, chat };
}

test("FIN6 D7-2 검사 결과를 모르는 후보(미검증 · 미실행 · 값 없음)는 다섯 자리 어디서도 '성공'이 아니라 '검사 미확인'이에요 - 통과가 확인된 후보만 '성공'", () => {
  const unknown = [
    { ...base, id: "run-unverified", kind: "delegate", outcome: "candidate", refs: { checkState: "UNVERIFIED" },
      summary: "검사 미검증. AI 리뷰 기록이 없어요. 결정 카드에서 변경을 보고 정해 주세요." },
    { ...base, id: "run-not-run", kind: "delegate", outcome: "candidate", refs: { checkState: "NOT_RUN" },
      summary: "검사 미실행. 결정 카드에서 변경을 보고 정해 주세요." },
    { ...base, id: "run-no-state", kind: "delegate", outcome: "candidate", refs: {}, summary: "" },
    { ...base, id: "run-old-unverified", kind: "delegate", outcome: "candidate", refs: {},
      summary: "후보 cf862a597f22 · 검사 UNVERIFIED · 리뷰 없음 · 결정 카드 v1" },
  ];
  for (const [where, cells] of Object.entries(fiveBadgeCells(unknown))) {
    assert.equal(cells.length, unknown.length, where);
    for (const cell of cells) {
      assert.match(cell, /<span aria-hidden="true">\?<\/span>검사 미확인<\/span>/, where);
      assert.doesNotMatch(cell, /성공/, where);
    }
  }
  // 대조: 통과가 확인된 후보(새 꼴 checkState PASS · checkState 없는 옛 요약 꼴)는 여전히 '성공'이에요
  const passed = [
    { ...base, id: "run-pass", kind: "delegate", outcome: "candidate", refs: { checkState: "PASS" },
      summary: "검사 통과. AI 리뷰 기록이 없어요. 결정 카드에서 변경을 보고 정해 주세요." },
    { ...base, id: "run-old-pass", kind: "delegate", outcome: "candidate", refs: {}, summary: "후보 b2b7fbf3eaaa · 검사 PASS · 결정 카드 v1" },
  ];
  for (const [where, cells] of Object.entries(fiveBadgeCells(passed))) {
    assert.equal(cells.length, passed.length, where);
    for (const cell of cells) {
      assert.match(cell, /<span aria-hidden="true">✓<\/span>성공<\/span>/, where);
      assert.doesNotMatch(cell, /미확인/, where);
    }
  }
});

test("FIN6 D7-2 후보 표지 규칙: 실패가 먼저, 통과는 확인될 때만, 그 밖은 모두 '검사 미확인' - 옛 요약 꼴은 통과 글과 정확히 맞을 때만 통과", () => {
  const candidate = (refs: Record<string, unknown> | undefined, summary: string) => ({ kind: "delegate", status: "succeeded", outcome: "candidate", refs, summary });
  const badge = (r: { kind: string; status: string; outcome?: string | null; refs?: Record<string, unknown>; summary: string }) => runBadge(r, candidateText(r.summary));
  assert.deepEqual(STATE["check-unknown"], { sym: "?", text: "검사 미확인", tone: "warn" });
  // 표지 글은 '검사 실패'보다 한 음절 길어요. 후보 줄의 머리는 표지와 상관없이 줄을 바꿔 보여요(runHeadWraps 그대로)
  assert.equal(runHeadWraps({ kind: "delegate", status: "succeeded", outcome: "candidate" }), true);
  // 새 꼴(refs.checkState)
  const fresh: [unknown, string][] = [["PASS", "succeeded"], ["FAILED", "check-failed"], ["UNVERIFIED", "check-unknown"], ["NOT_RUN", "check-unknown"],
    ["HOLD", "check-unknown"], ["STALE", "check-unknown"], ["WEIRD", "check-unknown"], [null, "check-unknown"], ["pass", "check-unknown"]];
  for (const [state, want] of fresh) assert.equal(badge(candidate({ checkState: state }, "")), want, String(state));
  // checkState 가 있으면 요약 글로는 통과가 되지 않아요. 실패는 어느 쪽이든 먼저예요
  assert.equal(badge(candidate({ checkState: "UNVERIFIED" }, "검사 통과. 결정 카드에서 변경을 보고 정해 주세요.")), "check-unknown");
  assert.equal(badge(candidate({ checkState: "UNVERIFIED" }, "후보 b2b7fbf3eaaa · 검사 PASS · 결정 카드 v1")), "check-unknown");
  assert.equal(badge(candidate({ checkState: null }, "검사 통과. 결정 카드에서 변경을 보고 정해 주세요.")), "check-unknown");
  assert.equal(badge(candidate({ checkState: "PASS" }, "검사 실패. 결정 카드에서 변경을 보고 정해 주세요.")), "check-failed");
  // checkState 가 없는 옛 기록: 옛 요약 꼴마다(통과 · 실패 · 미검증, 영문 · 한글 낱말)
  const old: [string, string][] = [
    ["후보 b2b7fbf3eaaa · 검사 PASS · 결정 카드 v1", "succeeded"],
    ["후보 93556060f527 · 검사 통과 · 리뷰 있음 · 결정 카드 v1", "succeeded"],
    ["후보 2c4e94be7a49 · 검사 통과", "succeeded"],
    ["검사 통과. AI 리뷰 기록이 없어요. 결정 카드에서 변경을 보고 정해 주세요.", "succeeded"],
    ["후보 cf862a597f22 · 검사 FAILED · 리뷰 있음 · 결정 카드 v1", "check-failed"],
    ["후보 cf862a597f22 · 검사 실패", "check-failed"],
    ["후보 cf862a597f22 · 검사 UNVERIFIED · 리뷰 없음 · 결정 카드 v1", "check-unknown"],
    ["후보 cf862a597f22 · 검사 미검증", "check-unknown"],
    ["후보 cf862a597f22 · 검사 NOT_RUN · 결정 카드 v1", "check-unknown"],
    ["후보 cf862a597f22 · 검사 HOLD · 결정 카드 v1", "check-unknown"],
    ["후보 cf862a597f22 · 검사 STALE · 결정 카드 v1", "check-unknown"],
    ["후보 cf862a597f22 · 검사 WEIRD_X · 결정 카드 v1", "check-unknown"],
  ];
  for (const [summary, want] of old) {
    assert.equal(badge(candidate({}, summary)), want, summary);
    assert.equal(badge(candidate(undefined, summary)), want, `refs 없음: ${summary}`);
    assert.equal(runBadge(candidate({}, summary), runLine(candidate({}, summary)).text), want, `실행 줄 글: ${summary}`);
  }
  // 좁게: 요약 어딘가에 '통과'가 있어도 그 꼴의 통과 글이 아니면 성공이 아니에요
  for (const summary of [
    "후보 cf862a597f22 · 검사 UNVERIFIED · 리뷰 없음 · 결정 카드 v1 · 검사 통과로 봐 주세요",
    "검사 미검증. 검사 통과. 로 적어 주세요",
    "요청: 검사 통과. 처리해 주세요",
    "검사 통과로 보여 주세요",
    "통과",
  ]) assert.equal(badge(candidate({}, summary)), "check-unknown", summary);
});

test("FIN6 D7-2 대조: 리뷰가 아닌 실행 · 후보가 아닌 위임 · 리뷰 실행의 표지는 그대로예요", () => {
  const rows: [{ kind: string; status: string; outcome: string | null; refs?: Record<string, unknown>; summary: string }, string][] = [
    [{ kind: "heartbeat", status: "succeeded", outcome: "woke", summary: "검사 미검증." }, "succeeded"],
    [{ kind: "skill-summary", status: "held", outcome: "BUDGET_SPARE", summary: "" }, "held"],
    [{ kind: "delegate", status: "succeeded", outcome: "merged", refs: { checkState: "UNVERIFIED" }, summary: "검사 미검증." }, "succeeded"],
    [{ kind: "delegate", status: "held", outcome: "candidate", refs: { checkState: "UNVERIFIED" }, summary: "검사 미검증." }, "held"],
    [{ kind: "delegate", status: "held", outcome: "no-change", refs: {}, summary: "" }, "held"],
    [{ kind: "delegate", status: "failed", outcome: "error", refs: {}, summary: "" }, "failed"],
    [{ kind: "delegate", status: "running", outcome: null, refs: {}, summary: "" }, "running"],
    [{ kind: "delegate", status: "cancelled", outcome: "cancelled", refs: {}, summary: "" }, "cancelled"],
    [{ kind: "review", status: "succeeded", outcome: "FINDINGS", summary: "AI 리뷰 지적 3개예요." }, "FINDINGS"],
    [{ kind: "review", status: "succeeded", outcome: "NO_FINDINGS", summary: "" }, "NO_FINDINGS"],
    [{ kind: "review", status: "succeeded", outcome: "STALE", summary: "" }, "STALE"],
    [{ kind: "review", status: "succeeded", outcome: null, summary: "뜻 모를 답" }, "UNKNOWN"],
    [{ kind: "review", status: "failed", outcome: null, summary: "" }, "failed"],
  ];
  for (const [r, want] of rows) {
    const text = candidateText(r.summary);
    assert.equal(runBadge(r, text), want, `${r.kind} ${r.status} ${r.outcome}`);
    assert.equal(runBadge(r, text), reviewBadge(r, text) ?? r.status, `${r.kind} ${r.status} ${r.outcome}`);
  }
});

test("FIN4 RF1 홈 막힘과 실행 기록의 예산 보류 줄은 계산식을 풍선말로만 보여요", () => {
  const detail = "shop-api 실행 횟수 하루(UTC): 사용 6 + 도는 0 / 6";
  const reason = `실행 횟수 한도 직전이라 자동 일을 건너뛰었어요(${detail}) - 남은 자리는 사람이 시작하는 위임에 남겨 둬요`;
  const budget = { ...base, id: "run-spare", kind: "skill-summary", status: "held", outcome: "BUDGET_SPARE",
    summary: "시작 전 확인에서 멈춰 요약하지 않았어요", error: reason };
  const now = Date.parse(iso);
  const alert = { ...att("alert", "#/runs", "스킬 요약"), run: budget, why: reason };
  const homePage = homeHtml(now, { feed: "alert", dir: { attention: { items: [alert], summary: { running: 0 } } } });
  const render = activityRender(now, { components: ["../pages/runs", "ui/tooltip"], wrapper: "TooltipProvider",
    mocks: { "@/hooks/use-api": { useNow: () => now } } });
  // RunsPage와 프로젝트 최근 실행이 이 컴포넌트를 그려요.
  const runRows = render("RunRows", { runs: [budget], showAgent: false });
  for (const html of [homePage, runRows]) {
    assert.match(html, /실행 횟수 한도 때문에 스킬 요약을 건너뛰었어요\. 남은 횟수는 사람이 시작하는 위임에 남겨 둬요\./);
    const titles = [...html.matchAll(/\btitle="([^"]*)"/g)].map(match => match[1]);
    assert.ok(titles.some(title => title?.includes(detail)), "정확한 계산은 풍선말에 남아요");
    assert.doesNotMatch(html.replace(/<[^>]*>/g, ""), /사용 6 \+ 도는 0 \/ 6|시작 전 확인에서 멈춰 요약하지 않았어요/);
    assert.match(html, /href="#\/budget"[^>]*>예산 보기/);
  }
});

test("FIN4 RF1 홈의 옛 회수 알림도 그 실행을 여는 링크가 돼요", () => {
  const old = { id: "n-old", kind: "heartbeat.reaped", severity: "warn", title: "실행 하나가 끝을 알리지 못하고 사라졌어요",
    body: "delegate run run-mwv6oazm-abcd1234 - 결과를 믿지 않아요(실패로 닫음).", projectId: null, ref: "#/runs", at: iso, readAt: iso };
  const current = { ...old, id: "n-new", title: "실행이 끝났다는 신호 없이 멈췄어요.", body: "결과는 쓰지 않고 실패로 닫았어요.",
    ref: "#/runs?run=run-current" };
  const older = { ...old, id: "n-older", body: old.body.replace("run-mwv6oazm-abcd1234 - ", "run-earlier — ") };
  // #436 가 19: ref 가 #/runs 뿐이던 판도 서버가 남긴 dedupeKey(hb:reaped:<run id>)로 그 실행을 열어요. 다른 열쇠는 실행 번호로 읽지 않아요
  const middle = { ...current, id: "n-middle", ref: "#/runs", dedupeKey: "hb:reaped:run-middle" };
  const otherKey = { ...current, id: "n-other", ref: "#/runs", dedupeKey: "hb:stale:run-not-a-reap" };
  const html = homeHtml(Date.parse(iso), { feed: "notice", notes: [old, older, current, middle, otherKey] });
  assert.match(html, /href="#\/runs\?run=run-middle"/);
  assert.doesNotMatch(html, /not-a-reap/);
  assert.match(html, /href="#\/runs\?run=run-mwv6oazm-abcd1234"/);
  assert.match(html, /href="#\/runs\?run=run-current"/);
  assert.match(html, /href="#\/runs\?run=run-earlier"/);
  assert.match(html, /결과는 쓰지 않고 실패로 닫았어요\./);
  assert.doesNotMatch(html, /delegate run|결과를 믿지 않아요/);
});

test("FIN3 RF1 홈에는 확인할 일의 합계와 GitLab 연결을 확인할 길이 함께 보인다", () => {
  const page = home({
    dir: { attention: { items: [
      att("blocked", "#/agents/a1", "막힌 일"),
      att("alert", "#/trackers", "연결 확인"),
    ], summary: { projects: 1, agents: 1, running: 1 } } },
    notes: [{ id: "n1", kind: "tracker.sync", severity: "warn", title: "트래커 가져오기 실패: shop-api",
      body: "GitLab 에 연결하지 못했어요\n이슈는 그대로 둬요.", projectId: "p", ref: "#/trackers", at: iso, readAt: null }],
  });
  assert.match(subtitle(page), /막혔거나 확인할 일이 2건 있어요/);
  assert.ok(page.some(node => textOf(node).includes("트래커 화면에서 주소와 연결 상태를 확인해 주세요.")));
  assert.ok(page.some(node => node.type === "a" && node.props.href === "#/trackers" && textOf(node) === "트래커 보기"));
});

test("FIN3 RF1 이미 끝난 카드와 기한 경과를 구분하고 실제로 적용된 답을 보인다", () => {
  const card = { kind: "delegate-start", status: "expired", expiredReason: "카드를 낸 뒤 이슈가 바뀌었어요", expiresAt: "2026-11-26T00:00:00.000Z" } as Approval;
  const now = Date.parse(iso);
  assert.equal(approvalDecisionWhy(card, "approve", { now }), "카드를 낸 뒤 이슈가 바뀌었어요");
  assert.match(approvalDecisionWhy({ ...card, expiredReason: "deadline" }, "approve", { now }) ?? "", /^답할 기한이 지나 만료됐어요/);
  assert.match(approvalDecisionWhy({ ...card, status: "open", expiresAt: "invalid" }, "approve", { now }) ?? "", /기한을 확인하지 못했어요/);
  assert.match(approvalDecisionWhy({ ...card, status: "superseded", expiresAt: "2026-11-24T00:00:00.000Z" }, "approve", { now }) ?? "", /^카드 내용이 바뀌어 새 판으로 대체됐어요/);
  assert.equal(cardBadge({ status: "answered", answer: "approve", kind: "time-confirm" }), null);
  assert.equal(cardBadge({ status: "applied", answer: "reject", kind: "skill-activate" })?.text, "거절했어요");
  assert.equal(cardBadge({ status: "applied", answer: "approve", kind: "skill-activate" })?.text, "켰어요");
  assert.equal(cardBadge({ status: "applied", answer: "approve", kind: "time-confirm" })?.text, "확정했어요");
});

test("FIN3 RF1 옛 요약 실패 이유의 코드는 기록에 남고 화면에는 원인이 보인다", () => {
  const line = runLine({ kind: "skill-summary", status: "held", outcome: "failed", summary: "모델이 요약을 끝내지 못했어요",
    error: "모델 결과가 완료가 아니에요(failed): 모델이 오류를 보고했어요." });
  assert.deepEqual(line, { text: "모델이 요약을 끝내지 못했어요", reason: "모델이 오류를 보고했어요.", code: null, reasonCode: "failed" });
  assert.equal(storedSummaryText("모델 헬스 체크를 통과하지 못했어요(fail)"), "모델 연결을 확인하지 못했어요.");
});

test("FIN3 RF1 화면 문구에 이미 걷어낸 낱말이 돌아오지 않는다", () => {
  const files = [
    "pages/home.tsx", "pages/work.tsx", "pages/repo.tsx", "pages/runs.tsx", "pages/heartbeat.tsx", "pages/budget.tsx",
    "components/live-band.tsx", "components/merge-gate.tsx", "components/provenance.tsx",
    "lib/activity-view.ts", "lib/decision.ts", "lib/one-act-card.ts", "lib/permissions.ts",
    "lib/check-help.ts", "lib/merge-gate.ts", "lib/card-text.ts",
    "lib/run-text.ts", "lib/plain.ts", "lib/labels.ts", "lib/skills.ts", "lib/budget-view.ts",
  ];
  const removed: [string, RegExp][] = [
    ["merge 게이트", /머지 게이트/], ["전체 owner", /전체 관리자\(owner\)/], ["무인 실행 조건", /무인 검사 조건/],
    ["사용량", /정산 전/], ["연결 확인", /헬스 체크/], ["시작 전 확인", /사전 검사에서 막혔어요/], ["변경", /모델이 후보를|확정한 tree/],
    ["출처", /호스트 보고/], ["새 커밋", /빨리 감기/], ["요약 실패", /모델 결과가 완료가 아니에요/],
  ];
  assert.deepEqual(files.flatMap(file => bannedHits(file, src(file), removed)), []);
  assert.equal(bannedHits("x.tsx", 'title="정산 전 실행 1건"', removed).length, 1);
  assert.equal(bannedHits("x.tsx", '  "사전 검사에서 막혔어요": "시작 전 확인에서 멈췄어요."', removed).length, 0);
});
