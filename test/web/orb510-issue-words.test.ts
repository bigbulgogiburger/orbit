import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { approvalBodyView } from "../../ui/src/lib/card-text.ts";
import { absTime, ago } from "../../ui/src/lib/format.ts";
import { activityRender } from "../helpers/activity-render.ts";

const read = (path: string) => readFileSync(new URL(`../../ui/src/${path}`, import.meta.url), "utf8");

test("R11 이슈 화면에는 위임·시작·작업 폴더 문구를 써요", () => {
  const work = read("pages/work.tsx");
  const chat = read("components/work-chat.tsx");
  assert.match(work, /description="이슈를 만들고, 에이전트에게 위임하고, 진행을 봐요\."/);
  assert.match(work, /작업 폴더\(worktree\)에서 코드를 고쳐요/);
  for (const source of [work, chat]) {
    const visible = source.replace(/^\s*\/[/\*].*$/gm, "");
    assert.doesNotMatch(visible, /맡기고|착수 카드가/);
    assert.match(visible, /시작 카드가 결정을 기다려요/);
  }
});

test("R11 시작 카드가 해시에 쓰는 옛 문장을 화면에서 작업 폴더로 풀어요", () => {
  const fixed = "시작하면 모델이 worktree에서 파일을 고치고, Orbit 이 후보를 커밋해 검사·리뷰·결정 카드를 만들어요. 머지는 하지 않아요.";
  const disclaimer = "worktree 는 보안 샌드박스가 아니에요 - 모델은 내 OS 계정 권한으로 돌아요.";
  const body = ["이슈: 주문", "담당 에이전트: 개발 · 모델: fake", "저장소: 시험", "출처: Orbit", "", fixed, disclaimer, "검사 조건", "모두 멈춤 조건", "만료 조건"].join("\n");
  assert.match(approvalBodyView("delegate-start", body).rest.trimStart(), /^모델이 작업 폴더\(worktree\)에서 파일을 고쳐요\./);
  const server = readFileSync(new URL("../../src/delegate/start-card.ts", import.meta.url), "utf8");
  assert.ok(server.includes(fixed));
  assert.equal(approvalBodyView("unknown", body).rest, body);
});

test("R15 펼쳐진 위임 기록의 종료 시각은 상대 시각과 전체 날짜를 보여요", () => {
  const now = Date.parse("2026-12-03T13:00:00.000Z");
  const endedAt = "2026-12-03T12:30:00.000Z";
  const render = activityRender(now, {
    source: `${read("pages/work.tsx")}\nexport { DelegateRuns };\nexport { TooltipProvider } from "@/components/ui/tooltip";`,
    wrapper: "TooltipProvider",
    mocks: { "@/hooks/use-api": { useNow: () => now } },
  });
  const draw = (ended: string | null) => render("DelegateRuns", {
    w: { projectId: "p" }, reload() {}, stopWhy: null,
    v: { runs: [{ id: "run-new", kind: "delegate", status: "succeeded", refs: {}, startedAt: "2026-12-03T12:00:00.000Z", endedAt: ended }], startCards: [], queue: [] },
  }).replaceAll("<!-- -->", "");
  const finished = draw(endedAt);
  assert.ok(finished.includes(`title="${absTime(endedAt)}"`), finished);
  assert.ok(finished.includes(`종료 ${ago(endedAt, now)}`), finished);
  const unknown = draw(null);
  assert.match(unknown, /종료 모름/);
  assert.doesNotMatch(unknown, /<time\b/);
});

test("R15 '한 일' 의 사람 기다림 줄은 「부터」 앞에 공용 지난 시각과 날짜 풍선을 써요", () => {
  const now = Date.parse("2026-12-03T13:00:00.000Z");
  const endedAt = "2026-12-03T12:30:00.000Z";
  const directory = { useDir: () => ({ projects: [{ id: "p" }], myRoles: { p: "owner" } }) };
  const render = activityRender(now, {
    source: 'export * from "./src/components/activity-stream.tsx";\nexport { TooltipProvider } from "./src/components/ui/tooltip.tsx";',
    wrapper: "TooltipProvider",
    mocks: { "@/hooks/use-api": { useNow: () => now }, "@/hooks/use-directory": directory, "@/lib/store": { useStore: () => null } },
  });
  const run = {
    id: "run-wait", kind: "delegate", status: "succeeded", stage: "done", agent: null, project: { id: "p", name: "shop" }, issue: null,
    startedAt: "2026-12-03T12:00:00.000Z", stageStartedAt: endedAt, endedAt, lastProgressAt: null, waitingForHuman: true, activities: [],
  };
  const html = render("ActivityStream", { run, connected: true, result: { check: "pass", review: "done" } }).replaceAll("<!-- -->", "");
  assert.match(html, /data-s="wait"/);
  const line = html.match(/<span class="ag-time">[\s\S]*?<\/span>/)?.[0] ?? "";
  assert.ok(line.includes(`title="${absTime(endedAt)}"`), line);
  const text = line.replace(/<[^>]+>/g, "");
  assert.ok(text.includes(`${ago(endedAt, now)}부터`), line);
  assert.doesNotMatch(text, /\d{2}:\d{2}:\d{2}/);
});
