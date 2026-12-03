// ORB-240 - 만든 뒤에도 리드의 '스스로 집기·바로 시작'을 켤 수 있다: 화면 스위치(리드에게만, 권한 없으면 꺼짐+이유) → 서버 PATCH → 다음 하트비트에 착수 카드.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { listApprovals } from "../../src/approvals/approvals.ts";
import { REQUIRED_ADMISSIONS, hasAdmission, registerAdmission, workerOf } from "../../src/core/hooks.ts";
import { reconcile } from "../../src/heartbeat/index.ts";
import { createAgent, getAgent, updateAgent, type Agent } from "../../src/org/agents.ts";
import { addPerson, type Project } from "../../src/org/projects.ts";
import { createWork, getWork } from "../../src/org/work.ts";
import { syncInstructions } from "../../ui/src/lib/clarify.ts";
import { world } from "../heartbeat/helpers.ts";
import { cleanup, client, login, memApp, serve } from "./helpers.ts";

for (const n of new Set(Object.values(REQUIRED_ADMISSIONS).flat())) if (!hasAdmission(n)) registerAdmission(n, () => ({ ok: true }));
after(cleanup);

test("ORB-240 turning auto-pickup on after creation sticks on re-read and the next heartbeat raises a start card", async () => {
  assert.notEqual(workerOf("delegate"), undefined, "통합본에 위임 일꾼이 없다");
  const w = world(); // 만들 때 스스로 집기를 켜지 않은 리드
  const item = createWork(w.app, { projectId: w.project.id, title: "위임할 일" }, "test");
  await reconcile(w.app);
  assert.equal(listApprovals(w.app, { kind: "delegate-start", status: ["open"] }).length, 0, "준비: 꺼진 리드는 집지 않아야 한다");
  const a = getAgent(w.app, w.lead.id);
  updateAgent(w.app, a.id, a.version, { autoPickup: true }, "person:owner"); // 화면 스위치가 부르는 PATCH 와 같은 함수
  assert.equal(getAgent(w.app, w.lead.id).autoPickup, true, "다시 읽으니 꺼져 있다");
  assert.equal(getAgent(w.app, w.lead.id).autoStart, false, "스스로 집기만 켰는데 바로 시작도 켜졌다");
  await reconcile(w.app);
  assert.equal(listApprovals(w.app, { kind: "delegate-start", status: ["open"] }).length, 1, "켠 뒤 하트비트에 착수 카드가 없다");
  assert.equal(getWork(w.app, item.id).status, "todo", "카드 적용 전인데 시작됐다");
});

test("ORB-240 only people who may manage the agent can flip it - a viewer gets 403 and sees canManageLook false", async () => {
  const app = memApp();
  const ws = await serve(app);
  const owner = addPerson(app, { name: "주인" }, "test");
  const viewer = addPerson(app, { name: "보기", role: "viewer" }, "test");
  const o = client(ws, await login(app, ws, owner.id));
  const v = client(ws, await login(app, ws, viewer.id));
  const p = (await o.post("/api/projects", { name: "알파" })).json as Project;
  const lead = createAgent(app, { name: "lead", role: "lead", projectId: p.id }, "test");
  assert.equal(((await v.get(`/api/agents/${lead.id}`)).json as { canManageLook: boolean }).canManageLook, false);
  assert.equal((await v.patch(`/api/agents/${lead.id}`, { version: lead.version, autoPickup: true })).status, 403);
  assert.equal(((await o.get(`/api/agents/${lead.id}`)).json as { canManageLook: boolean }).canManageLook, true);
  const r = await o.patch(`/api/agents/${lead.id}`, { version: lead.version, autoPickup: true });
  assert.equal(r.status, 200);
  assert.equal((r.json as Agent).autoPickup, true);
  // 낡은 판으로 보내면 덮지 않는다 - 화면은 "새로 읽기".
  assert.equal((await o.patch(`/api/agents/${lead.id}`, { version: lead.version, autoStart: true })).status, 409);
});

test("ORB-240 the agent page has the two switches for leads only, PATCHes with the version, keeps start behind pickup and shows why when locked", () => {
  const src = readFileSync(new URL("../../ui/src/pages/org.tsx", import.meta.url), "utf8");
  assert.match(src, /\{lead && <PickupSwitches key=\{`pickup:\$\{a\.id\}:\$\{a\.version\}`\} agent=\{a\} canManage=\{q\.data\.canManageLook && a\.status !== "retired"\}/); // 이름표 접두 - ORB-288
  assert.match(src, /await api\("PATCH", `\/api\/agents\/\$\{enc\(agent\.id\)\}`, \{ version: agent\.version, \.\.\.patch \}\);/);
  assert.match(src, /flip: \(v\) => void save\(v \? \{ autoPickup: true \} : \{ autoPickup: false, autoStart: false \}/, "스스로 집기를 꺼도 바로 시작이 남는다");
  assert.match(src, /disabled: why !== null \|\| busy \|\| \(!agent\.autoPickup && !agent\.autoStart\)/, "스스로 집기 없이 바로 시작을 켤 수 있다");
  assert.match(src, /바꿀 권한이 없어요 - 이 프로젝트의 관리자나 전체 owner 가 켤 수 있어요/);
  assert.match(src, /<Checkbox id=\{r\.id\}[^>]*checked=\{r\.on\} disabled=\{r\.disabled\} onCheckedChange=/);
  assert.match(src, /if \(isConflict\(e\)\) setConflict\(true\);/);
  // 담당이 아니면 스위치 칸에서 스스로 가져오지 않는 이유를 안내한다.
  assert.match(src, /data-testid="pickup-switches">\s*<p[^>]*>\{WORK_START_LABELS\.group\}<\/p>\s*\{startOnly && <p[^>]*>새 이슈를 스스로 가져오지 않아요\. \{pickupHint\}\.<\/p>\}/);
});

test("ORB-240 Codex r1·r2 - a switch save (version bump) keeps unsaved instructions, my own save is not a conflict, someone else's change while I type is", () => {
  const src = readFileSync(new URL("../../ui/src/pages/org.tsx", import.meta.url), "utf8");
  assert.match(src, /<InstructionsEditor key=\{a\.id\} agent=\{a\} refresh=\{refresh\} \/>/, "편집기가 판마다 다시 그려져 쓰던 글이 사라진다");
  assert.match(src, /const next = syncInstructions\(\{ base, text \}, server\);/);
  assert.match(src, /disabled=\{!dirty \|\| left < 0 \|\| conflict\}/, "지침이 바뀐 걸 알고도 덮어쓸 수 있다");
  // 스위치 저장 - 판만 올라가고 지침은 그대로: 쓰던 글 유지, 충돌 아님.
  assert.deepEqual(syncInstructions({ base: "A", text: "A 고치는 중" }, "A"), { base: "A", text: "A 고치는 중", conflict: false });
  // 내 지침 저장 성공 - 서버 글 = 화면 글: 충돌 아님, 다음 편집·저장 가능.
  assert.deepEqual(syncInstructions({ base: "A", text: "B" }, "B"), { base: "B", text: "B", conflict: false });
  // 남이 바꿈 · 나는 안 고침 - 새 글을 받는다.
  assert.deepEqual(syncInstructions({ base: "A", text: "A" }, "C"), { base: "C", text: "C", conflict: false });
  // 남이 바꿈 · 나는 쓰는 중 - 덮지 않고 충돌.
  assert.deepEqual(syncInstructions({ base: "A", text: "B" }, "C"), { base: "C", text: "B", conflict: true });
});
