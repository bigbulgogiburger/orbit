import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test, { after } from "node:test";
import { createAgent } from "../../src/org/agents.ts";
import { addPerson, createProject, setMember } from "../../src/org/projects.ts";
import { createWork } from "../../src/org/work.ts";
import type { WorkDetail } from "../../ui/src/lib/types.ts";
import { activityRender } from "../helpers/activity-render.ts";
import { cleanup, client, login, memApp, serve } from "./helpers.ts";

const iso = "2026-11-26T00:00:00.000Z";
const now = Date.parse(iso);
const workPage = readFileSync(new URL("../../ui/src/pages/work.tsx", import.meta.url), "utf8");
const tooltip = 'export { TooltipProvider } from "@/components/ui/tooltip";';
const requireUi = createRequire(new URL("../../ui/package.json", import.meta.url));

after(cleanup);

test("ORB-459: 고른 담당만 저장하고 다시 읽어요. 보는 계정은 이유와 함께 막혀요", async () => {
  const app = memApp();
  const owner = addPerson(app, { name: "주인" }, "test");
  const approver = addPerson(app, { name: "담당 변경자", role: "approver" }, "test");
  const viewer = addPerson(app, { name: "조회자", role: "viewer" }, "test");
  const project = createProject(app, { name: "이슈 프로젝트" }, "test");
  setMember(app, project.id, approver.id, "approver", "test");
  const oldAgent = createAgent(app, { name: "old-agent", projectId: project.id, role: "builder", brain: "fake" }, "test");
  const newAgent = createAgent(app, { name: "new-agent", projectId: project.id, role: "builder", brain: "fake" }, "test");
  const item = createWork(app, { projectId: project.id, title: "담당만 변경할 이슈", assigneeAgentId: oldAgent.id }, "test");
  const server = await serve(app);
  const reader = client(server, await login(app, server, owner.id));
  const editor = client(server, await login(app, server, approver.id));
  const readOnly = client(server, await login(app, server, viewer.id));
  const path = `/api/work/${item.id}`;
  const readWork = async () => {
    const response = await reader.get(path);
    assert.equal(response.status, 200);
    return response.json as WorkDetail;
  };
  const requested = { version: item.version, assigneeAgentId: newAgent.id };
  assert.equal((await readOnly.patch(path, requested)).status, 403);
  let work = await readWork();
  assert.equal(work.assigneeAgentId, oldAgent.id);
  const agents = [oldAgent, newAgent];
  const directory = { useDir: () => ({
    ready: true, projects: [project], myRoles: { [project.id]: "approver" }, agents,
    projectOf: () => ({ ...project, repos: [] }), leadOf: () => null, moodOf: () => "idle",
    agentOf: (id: string) => agents.find(agent => agent.id === id),
  }) };
  type Action = { onAct(): Promise<unknown>; after(result: unknown): void; ok: string; disabled: boolean };
  const capture = { action: undefined as Action | undefined };
  const runtime = requireUi("react/jsx-runtime");
  const sessionStore = {};
  let person = approver;
  const calls: unknown[] = [];
  const render = activityRender(now, {
    source: `${workPage}\nexport { AssigneeCell, DelegateBox };\n${tooltip}`, wrapper: "TooltipProvider",
    mocks: {
      "@/hooks/use-directory": directory,
      "./use-directory": directory,
      "@/lib/store": { sessionStore, useStore: (store: unknown) => store === sessionStore ? { person } : null },
      "react/jsx-runtime": {
        ...runtime,
        jsx(type: unknown, props: Partial<Action> & { children?: unknown }, key?: string) {
          const { children, onAct, after, ok, disabled } = props;
          if (children === "담당만 바꾸기" && onAct && after && ok !== undefined && disabled !== undefined) {
            capture.action = { onAct, after, ok, disabled };
          }
          return runtime.jsx(type, props, key);
        },
      },
      "@/lib/api": {
        enc: encodeURIComponent,
        async api(method: string, url: string, body: Record<string, unknown>) {
          calls.push({ method, url, body: { ...body } });
          const response = await editor.patch(url, body);
          assert.equal(response.status, 200);
          return response.json;
        },
        post() { assert.fail("담당만 바꾸는 버튼에서 POST 를 보냈어요"); },
      },
    },
  });
  let reading: Promise<WorkDetail> | undefined;
  const box = (pickedAgent: string) => {
    capture.action = undefined;
    return render("DelegateBox", { w: work, pickedAgent, onPickAgent() {}, lastHold: null, onHold() {}, onDone() { reading = readWork(); } });
  };
  assert.doesNotMatch(box(oldAgent.id), /담당만 바꾸기/);
  const assigned = work;
  work = { ...assigned, assigneeAgentId: null };
  assert.match(box(newAgent.id), /이슈에 저장된 담당이 없어요/);
  work = assigned;
  person = viewer;
  // ORB-537-10: 보기 전용 이유는 이슈 머리 한 줄(id work-viewer-why, orb536-537-work R20 이 그 줄을 본다)에만 있고, 꺼진 버튼은 그 줄을 가리킨다
  const viewerBox = box(newAgent.id);
  assert.match(viewerBox, /<button[^>]*disabled=""[^>]*aria-describedby="work-viewer-why"[^>]*>담당만 바꾸기<\/button>/);
  assert.doesNotMatch(viewerBox, /보기만 할 수 있는 계정이에요/);
  person = approver;
  const pending = box(newAgent.id);
  assert.match(pending, /지금 담당은 old-agent예요/);
  const save = capture.action;
  assert.ok(save);
  assert.equal(save.disabled, false, "저장소가 없어도 담당을 저장할 수 있어요");
  assert.match(save.ok, /담당을 바꿨어요/);
  const result = await save.onAct();
  save.after(result);
  assert.ok(reading, "저장 성공 뒤 이슈를 다시 읽어요");
  work = await reading;
  assert.deepEqual(calls, [{ method: "PATCH", url: path, body: requested }]);
  assert.equal(work.assigneeAgentId, newAgent.id);
  assert.equal(work.version, item.version + 1);
  assert.equal(work.status, item.status);
  assert.equal(work.checkoutRunId, null);
  assert.match(render("AssigneeCell", { w: work, picked: null }), /new-agent/);
  assert.doesNotMatch(box(newAgent.id), /담당만 바꾸기|지금 담당은 old-agent/);
  assert.equal((await editor.patch(path, requested)).status, 409);
  const history = await reader.get(`${path}/runs`);
  assert.equal(history.status, 200);
  assert.deepEqual((history.json as { runs: unknown[] }).runs, []);
});

