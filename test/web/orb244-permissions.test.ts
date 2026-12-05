// ORB-244 권한별 버튼 - 화면의 공통 판단(ui/src/lib/permissions.ts)이 서버 규칙(viewer 막기·mustOwner·mustApprove·mustManage)과 같은 표인지,
// 입구들(위 막대·⌘K·만들기 창·각 화면)이 그 판단 하나를 쓰는지, 서버가 화면에 필요한 값(myRoles·answerBy)을 주고 403 은 그대로인지.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { issueApproval, registerApprovalKind } from "../../src/approvals/approvals.ts";
import { addPerson, createProject, setMember } from "../../src/org/projects.ts";
import { decideWhy } from "../../ui/src/lib/decision.ts";
import { MEMBER_ROLE } from "../../ui/src/lib/labels.ts";
import { WHY_DECIDE, WHY_MANAGE, WHY_NO_PROJECT_MANAGE, WHY_OWNER, WHY_CREATE_SCOPED, WHY_UNKNOWN, WHY_VIEWER, allowedProjects, answererText, applierText, canCreate, isViewerWhy, whyNot, whyNotCreate } from "../../ui/src/lib/permissions.ts";
import { cleanup, client, login, memApp, serve } from "./helpers.ts";

after(cleanup);

// 소스 연결만 본다 - 실제 401·404·403 응답은 authz.test.ts·bm-dr-changes.test.ts 가 서버를 띄워 확인한다.
test("DR changes 두 읽기의 소스 연결: 두 GET 길이 있고, 그 프로젝트에 붙은 저장소만(repoOf)·승인된 저장소만(findApproved)·rev 모양 검사(safeRev)를 거친다", () => {
  const api = readFileSync(new URL("../../src/web/api/merge.ts", import.meta.url), "utf8");
  for (const suffix of ["changes", "changes/patch"]) assert.ok(api.includes(`route("GET", "/api/projects/:id/repos/:root/${suffix}"`));
  const reader = readFileSync(new URL("../../src/web/changes.ts", import.meta.url), "utf8");
  assert.match(reader, /repoOf\(app, project, root\)/);
  assert.match(reader, /findApproved\(readConfig\(app.home\), root, repo.path\)/);
  assert.match(reader, /safeRev\(head\)/);
});

const ui = (p: string) => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const owner = { id: "o", role: "owner" };
const approver = { id: "a", role: "approver" };
const viewer = { id: "v", role: "viewer" };

test("ORB-244 판단 표: 전체 owner 는 모두, viewer 는 아무것도(누구에게 부탁할지 이유)", () => {
  for (const a of ["change", "owner", "createProject", "decide", "manage"] as const) {
    assert.equal(whyNot(a, owner, null, "p1"), null, a);
    assert.equal(whyNot(a, owner, null, null), null, a);
    assert.equal(whyNot(a, viewer, { p1: "owner" }, "p1"), WHY_VIEWER, a);
  }
  assert.match(WHY_VIEWER, /전체 owner에게 역할을 부탁해 주세요/);
  assert.match(WHY_OWNER, /owner 에게 부탁해 주세요/);
});

// #537-10: 화면 위 한 줄로 모을 이유는 viewer 의 이유뿐 - 다른 사람의 서로 다른 이유(결정 · 관리 · 모름)는 칸마다 그대로 둔다
test("R20- isViewerWhy: viewer 가 받는 이유만 참, 다른 역할의 이유 · 이유 없음은 거짓", () => {
  for (const a of ["change", "owner", "createProject", "decide", "manage"] as const) assert.equal(isViewerWhy(whyNot(a, viewer, null, "p1")), true, a);
  const approver = { id: "a", role: "approver" };
  for (const why of [null, undefined, WHY_DECIDE, WHY_MANAGE, WHY_OWNER, WHY_UNKNOWN, whyNot("decide", approver, {}, "p1"), whyNot("decide", owner, null, "p1")]) assert.equal(isViewerWhy(why), false, String(why));
});

test("ORB-244 판단 표: 전체 approver - 결정은 구성원 owner·approver 만, 관리는 구성원 owner 만, 프로젝트 없는 관리는 못 함", () => {
  const roles = { p1: "owner", p2: "approver", p3: "viewer" };
  assert.equal(whyNot("decide", approver, roles, "p1"), null);
  assert.equal(whyNot("decide", approver, roles, "p2"), null);
  assert.equal(whyNot("decide", approver, roles, "p3"), WHY_DECIDE);
  assert.equal(whyNot("decide", approver, roles, "p4"), WHY_DECIDE, "구성원 아님");
  assert.equal(whyNot("decide", approver, roles, null), null, "프로젝트 없는 결정(목표·모델 연결 확인)은 전체 approver 도");
  assert.equal(whyNot("manage", approver, roles, "p1"), null);
  assert.equal(whyNot("manage", approver, roles, "p2"), WHY_MANAGE);
  assert.equal(whyNot("manage", approver, roles, null), WHY_NO_PROJECT_MANAGE);
  assert.equal(whyNot("owner", approver, roles), WHY_OWNER);
  assert.equal(whyNot("createProject", approver, roles), null, "서버 POST /api/projects 는 viewer 만 막는다");
  for (const w of [WHY_DECIDE, WHY_MANAGE, WHY_NO_PROJECT_MANAGE]) assert.match(w, /부탁해 주세요$/);
});

