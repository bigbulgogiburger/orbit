// ORB-300 화면 - 프로젝트 무인 실행 안내·일감 스스로 집기 안내가 서버 응답(같은 규칙)에서 나오고, 배포 막힘(push 안 한 커밋·모두 멈춤)에
// 다음 길 버튼·카드 안 이유가 남고, 모두 멈춤 안내가 쉬운 말·'배포도 멈춰요'이고, 관측 원천 카드가 진단 시작 방식을 말한다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { createLocation, setProjectLocation } from "../../src/exec/store.ts";
import { createAgent } from "../../src/org/agents.ts";
import { createWork } from "../../src/org/work.ts";
import { deployNextSteps } from "../../ui/src/lib/deploy-text.ts";
import { pickedBy } from "../../ui/src/lib/pickup.ts";
import { diagnoseStartText } from "../../ui/src/lib/observe.ts";
import { world } from "../heartbeat/helpers.ts";
import { cleanup, client, login, serve } from "./helpers.ts";

after(cleanup);
const read = (p: string): string => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");

test("ORB-300 API: 프로젝트 상세의 unattended 는 docker 격리 실행 환경을 '있음'으로, 이슈 상세의 pickup 은 직속 담당 이슈를 '리드가 집음'으로", async () => {
  const w = world({ agent: { autoPickup: true, brain: "fake" } });
  createLocation(w.app, { kind: "docker", name: "box", config: { image: "node:22" } }, "test");
  setProjectLocation(w.app, w.project.id, "box", "test");
  const ops = createAgent(w.app, { name: "ops-watch", projectId: w.project.id, role: "ops", reportsTo: w.lead.id, brain: "fake" }, "test");
  const item = createWork(w.app, { projectId: w.project.id, title: "모니터링 이슈", assigneeAgentId: ops.id }, "observe");
  const ws = await serve(w.app);
  const c = client(ws, await login(w.app, ws, w.owner.id));
  const p = (await c.get(`/api/projects/${w.project.id}`)).json as { unattended?: { isolated: boolean; checks: { ok: boolean }; delegate: { ok: boolean; reason: string } } };
  assert.equal(p.unattended?.isolated, true, "docker 격리 실행 환경 프로젝트인데 격리 실행 환경이 없다고 말한다");
  assert.equal(p.unattended?.checks.ok, true);
  assert.equal(p.unattended?.delegate.ok, false);
  assert.match(p.unattended?.delegate.reason ?? "", /모델이 이 PC 에서 돌아요/);
  const wk = (await c.get(`/api/work/${item.id}`)).json as { pickup?: { by: string | null; why: string | null } };
  assert.deepEqual(wk.pickup, { by: w.lead.id, why: null });
});

test("ORB-300 화면 배선: 프로젝트 화면은 서버 unattended 줄을, 이슈 담당 칸은 pickup 줄과 「담당에게 위임」 길을 그린다", () => {
  const projects = read("ui/src/pages/projects.tsx");
  assert.match(projects, /d\.unattended \? <UnattendedLines u=\{d\.unattended\} \/>/);
  assert.match(projects, /격리 실행 환경이 있어요/);
  const work = read("ui/src/pages/work.tsx");
  assert.match(work, /<PickupLine pickup=\{w\.pickup\} \/>/);
  assert.match(work, /focusSection\(DELEGATE_START_ID\)/);
  assert.match(work, /<div id=\{DELEGATE_START_ID\}/);
});

test("ORB-300 Z-09·Z-38 deployNextSteps: push 안 한 커밋은 그 저장소 merge 화면, 모두 멈춤은 하트비트, 모르는 코드는 길을 지어내지 않는다", () => {
  // ORB-318 Z-09: 「원격으로 push」는 병합한 범위 화면에만 있다 - 서버가 준 병합 범위로 잇고, 모르면 버튼 없는 기본 범위로 보내지 않는다
  const H = (c: string) => c.repeat(40);
  assert.deepEqual(deployNextSteps("COMMIT_NOT_ON_REMOTE", { projectId: "p 1", repoRoot: "abc", merged: { mergedHead: H("a"), mergedBase: H("b") } }), [{ text: "merge 화면에서 원격으로 push", href: `#/projects/p%201/repos/abc?head=${H("a")}&base=${H("b")}` }]);
  assert.deepEqual(deployNextSteps("COMMIT_NOT_ON_REMOTE", { projectId: "p 1", repoRoot: "abc" }), [], "merge 범위를 모르는데 기본 범위로 보냈다");
  assert.deepEqual(deployNextSteps("COMMIT_NOT_ON_REMOTE", { projectId: "p1" }), [], "저장소를 모르는데 길을 지어냈다");
  assert.deepEqual(deployNextSteps("ESTOP"), [{ text: "하트비트에서 모두 멈춤 풀기", href: "#/heartbeat" }]);
  assert.deepEqual(deployNextSteps("BUDGET_UNSET"), [{ text: "예산 정하러 가기", href: "#/budget" }]);
  assert.deepEqual(deployNextSteps("SOMETHING_ELSE"), []);
  assert.deepEqual(deployNextSteps(null), []);
});

