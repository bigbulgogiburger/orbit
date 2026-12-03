import assert from "node:assert/strict";
import test from "node:test";
import * as api from "../../ui/src/lib/api.ts";
import { whyNot, type PermAction } from "../../ui/src/lib/permissions.ts";
import { activityRender } from "../helpers/activity-render.ts";

const agent = { id: "agent", name: "담당", role: "builder", status: "active", projectId: "p", holds: [], brain: "model", reviewBrain: null };
const run = { id: "run", agentId: "agent", status: "succeeded", kind: "manual", startedAt: "2026-12-02T00:00:00Z", refs: {} };
let query: { data?: unknown; error: Error | null };
let canChat: boolean | undefined;
let role: "viewer" | "owner";
const now = Date.parse("2026-12-03T00:00:00Z");
const render = activityRender(now, {
  source: `
    export { AgentPage } from "./src/pages/org";
    export { TooltipProvider } from "./src/components/ui/tooltip";
  `,
  wrapper: "TooltipProvider",
  mocks: {
    "@/lib/api": api,
    "@/hooks/use-api": {
      useNow: () => now,
      useApi: (path: string | null) => ({ reload() {}, ...(path?.startsWith("/api/agents/") ? query : { error: null, data: path?.startsWith("/api/clarify") && canChat !== undefined ? { canChat, sessions: [] } : undefined }) }),
    },
    "@/hooks/use-activity": { useActivity: () => ({ runs: [], connected: false }) },
    "@/hooks/use-permit": { usePermit: () => ({ why: (action: PermAction, projectId?: string) => whyNot(action, { id: "p", role }, {}, projectId) }) },
    "@/hooks/use-directory": { MOOD_TEXT: { idle: "쉬는 중" }, useDir: () => ({
      attention: { items: [] }, moodOf: () => "idle", projectOf: () => ({ name: "프로젝트" }), projects: [{ id: "p" }], agents: [], work: [], agentOf: () => undefined,
    }) },
    "@/components/work-chat": { AgentWorkChat: () => null },
    "@/lib/store": { useStore: () => ({ person: { id: "p", role } }) },
  },
});

test("ORB-514 없는 에이전트는 이전 응답이 남았을 때도 찾지 못했다는 한 화면만 보여요", () => {
  role = "viewer";
  for (const cached of [false, true]) {
    query = { error: new api.ApiError(404, { message: "에이전트가 없어요" }), data: cached ? { agent, runs: [], canManageLook: false } : undefined };
    const html = render("AgentPage", { id: "agent" });
    assert.equal(html.match(/찾지 못했어요/g)?.length, 1);
    assert.match(html, /href="#\/org"/);
    assert.doesNotMatch(html, /확인 못 함|에이전트 상태를 읽지 못했어요|<h1\b/);
  }
  query = { error: new api.ApiError(500, { message: "읽기에 실패했어요" }) };
  const failed = render("AgentPage", { id: "agent" });
  assert.match(failed, /확인 못 함/);
  assert.match(failed, /다시 읽기/);
  assert.doesNotMatch(failed, /찾지 못했어요/);
});

test("ORB-514 대화 위임 안내는 실제로 위임할 수 있을 때만 보여요", () => {
  for (const runs of [[], [run]]) {
    query = { error: null, data: { agent, runs, canManageLook: false } };
    for (const [who, allowed, expected] of [["owner", true, true], ["owner", undefined, false], ["viewer", false, false], ["viewer", true, false]] as const) {
      role = who;
      canChat = allowed;
      const status = render("AgentPage", { id: "agent" }).match(/<div role="status"[^>]*>[\s\S]*?<\/div>/)?.[0] ?? "";
      assert.match(status, /<span aria-hidden="true">⏸<\/span>쉬는 중/);
      assert.equal(/대화로[^<]*위임/.test(status), expected, `${who}/${allowed}/${runs.length}`);
      assert.equal(/이 에이전트에게 위임/.test(status), who === "owner" && allowed !== true && runs.length === 0);
    }
  }
});