test("ORB-244 reject: 내 역할을 아직 못 읽었거나 사람을 모르면 켜지 않는다(fail-closed)", () => {
  assert.equal(whyNot("decide", approver, null, "p1"), WHY_UNKNOWN);
  assert.equal(whyNot("manage", approver, undefined, "p1"), WHY_UNKNOWN);
  assert.notEqual(whyNot("change", null, {}), null);
  assert.notEqual(whyNot("change", { id: "x", role: "이상한역할" }, {}), null);
  assert.equal(decideWhy(approver, undefined), WHY_UNKNOWN);
  assert.equal(decideWhy(viewer, [{ personId: "v", role: "owner" }]), WHY_VIEWER);
  assert.equal(decideWhy(approver, [{ personId: "a", role: "viewer" }]), WHY_DECIDE);
  assert.equal(decideWhy(approver, [{ personId: "a", role: "approver" }]), null);
});

test("ORB-244 메뉴: 만들기 항목은 어디서든 할 수 있을 때만 - approver 는 관리하는 프로젝트가 있어야 저장소·에이전트", () => {
  const ids = ["p1", "p2"];
  const show = (p: typeof owner | null, roles: Record<string, string> | null) => (["work", "repo", "project", "agent", "goal", "brain", "person"] as const).filter((w) => canCreate(w, p, roles, ids));
  assert.deepEqual(show(owner, {}), ["work", "repo", "project", "agent", "goal", "brain", "person"]);
  assert.deepEqual(show(viewer, { p1: "owner" }), []);
  assert.deepEqual(show(approver, {}), ["project", "goal"], "구성원이 아닌 approver");
  assert.deepEqual(show(approver, { p2: "approver" }), ["work", "project", "goal"]);
  assert.deepEqual(show(approver, { p1: "owner" }), ["work", "repo", "project", "agent", "goal"]);
  assert.deepEqual(show(approver, null), ["project", "goal"], "역할 모름은 프로젝트 일을 열지 않는다");
  assert.equal(whyNotCreate("agent", approver, {}, ids), WHY_CREATE_SCOPED);
  assert.equal(whyNotCreate("repo", approver, null, ids), WHY_UNKNOWN);
  assert.equal(whyNotCreate("repo", viewer, {}, ids), WHY_VIEWER);
  assert.equal(whyNotCreate("project", approver, {}, ids), null);
  assert.deepEqual(allowedProjects("manage", approver, { p1: "owner", p2: "approver" }, ids), ["p1"]);
  assert.deepEqual(allowedProjects("decide", approver, { p1: "owner", p2: "approver" }, ids), ["p1", "p2"]);
});

test("ORB-244 카드: 답할 사람·적용할 사람을 글로 - 관리 카드(무인 실행)는 프로젝트 owner·전체 owner", () => {
  // ORB-296 S16: 한국어 뜻을 앞에, 원래 역할은 괄호로
  assert.equal(answererText("manage", "p1"), "이 프로젝트 관리자(프로젝트 owner)·전체 owner");
  assert.equal(answererText("manage", null), "전체 owner");
  assert.equal(answererText("approve", "p1"), "이 프로젝트에서 결정할 수 있는 사람(owner·approver)·전체 owner");
  assert.match(answererText("approve", "p1"), /approver/);
  assert.match(answererText(undefined, "p1"), /approver/, "모르는 종류는 결정 권한으로");
  assert.equal(applierText("brain-permission", null), "전체 owner");
  assert.match(MEMBER_ROLE.owner!, /^프로젝트 owner/, "구성원 역할 이름이 전체 owner 로 오해되지 않게");
});

