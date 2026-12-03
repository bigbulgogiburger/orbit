import assert from "node:assert/strict";
import test from "node:test";
import { activityRender } from "../helpers/activity-render.ts";
import { permissions, permitMock } from "../helpers/permit-mock.ts";

const project = {
  id: "p", name: "프로젝트", mode: "sm", execLocation: "local", watchBranches: ["main"],
  repos: [{ rootCommit: "root", name: "shop-api", path: "/repo" }],
};

function repoSettings(role: string, projectRole: string | null, canManageMembers: boolean) {
  const person = { id: "reader", role };
  const sessionStore = {};
  const store = { sessionStore, useStore: (key: unknown) => key === sessionStore ? { person } : null };
  const dir = { useDir: () => ({
    projects: [project], people: [], agents: [], myRoles: projectRole ? { p: projectRole } : {},
    attention: { items: [], summary: {} },
  }) };
  const permit = permitMock(store, dir);
  const detail = {
    project, canManageMembers, agents: [], work: [], runs: [], approvals: [],
    members: projectRole ? [{ personId: person.id, name: "테스트 계정", role: projectRole }] : [],
  };
  const render = activityRender(0, {
    source: 'export { ProjectPage } from "./src/pages/projects.tsx";\nexport { TooltipProvider } from "./src/components/ui/tooltip.tsx";',
    wrapper: "TooltipProvider",
    mocks: {
      "@/hooks/use-api": { useApi: (path: string | null) => ({ data: path === "/api/projects/p" ? detail : undefined, reload() {} }) },
      "@/hooks/use-directory": dir, "@/hooks/use-permit": permit, "@/lib/store": store,
    },
  });
  const html = render("ProjectPage", { id: project.id });
  const section = [...html.matchAll(/<section\b[^>]*>[\s\S]*?(?=<section\b|<\/section>)/g)]
    .find(([part]) => /<h2\b[^>]*>저장소<\/h2>/.test(part))?.[0];
  assert.ok(section, "저장소 구역이 보여요");
  const reasons = [...section.matchAll(/<p\b([^>]*)>([^<]*owner[^<]*)<\/p>/g)];
  return { section, reasons, manageWhy: permit.usePermit().why("manage", project.id) };
}

for (const [name, role, projectRole, canManageMembers, expectedWhy] of [
  ["전체 viewer", "viewer", null, false, permissions.WHY_VIEWER],
  ["전체 approver + 프로젝트 viewer", "approver", "viewer", false, permissions.WHY_MANAGE],
  ["화면만 권한을 확인한 경우", "owner", null, false, null],
  ["서버만 권한을 확인한 경우", "approver", "viewer", true, permissions.WHY_MANAGE],
] as const) {
  test(`ORB-489 ${name} · 같은 권한 이유 한 줄을 이어 줘요`, () => {
    const { section, reasons, manageWhy } = repoSettings(role, projectRole, canManageMembers);
    assert.equal(manageWhy, expectedWhy);
    assert.equal(reasons.length, 1, `저장소 구역의 권한 이유 ${reasons.length}줄`);
    const [reason, attrs, message] = reasons[0]!;
    assert.match(message!, /프로젝트 owner|이 프로젝트의 owner/);
    assert.match(message!, /전체 owner/);
    const id = attrs?.match(/\bid="([^"]+)"/)?.[1];
    assert.ok(id, "권한 이유에 연결할 id가 있어요");
    assert.ok(section.indexOf(reason) < section.indexOf("shop-api"), "저장소 목록 위에 이유가 보여요");
    const input = section.match(/<input\b[^>]*\bid="watch-branches"[^>]*>/)?.[0];
    const buttons = [...section.matchAll(/(<button\b[^>]*>)([\s\S]*?)<\/button>/g)];
    const attach = buttons.find(([, , label]) => label?.includes("저장소 붙이기"))?.[1];
    const save = buttons.find(([, , label]) => label === "바꾸기")?.[1];
    for (const control of [input, attach, save]) {
      assert.ok(control, "꺼진 칸과 버튼이 보여요");
      assert.match(control, /\sdisabled=""/);
      assert.ok(control.includes(`aria-describedby="${id}"`), "같은 권한 이유에 연결돼요");
    }
    for (const field of ["repo-branch", "repo-agent"]) {
      const tag = section.match(new RegExp(`<div\\b[^>]*data-testid="${field}"[^>]*>`))?.[0];
      assert.ok(tag?.includes(`aria-describedby="${id}"`), `${field} 읽기 전용 값도 이유에 연결돼요`);
    }
    assert.doesNotMatch(section, /<details\b/);
  });
}

test("ORB-489 전체 owner와 프로젝트 owner는 권한 이유 없이 저장소를 관리해요", () => {
  for (const [role, projectRole] of [["owner", null], ["approver", "owner"]] as const) {
    const { section, reasons, manageWhy } = repoSettings(role, projectRole, true);
    assert.equal(manageWhy, null);
    assert.equal(reasons.length, 0);
    const input = section.match(/<input\b[^>]*\bid="watch-branches"[^>]*>/)?.[0];
    assert.ok(input);
    assert.doesNotMatch(input, /\s(?:disabled|aria-describedby)=/);
    assert.match(section, />기본 branch 바꾸기<\/summary>/);
    assert.match(section, />담당 에이전트 바꾸기<\/summary>/);
    assert.match(section, />위임은 첫째 branch 의 지금 커밋에서 시작해요\./);
    assert.match(section, />지금 branch 와 같아요<\/p>/);
  }
});
