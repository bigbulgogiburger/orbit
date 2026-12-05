// ORB-526 에이전트 설정 - 모델 · AI 리뷰 모델은 위쪽과 같은 두 칸 격자(lg 부터) · ops 의 '소스를 추가해 주세요' 는 맡은 소스가 0개로 확인됐을 때만.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { needsSourceHint } from "../../ui/src/lib/observe.ts";
import { whyNot, type PermAction } from "../../ui/src/lib/permissions.ts";
import type { Agent } from "../../ui/src/lib/types.ts";
import { activityRender } from "../helpers/activity-render.ts";

const now = Date.parse("2026-12-04T00:00:00Z");
const HINT = /서버를 연결하려면 모니터링 화면에서 소스를 추가해 주세요\./g;
type Read = { data?: unknown; error: unknown; reading?: boolean; refreshing?: boolean };

/** person: 보는 사람의 전체 역할(#537-11) - 권한 판단은 진짜 whyNot 으로. 주지 않으면 전체 owner(옛 시험과 같은 '다 된다'). */
function agentHtml(role: string, o: { projectId?: string | null; sources?: Read; person?: string } = {}): { html: string; asked: (string | null)[] } {
  const projectId = o.projectId ?? null;
  const person = { id: "me", role: o.person ?? "owner" };
  const agent: Agent = {
    id: "agent", name: "에이전트", title: "", role, projectId,
    reportsTo: null, brain: "model", reviewBrain: null, heartbeatSec: 60,
    autoPickup: false, autoStart: false, instructions: "",
    status: "active", holds: [], look: null, version: 1,
    createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString(),
  };
  const asked: (string | null)[] = [];
  const render = activityRender(now, {
    source: 'export { AgentPage } from "./src/pages/org.tsx"; export { TooltipProvider } from "./src/components/ui/tooltip.tsx";',
    wrapper: "TooltipProvider",
    mocks: {
      "@/hooks/use-api": {
        useApi: (path: string | null) => {
          asked.push(path);
          if (path?.startsWith("/api/observe/sources")) return { ...(o.sources ?? { data: undefined, error: null }), reload() {} };
          return {
            data: path === `/api/agents/${agent.id}` ? { agent, runs: [], canManageLook: true, reviewBrainKnown: null }
              : path === "/api/brains" ? { brains: [{ name: "model", kind: "claude-code", label: "Model" }], reviewProfiles: ["review"] } : undefined,
            error: null, reload() {},
          };
        },
        useNow: () => now,
      },
      "@/hooks/use-directory": {
        useDir: () => ({ agents: [], moodOf: () => "idle", projectOf: () => null, attention: { items: [] } }),
        MOOD_TEXT: { idle: "쉬는 중" },
      },
      "@/hooks/use-activity": { useActivity: () => ({ runs: [], connected: false }) },
      "@/hooks/use-permit": { usePermit: () => ({ why: (action: PermAction, pid: string | null = null) => whyNot(action, person, {}, pid) }) },
      "@/components/work-chat": { AgentWorkChat: () => null },
      "@/lib/store": { useStore: () => null },
    },
  });
  return { html: render("AgentPage", { id: agent.id }), asked };
}

/** 이 칸의 바로 아래 div 들(속에 든 div 는 건너뛴다). */
function childDivs(markup: string): string[] {
  const inner = markup.slice(markup.indexOf(">") + 1, markup.lastIndexOf("</"));
  const children: string[] = [];
  let depth = 0;
  let start = 0;
  for (const tag of inner.matchAll(/<div\b[^>]*>|<\/div>/g)) {
    if (tag[0] === "</div>") {
      if (--depth === 0) children.push(inner.slice(start, tag.index + tag[0].length));
    } else if (depth++ === 0) start = tag.index;
  }
  return children;
}
const editorOf = (html: string) => {
  const at = html.indexOf('data-testid="agent-brain-editor"');
  assert.ok(at > 0, "모델 바꾸기 칸이 있어야 해요");
  const open = html.lastIndexOf("<div", at);
  // 같은 깊이의 닫는 div 까지
  let depth = 0;
  for (const tag of html.slice(open).matchAll(/<div\b[^>]*>|<\/div>/g)) {
    if (tag[0] === "</div>") { if (--depth === 0) return html.slice(open, open + tag.index + 6); } else depth++;
  }
  return html.slice(open);
};

for (const role of ["lead", "builder", "ops"]) {
  test(`R9 ${role}: 모델 · AI 리뷰 모델은 lg 부터 두 칸, 저장 버튼은 격자 아래`, () => {
    const editor = editorOf(agentHtml(role).html);
    assert.doesNotMatch(editor, /max-w-md/);
    const grid = childDivs(editor).find((d) => /^<div class="grid grid-cols-1 items-start gap-x-6 gap-y-4 lg:grid-cols-2"/.test(d));
    assert.ok(grid, "모델 칸 두 칸 격자가 없다");
    const [model, review, ...rest] = childDivs(grid!);
    assert.equal(rest.length, 0, "격자에는 두 칸만");
    assert.match(model!, /<select[^>]*id="agent-brain"/);
    assert.match(model!, /<p class="text-xs text-muted-foreground">[^<]+<\/p>/, "모델 도움 글은 모델 칸 안");
    assert.match(review!, /<select[^>]*id="agent-review-brain"/);
    assert.match(review!, /안 고르면 AI 리뷰 없이 돌아요/);
    for (const cell of [model!, review!]) assert.match(cell, /<div class="[^"]*\bw-full\b[^"]*" data-slot="native-select-wrapper"/, "고르기 상자는 칸 폭을 채운다");
    assert.ok(editor.indexOf(">저장</button>") > editor.indexOf(grid!) + grid!.length - 1, "저장 버튼은 격자 아래");
  });
}