test("ORB-244 같은 판단: 위 막대·⌘K·홈 피드·프로젝트·조직도·만들기 창이 usePermit 하나를 쓴다", () => {
  for (const f of ["components/topbar.tsx", "components/command-palette.tsx", "components/create-dialogs.tsx", "pages/home.tsx", "pages/projects.tsx", "pages/org.tsx"]) assert.match(ui(f), /usePermit\(\)/, f);
  const topbar = ui("components/topbar.tsx");
  assert.match(topbar, /NEW_ITEMS\.filter\(\(it\) => permit\.canCreate\(it\.what\)\)/);
  assert.match(topbar, /if \(items\.length === 0 && deployable\.length === 0\) return null;/);
  for (const w of ["work", "repo", "project", "agent", "goal", "brain", "person"]) assert.match(ui("components/command-palette.tsx"), new RegExp(`\\{can\\("${w}"\\) && \\(`), w);
  const home = ui("pages/home.tsx");
  assert.match(home, /permit\.canCreate\("repo"\) \?/);
  // 에이전트 빈 상태(ORB-247 AgentEmpty 와 합침): 만들 수 없으면 버튼 대신 이유 한 줄 - 홈·프로젝트 상세·조직도
  assert.match(home, /const agentWhy = permit\.whyCreate\("agent"\);[\s\S]*<HomeAgentEmpty brains=\{brains\} why=\{agentWhy\} \/>/);
  assert.match(ui("pages/projects.tsx"), /!lead \? <Button[^>]*disabled=\{manageWhy !== null\}[^>]*onClick=\{\(\) => openCreate\("agent", \{ projectId: p\.id \}\)\}/);
  assert.match(ui("pages/org.tsx"), /<AgentEmpty compact=\{false\} why=\{agentWhy === null \? null : ""\}/);
  assert.match(ui("components/common.tsx"), /action=\{why === null \? <NeedButtons actions=\{\[action\]\} plus \/> : <Why why=\{why\} \/>\}/);
  // 만들기 창: 열려도 할 수 없으면 양식 대신 이유, 프로젝트 칸은 할 수 있는 곳만
  const dlg = ui("components/create-dialogs.tsx");
  assert.match(dlg, /const blocked = createBlock\(kind, preset, permit\);\n\s+if \(blocked !== null\) return <Notice tone="warn">\{blocked\}<\/Notice>;/);
  assert.match(dlg, /permit\.projectsFor\(kind === "work" \? "decide" : "manage"\)/);
  assert.match(dlg, /\.\.\.\(owner \? \[\["", "새 프로젝트로 만들기"\]/);
});

test("ORB-244 화면: 꺼진 버튼 이유가 눈에 보이는 줄(Why)로 - 변경·모델·승인·머지·배포", () => {
  const repo = ui("pages/repo.tsx");
  assert.match(repo, /const why = viewer \? WHY_VIEWER_ACTION : decideWhy\(/);
  // ORB-514 R33: viewer 의 권한 안내는 머리에 한 번(id) - 아래 꺼진 버튼들은 그 줄을 가리킨다(viewerReasonId)
  assert.match(repo, /meta=\{viewer && <Why why=\{WHY_VIEWER\} id=\{viewerReasonId\} \/>\}/);
  assert.match(repo, /<MergeGatePanel [^>]*why=\{why\}/);
  const gate = ui("components/merge-gate.tsx");
  assert.match(gate, /disabled=\{scope\.trim\(\) === "" \|\| why !== null \|\| \(v === "approve" && approveWhy !== null\)\}/, "사람 검토 기록");
  assert.match(gate, /\{why === null && !decisionHere && \(\s+<ActionButton\n\s+className="rounded-md px-6"\n\s+disabled=\{!mergeReady\}/, "merge");
  assert.match(gate, /const mergeReady = !mergeInProgress && canSubmitMerge\(g, false, settling\);/);
  // 묶음 B2: 권한 이유(why)가 없으면 ORB-253 의 판정 보류 이유 줄(merge-off)을 보인다 - 어느 쪽이든 눈에 보이는 줄
  assert.match(gate, /\{why !== null \? \(\s*!viewer && <Why why=\{why\} className="basis-full text-right" \/>\s*\) : \(\s*!mergeReady && !merged && \(\s*<p [^>]*data-testid="merge-off">\s*\{\/\*[^]*?\*\/\}\s*\{merging \? MERGING_TEXT : mergeInProgress \? MERGE_IN_PROGRESS_TEXT : settling \? "[^"]+" : gate.refreshing \? "[^"]+" : nothing \? nothingMergeText\(branch\) : MERGE_OFF_TEXT\}/, "merge 못 하는 이유가 title 만"); // ORB-328: 합칠 것이 없으면 그 말로
  const brains = ui("pages/brains.tsx");
  assert.match(brains, /disabled=\{unsupported \|\| probeWhy !== null\}/, "연결 확인");
  assert.match(brains, /disabled=\{!owner\}\n\s+title=\{owner \? undefined : READONLY_PROBE_OWNER\}/, "읽기 전용 확인");
  const appr = ui("pages/approvals.tsx");
  assert.match(appr, /<ApprovalDecision[^]*?card=\{a\}/);
  const decision = ui("components/approval-decision.tsx");
  assert.match(decision, /disabledReason: !value \? [^:]+ : reasonFor\(card, value, applyOnly, now\)/);
  const one = ui("components/one-act.tsx");
  assert.match(one, /const activeReason = ready \? primaryReason/);
  assert.match(one, /disabled=\{Boolean\(primaryReason\)\}/);
  // 화면이 이유 줄을 이미 한 번 보였으면(disabledReasonId) 그 줄을 가리키고 같은 이유를 다시 쓰지 않는다(R33)
  assert.match(one, /<\/Button>\s*\)\}\s*\{!sharedReasonId && <Why id=\{reasonId\} why=\{activeReason\} className="text-sm text-foreground" \/>\}/);
  const org = ui("pages/org.tsx");
  assert.match(org, /!q\.data\.canManageLook \? \(\n\s+<Why /, "멈추기·은퇴는 관리 권한 없으면 숨김 + 이유");
  // 이미 배포된(또는 기록을 못 읽는) 카드에 요청 버튼을 그리지 않는다
  const deploy = ui("components/deploy.tsx");
  const da = deploy.slice(deploy.indexOf("export function DeployApproval"));
  assert.ok(da.indexOf("d?<DeploymentStatus") < da.indexOf("승인한 배포 요청"));
  assert.match(da, /:!readable\?<p/);
  assert.match(da, /:q\.data===undefined\?<p/);
  assert.match(da, /:a\.canApply!==true\?<Why/);
  assert.match(da, /:q\.error\?<ErrorState error=\{q\.error\} onRetry=\{q\.reload\}\/>/, "기록 읽기 실패가 '읽는 중'에 멈춘다(Codex R1)");
  // 설명해서 만들기(기본 경로)도 같은 판단 - 관리하는 프로젝트만, 없음(전사)은 전체 owner 만(Codex R1)
  const builder = ui("components/agent-builder.tsx");
  assert.match(builder, /new Set\(usePermit\(\)\.projectsFor\("manage"\)\)/);
  assert.match(builder, /\{owner && <NativeSelectOption value="">없음\(전사\)<\/NativeSelectOption>\}/);
  // 칸의 처음 값: 전체 owner 가 아니면 관리하는 첫 프로젝트(빈 값 '없음'은 owner 만) - 규칙은 initialBuilderProject 한 곳(값 시험은 bm-w8-fixes.test.ts)
  assert.match(builder, /useState\(initialBuilderProject\(preset, owner, projects\.map\(\(p\) => p\.id\), Boolean\(resumeClarifyId\)\)\)/);
  assert.match(builder, /if \(!owner\) return projectIds\[0\] \?\? "";/);
});

registerApprovalKind("orb244-manage", { label: "관리 카드", answerBy: "manage", apply: () => null });

test("ORB-244 서버: 목록에 내 역할(myRoles)만, 카드에 answerBy - 403 은 그대로", async () => {
  const app = memApp();
  const own = addPerson(app, { name: "주인" }, "test");
  const appr = addPerson(app, { name: "승인자", role: "approver" }, "test");
  const other = addPerson(app, { name: "다른이", role: "approver" }, "test");
  const p1 = createProject(app, { name: "하나" }, "test");
  const p2 = createProject(app, { name: "둘" }, "test");
  setMember(app, p1.id, appr.id, "approver", "test");
  setMember(app, p2.id, other.id, "owner", "test");
  const ws = await serve(app);
  const a = client(ws, await login(app, ws, appr.id));
  const o = client(ws, await login(app, ws, own.id));
  const list = (await a.get("/api/projects")).json as { myRoles: Record<string, string> };
  assert.deepEqual(list.myRoles, { [p1.id]: "approver" }, "남의 역할이 섞였다");
  assert.deepEqual(((await o.get("/api/projects")).json as { myRoles: Record<string, string> }).myRoles, {});
  const card = issueApproval(app, { kind: "orb244-manage", subjectKey: "x", projectId: p1.id, title: "관리", body: "본문", createdBy: "test" });
  const got = (await a.get(`/api/approvals/${card.id}`)).json as { answerBy: string; canAnswer: boolean; canApply: boolean };
  assert.equal(got.answerBy, "manage");
  assert.equal(got.canAnswer, false, "구성원 approver 는 관리 카드에 답하지 못한다");
  const listed = ((await a.get("/api/approvals")).json as { approvals: { id: string; answerBy: string }[] }).approvals.find((x) => x.id === card.id);
  assert.equal(listed?.answerBy, "manage");
  // 화면이 막아도 서버 검사는 남는다
  const r = await a.post("/api/repos", { path: "/없는/경로" });
  assert.equal(r.status, 403);
  assert.match((r.json as { error: { message: string } }).error.message, /전체 owner 만 할 수 있어요/);
  assert.equal((await a.post("/api/agents", { name: "x", projectId: p1.id })).status, 403);
});