test("ORB-300 Z-09·Z-38 배선: 카드 받기 칸은 막힘 코드로 다음 길 버튼을, 배포 카드는 적용 실패 이유를 카드 안에 남긴다(성공하면 지움)", () => {
  const deploy = read("ui/src/components/deploy.tsx");
  assert.match(deploy, /setErrorCode\(e instanceof ApiError\?e\.hint:null\)/);
  assert.match(deploy, /deployNextSteps\(errorCode,\{projectId,repoRoot:rootCommit,merged:errorDetail\}\)/);
  const action = read("ui/src/lib/one-act-card.ts");
  assert.match(action, /\/api\/deploy\/cards\/[\s\S]*\/apply[\s\S]*catch \(e\)[\s\S]*refused\(e, false, mode === "deploy" \? card : undefined\)/);
  assert.match(action, /deployNextSteps\(error\.hint, \{/);
  const result = read("ui/src/components/one-act.tsx");
  assert.match(result, /state\.status === "failed" \? "alert"/);
  assert.match(result, /refusal\?\.feedback\?\.steps\?\.map/);
  assert.match(result, /state\.status === "done" && copy\.tone !== "warn"/);
});

test("ORB-300 6 모두 멈춤 안내: 'ESTOP 파일'·'설정 폴더' 같은 내부 말이 없고, 멈춤 확인창에 '배포도 멈춰요'", () => {
  const hb = read("ui/src/pages/heartbeat.tsx");
  assert.doesNotMatch(hb, /ESTOP 파일|설정 폴더/);
  assert.match(hb, /confirmTitle="모두 멈출까요\?"\s+confirm="[^"]*배포도 멈춰요/);
  assert.doesNotMatch(read("src/heartbeat/estop.ts").match(/const BROKEN_PROBLEM = "[^"]*"/)?.[0] ?? "", /ESTOP 파일/);
});

test("ORB-300 7 모니터링 소스 카드: 진단 시작 방식 한 줄 - 자동이면 조건까지, 아니면(모름 포함) 사람 버튼", () => {
  assert.equal(diagnoseStartText(true), "진단은 새 에러를 볼 때 저절로 시작해요. 무인 실행 조건이 있어야 돌아요.");
  assert.equal(diagnoseStartText(false), "진단은 이슈 화면에서 「진단」을 누를 때 시작해요.");
  assert.equal(diagnoseStartText(undefined), diagnoseStartText(false), "값을 모르는데 자동이라 말했다");
  assert.match(read("ui/src/pages/observe.tsx"), /data-testid="diagnose-start">\s*\{diagnoseStartText\(s\.autoDiagnose\)\}/);
});

test("ORB-300 담당 칸 '집음:'은 카드를 낸 에이전트(집은 리드) - 일할 담당과 다를 수 있고, 사람이 낸 카드는 예전처럼 카드의 에이전트", () => {
  const card = (status: string, createdBy: string) => ({ id: "apr-1", status, payload: { agentId: "agt-ops" }, createdBy });
  assert.equal(pickedBy([card("open", "agent:agt-lead")])?.agentId, "agt-lead");
  assert.equal(pickedBy([card("open", "person:psn-1")])?.agentId, "agt-ops");
  assert.equal(pickedBy([card("applied", "agent:agt-lead")], [{ approvalId: "apr-1", agentId: "agt-ops", claimedAt: null }])?.agentId, "agt-lead");
  assert.equal(pickedBy([], [{ approvalId: "apr-x", agentId: "agt-ops", claimedAt: null }])?.agentId, "agt-ops");
});
