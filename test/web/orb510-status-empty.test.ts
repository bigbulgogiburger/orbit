import assert from "node:assert/strict";
import test from "node:test";
import { SHARED_STATUS } from "../../ui/src/lib/labels.ts";
import { allowedProjects, whyNot, whyNotCreate, type CreateWhat, type PermAction } from "../../ui/src/lib/permissions.ts";
import { activityRender } from "../helpers/activity-render.ts";

let role = "owner";
let data: Record<string, unknown> = {};
let myRoles: Record<string, string> = {};
const now = Date.parse("2026-12-03T00:00:00Z");
const render = activityRender(now, {
  source: `
    export { GoalsPage } from "./src/pages/goals";
    export { TrackersPage } from "./src/pages/trackers";
    export { ChannelsPage } from "./src/pages/channels";
    export { OrgPage } from "./src/pages/org";
    export { TooltipProvider } from "./src/components/ui/tooltip";
  `,
  wrapper: "TooltipProvider",
  mocks: {
    "@/hooks/use-api": { useNow: () => now, useApi: (path: string) => ({ data: data[path], error: null }) },
    "@/hooks/use-activity": { useActivity: () => ({ runs: [], connected: false }), useActivityClock: () => now },
    "@/hooks/use-permit": { usePermit: () => ({
      why: (action: PermAction, projectId?: string) => whyNot(action, { id: "p", role }, myRoles, projectId),
      whyCreate: (what: CreateWhat) => whyNotCreate(what, { id: "p", role }, myRoles, ["p"]),
      projectsFor: () => allowedProjects("manage", { id: "p", role }, myRoles, ["p"]),
    }) },
    "@/hooks/use-directory": { MOOD_TEXT: { idle: "쉬는 중" }, useDir: () => ({ myRoles, projects: [{ id: "p", name: "프로젝트" }], agents: [], moodOf: () => "idle", projectOf: () => null }) },
    "@/lib/store": { useStore: () => ({ person: { id: "p", role } }) },
  },
});

const empty = { "/api/goals": { roots: [] }, "/api/trackers": { trackers: [] }, "/api/channels": { channels: [] }, "/api/people": { people: [] } };
const pages = [
  ["GoalsPage", "목표가 없어요", "목표 만들기"],
  ["TrackersPage", "아직 붙은 트래커가 없어요", "트래커 붙이기"],
  ["ChannelsPage", "아직 알림 채널이 없어요", "알림 채널 추가"],
] as const;

for (const [page, title, button] of pages) {
  test(`ORB-510 ${page} 빈 목록에서 권한 있는 사람만 버튼을 쓸 수 있어요`, () => {
    data = empty;
    for (role of ["owner", "viewer"]) {
      myRoles = role === "viewer" ? { p: "owner" } : {};
      const html = render(page, {});
      assert.ok(html.includes(title));
      assert.doesNotMatch(html, /class="[^"]*\bsurface\b/);
      const buttons = html.match(/<button\b[^>]*>[\s\S]*?<\/button>/g)?.filter((markup) => markup.includes(button)) ?? [];
      assert.equal(buttons.length, role === "owner" ? 1 : 0);
      if (role === "owner") {
        assert.ok(html.indexOf(title) < html.indexOf(buttons[0]!));
        assert.match(buttons[0]!, /data-variant="outline"/);
      }
    }
  });
}

test("ORB-510 목표 완료와 조직도의 켜짐·보류는 공용 표를 써요", () => {
  role = "owner";
  const agent = { id: "agt", name: "빌더", brain: "model", role: "builder", projectId: null, status: "active", holds: [], reports: [] };
  data = {
    "/api/goals": { roots: [{ id: "g", title: "목표 하나", status: "done", total: 1, done: 1, blocked: 0, children: [] }] },
    "/api/org": { roots: [agent, { ...agent, id: "agt-held", holds: ["heartbeat-stuck"] }] },
  };
  const goals = render("GoalsPage", {});
  assert.match(goals, />목표 하나<\/span>/);
  assert.doesNotMatch(goals, /목표가 없어요/);
  const org = render("OrgPage", { presetProject: "" });
  for (const [key, html] of [["done", goals], ["enabled", org], ["held", org]] as const) {
    const { sym, text, tone } = SHARED_STATUS[key];
    assert.match(html, new RegExp(`bg-${tone}-soft text-${tone}[^>]*><span aria-hidden="true">${sym}</span>${text}`));
  }
  assert.doesNotMatch(org, />◇<\/span>켜짐/);
  assert.equal(new Set(Object.values(SHARED_STATUS).map(({ sym }) => sym)).size, Object.keys(SHARED_STATUS).length);
});
