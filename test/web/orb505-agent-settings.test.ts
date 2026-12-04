import assert from "node:assert/strict";
import test from "node:test";
import type { Agent } from "../../ui/src/lib/types.ts";
import { activityRender } from "../helpers/activity-render.ts";

const now = Date.parse("2026-12-03T00:00:00Z");
function settingsHtml(role: string, status: Agent["status"] = "active"): string {
  const agent: Agent = {
    id: "agent", name: "에이전트", title: "", role, projectId: null,
    reportsTo: null, brain: "model", reviewBrain: null, heartbeatSec: 60,
    autoPickup: false, autoStart: false, instructions: "이슈를 확인해 주세요.",
    status, holds: [], look: null, version: 1,
    createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString(),
  };
  const render = activityRender(now, {
    source: 'export { AgentPage } from "./src/pages/org.tsx"; export { TooltipProvider } from "./src/components/ui/tooltip.tsx";',
    wrapper: "TooltipProvider",
    mocks: {
      "@/hooks/use-api": {
        useApi: (path: string | null) => ({
          data: path === `/api/agents/${agent.id}` ? { agent, runs: [], canManageLook: true, reviewBrainKnown: null }
            : path === "/api/brains" ? { brains: [] } : undefined,
          error: null, reload() {},
        }),
        useNow: () => now,
      },
      "@/hooks/use-directory": {
        useDir: () => ({ agents: [], moodOf: () => "idle", projectOf: () => null, attention: { items: [] } }),
        MOOD_TEXT: { idle: "쉬는 중" },
      },
      "@/hooks/use-activity": { useActivity: () => ({ runs: [], connected: false }) },
      "@/hooks/use-permit": { usePermit: () => ({ why: () => null }) }, // ORB-514 R34: 대화 위임 안내 전에 결정 권한을 본다
      "@/lib/store": { useStore: () => null },
    },
  });
  const settings = render("AgentPage", { id: agent.id })
    .match(/<section\b[^>]*>(?:(?!<\/section>)[\s\S])*?<h2\b[^>]*>설정<\/h2>[\s\S]*?<\/section>/)?.[0];
  assert.ok(settings, "설정 상자가 있어야 해요");
  return settings;
}

// 이 화면에서는 상자와 각 칸이 div로 묶여 있어 바로 아래에 있는 묶음을 확인할 수 있다.
function childDivs(markup: string): string[] {
  const inner = markup.slice(markup.indexOf(">") + 1, markup.lastIndexOf("</"));
  const children: string[] = [];
  let depth = 0;
  let start = 0;
  for (const tag of inner.matchAll(/<div\b[^>]*>|<\/div>/g)) {
    if (tag[0] === "</div>") {
      if (--depth === 0) children.push(inner.slice(start, tag.index + tag[0].length));
    } else if (depth++ === 0) {
      start = tag.index;
    }
  }
  return children;
}

for (const role of ["lead", "builder"]) {
  test(`ORB-505 ${role}: 위쪽은 큰 화면에서 두 칸, 지침과 모델은 아래 전폭`, () => {
    const settings = settingsHtml(role);
    const [, body] = childDivs(settings);
    assert.ok(body);
    const [grid, instructions, model] = childDivs(body);
    assert.ok(grid && instructions && model, "설정에 위쪽 두 칸과 아래 지침·모델이 있어야 해요");
    const classes = grid.match(/^<div class="([^"]+)"/)?.[1]?.split(" ");
    assert.deepEqual(classes?.filter((token) => token === "grid" || token.includes("grid-cols-")), ["grid", "grid-cols-1", "lg:grid-cols-2"]);

    const columns = childDivs(grid);
    assert.equal(columns.length, 2);
    const [reportsTo, switches] = columns;
    assert.ok(reportsTo && switches);
    assert.match(reportsTo, /<select[^>]*id="agent-reports-to"/);
    assert.match(reportsTo, />보고 대상 저장<\/button>/);
    assert.match(switches, /^<div[^>]*data-testid="pickup-switches"/);
    assert.match(switches, /role="checkbox"[^>]*id="agent-auto-start"|id="agent-auto-start"[^>]*role="checkbox"/);
    assert.match(instructions, /^<div[^>]*data-testid="instructions-editor"[^>]*>.*<textarea[^>]*id="agent-instructions"/s);
    assert.match(model, /^<div[^>]*data-testid="agent-brain-editor"[^>]*>.*<select[^>]*id="agent-brain"/s);

    const hint = "담당 에이전트만 쓸 수 있는 설정이에요";
    assert.doesNotMatch(settings, /<dt[^>]*>새 이슈 스스로 가져오기<\/dt>/);
    assert.equal(settings.split(hint).length - 1, role === "lead" ? 0 : 1);
    if (role === "lead") {
      assert.match(switches, /role="checkbox"[^>]*id="agent-auto-pickup"|id="agent-auto-pickup"[^>]*role="checkbox"/);
    } else {
      assert.doesNotMatch(settings, /id="agent-auto-pickup"/);
      assert.ok(switches.includes(hint));
    }
  });
}

test("ORB-505 은퇴한 비담당은 스위치 칸에서 작동하지 않는 이유를 한 번 안내해요", () => {
  const settings = settingsHtml("builder", "retired");
  assert.equal(settings.split("은퇴해서 이 설정은 작동하지 않아요").length - 1, 1);
  assert.match(settings, /data-testid="pickup-switches"[\s\S]*은퇴해서 이 설정은 작동하지 않아요/);
});