test("R10 needsSourceHint 6갈래 - 0개로 확인됐을 때만 참, 모름은 거짓", () => {
  const read = (sources: { agentId: string }[], skipped?: number) => ({ data: { sources, ...(skipped === undefined ? {} : { skipped }) }, error: null });
  assert.equal(needsSourceHint(read([]), "ops"), true, "맡은 소스 0개");
  assert.equal(needsSourceHint(read([{ agentId: "ops" }, { agentId: "other" }]), "ops"), false, "내 소스 있음");
  assert.equal(needsSourceHint(read([{ agentId: "other" }], 0), "ops"), true, "남의 소스만");
  assert.equal(needsSourceHint({ data: undefined, error: new Error("403") }, "ops"), false, "못 읽음");
  assert.equal(needsSourceHint({ data: undefined, error: null }, "ops"), false, "읽는 중");
  assert.equal(needsSourceHint(read([], 1), "ops"), false, "손상 행이 있으면 모른다");
});

test("R10 ops 렌더 - 맡은 소스가 있으면 안내 없음, 0개면 한 번, 읽는 중 · 못 읽음이면 없음", () => {
  const ops = (sources: Read) => agentHtml("ops", { projectId: "p1", sources });
  const mine = ops({ data: { sources: [{ agentId: "agent" }], skipped: 0 }, error: null });
  assert.ok(mine.asked.includes("/api/observe/sources?projectId=p1"), "그 프로젝트의 소스 목록을 읽는다");
  assert.equal((mine.html.match(HINT) ?? []).length, 0, "맡은 소스가 있는데 추가하라고 한다");
  assert.equal((ops({ data: { sources: [{ agentId: "other" }] }, error: null }).html.match(HINT) ?? []).length, 1);
  assert.equal((ops({ data: undefined, error: null }).html.match(HINT) ?? []).length, 0, "읽는 중");
  assert.equal((ops({ data: undefined, error: new Error("403") }).html.match(HINT) ?? []).length, 0, "못 읽음");
});

test("fix1 목록 상한에 닿거나 잘림을 알린 응답은 ops 안내를 숨겨요", () => {
  const sources = Array.from({ length: 500 }, () => ({ agentId: "other" }));
  for (const data of [{ sources, skipped: 0 }, { sources: [], skipped: 0, truncated: true }]) {
    const { html } = agentHtml("ops", { projectId: "p1", sources: { data, error: null } });
    assert.equal((html.match(HINT) ?? []).length, 0, "목록이 완전하다고 확인하지 못했어요");
  }
});

test("fix3 서버가 완전하다고 표시한 500개 목록은 담당 소스 유무를 확인해요", () => {
  const sources = Array.from({ length: 500 }, () => ({ agentId: "other" }));
  const render = (truncated: boolean) => agentHtml("ops", { projectId: "p1", sources: { data: { sources, skipped: 0, truncated }, error: null } }).html;
  assert.equal((render(false).match(HINT) ?? []).length, 1);
  assert.equal((render(true).match(HINT) ?? []).length, 0);
  sources[499] = { agentId: "agent" };
  assert.equal((render(false).match(HINT) ?? []).length, 0);
});

test("fix1 이전 목록이 0개라도 다시 읽는 중에는 ops 안내를 숨겨요", () => {
  for (const flags of [{ reading: true }, { refreshing: true }]) {
    const sources = { data: { sources: [] }, error: null, ...flags };
    const { html } = agentHtml("ops", { projectId: "p1", sources });
    assert.equal((html.match(HINT) ?? []).length, 0, JSON.stringify(flags));
  }
});

test("R10 프로젝트 없는 ops 는 지금처럼 안내, ops 가 아니면 소스 목록을 읽지 않는다", () => {
  const lonely = agentHtml("ops");
  assert.equal((lonely.html.match(HINT) ?? []).length, 1);
  assert.ok(!lonely.asked.some((p) => p?.startsWith("/api/observe/sources")), "프로젝트 없는 ops 가 소스 목록을 읽었다");
  const builder = agentHtml("builder", { projectId: "p1" });
  assert.equal((builder.html.match(HINT) ?? []).length, 0);
  assert.ok(!builder.asked.some((p) => p?.startsWith("/api/observe/sources")));
  const org = readFileSync(new URL("../../ui/src/pages/org.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(org, /\[&_select\]:max-w-md/);
  assert.match(org, /data-testid="agent-brain-editor"/);
});

// #537-11: 소스를 붙일 수 있는 사람은 전체 owner 뿐이다(서버 observe 라우트) - viewer · approver 에게는 할 수 없는 일을 권하지 않는다.
test("R21- 소스 없는 ops 에이전트의 '소스를 추가해 주세요' 띠와 「모니터링 소스 추가」 는 전체 owner 에게만", () => {
  const empty = { data: { sources: [], skipped: 0 }, error: null };
  for (const [who, shown] of [["owner", 1], ["approver", 0], ["viewer", 0]] as const) {
    for (const projectId of ["p1", null]) {
      const { html } = agentHtml("ops", { projectId, sources: empty, person: who });
      assert.equal((html.match(HINT) ?? []).length, shown, `${who} · 프로젝트 ${projectId}`);
      assert.equal((html.match(/모니터링 소스 추가/g) ?? []).length, shown, `${who} · 프로젝트 ${projectId}: 버튼`);
    }
  }
});