test("ORB-465: 이슈와 실행 기록에서 Orbit 검사·리뷰 요약의 출처를 보여요", () => {
  const r = {
    id: "run-465", kind: "delegate", status: "succeeded", outcome: "candidate",
    summary: "검사 통과. AI 리뷰 지적 2개예요. 결정 카드에서 변경을 보고 정해 주세요.",
    refs: { checkState: "PASS" }, error: null, startedAt: iso, endedAt: iso,
    agentId: null, brain: null, usage: null, costUsd: null, costStatus: "none",
  };
  const options = { wrapper: "TooltipProvider", mocks: { "@/hooks/use-api": { useNow: () => now } } };
  const issue = activityRender(now, { ...options, source: `${workPage}\nexport { DelegateRunRow };\n${tooltip}` });
  const runs = activityRender(now, { ...options, components: ["../pages/runs", "ui/tooltip"] });
  const w = { id: "work-465", projectId: "project-465" };
  for (const html of [issue("DelegateRunRow", { r, w, reload() {} }), runs("RunRows", { runs: [r] })]) {
    assert.match(html, /Orbit 검사·리뷰[\s\S]*검사 통과\. AI 리뷰 지적 2개예요/);
  }
  const waiting = { ...r, status: "running", outcome: null, summary: "" };
  assert.doesNotMatch(issue("DelegateRunRow", { r: waiting, w, reload() {} }), /Orbit 검사·리뷰/);
  assert.doesNotMatch(runs("RunRows", { runs: [waiting] }), /Orbit 검사·리뷰/);
});
