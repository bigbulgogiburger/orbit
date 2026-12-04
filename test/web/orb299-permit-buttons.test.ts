// ORB-299 - 보기 전용(viewer)·결정(approver) 계정에게 켜져 있던 버튼(UAT44 I-15·H-19·Z-35·J-28·하트비트).
// 버튼마다 서버와 같은 판정(change·owner·decide·manage)으로 끄고, 꺼진 버튼 아래 이유 한 줄(#244·#265 방식). 서버 판정은 그대로.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { policyEditWhy, policyProjectId } from "../../ui/src/lib/budget-view.ts";
import { type MyRoles, type PermAction, type PermPerson, WHY_MANAGE, WHY_OWNER, WHY_VIEWER, whyNot } from "../../ui/src/lib/permissions.ts";

const ui = (p: string): string => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");

/** `ActionButton` 또는 `PowerActionButton` 여는 태그에서 marker까지. */
function buttonWith(src: string, marker: string): string {
  const at = src.indexOf(marker);
  assert.notEqual(at, -1, `버튼 표지 '${marker}' 를 찾지 못했다`);
  const start = Math.max(src.lastIndexOf("<ActionButton", at), src.lastIndexOf("<PowerActionButton", at));
  assert.notEqual(start, -1, `'${marker}' 앞에 행동 버튼이 없다`);
  return src.slice(start, at + marker.length);
}
/** 그 버튼이 `disabled={<why> !== null}`(저장 중 잠금 `saving || ` 만 앞에 허용, #355) 로 꺼지고, 같은 파일에 `<Why why={<why>}` 가 있고, why 가 권한 판정(usePermit/permit.why)에서 나온다. */
function gated(src: string, marker: string, why: string, def: RegExp): void {
  assert.match(buttonWith(src, marker), new RegExp(`disabled=\\{(?:saving \\|\\| )?${why} !== null\\}`), `'${marker}' 버튼이 권한 이유(${why})로 꺼지지 않는다`);
  assert.match(src, new RegExp(`<Why (id="[^"]+" )?why=\\{${why}\\}`), `'${why}' 이유 줄이 화면에 없다`);
  assert.match(src, def, `'${why}' 가 서버와 같은 권한 판정에서 나오지 않는다`);
}

const owner: PermPerson = { id: "o", role: "owner" };
const approver: PermPerson = { id: "a", role: "approver" };
const viewer: PermPerson = { id: "v", role: "viewer" };
const whyOf = (p: PermPerson, roles: MyRoles) => (a: PermAction, pid: string | null = null) => whyNot(a, p, roles, pid);

test("ORB-299 I-15 예산 정책: 전체 범위는 전체 owner 만, 프로젝트·에이전트 범위는 그 프로젝트 owner - 서버 scopeProjectId·mustManage 와 같은 판정", () => {
  const agents: Record<string, string | null> = { "a-shop": "p-shop", "a-free": null };
  const pid = (scope: string, scopeId: string | null) => policyProjectId({ scope, scopeId }, (id) => agents[id]);
  assert.equal(pid("global", null), null);
  assert.equal(pid("project", "p-shop"), "p-shop");
  assert.equal(pid("agent", "a-shop"), "p-shop", "에이전트 범위는 그 에이전트의 프로젝트");
  assert.equal(pid("agent", "a-free"), null, "프로젝트 없는 에이전트는 전체 범위처럼(전체 owner 만)");
  assert.equal(pid("agent", "a-gone"), null, "모르는 에이전트도 서버처럼 null");
  // 전체 owner - 다 된다
  for (const p of [null, "p-shop"]) assert.equal(policyEditWhy(whyOf(owner, {}), p), null);
  // approver: 전체 정책은 막힘(전체 owner 만), 자기가 owner 인 프로젝트는 됨, approver 인 프로젝트는 막힘
  const ap = whyOf(approver, { "p-shop": "owner", "p-other": "approver" });
  assert.equal(policyEditWhy(ap, null), WHY_OWNER);
  assert.equal(policyEditWhy(ap, "p-shop"), null);
  assert.equal(policyEditWhy(ap, "p-other"), WHY_MANAGE);
  // viewer: 어디든 보기 전용 이유
  for (const p of [null, "p-shop"]) assert.equal(policyEditWhy(whyOf(viewer, {}), p), WHY_VIEWER);
});

test("ORB-299 I-15 예산 화면: 정책 카드는 이유가 있으면 바꾸기·지우기 칸 대신 이유 한 줄, 새 정책은 고를 수 있는 범위·대상만", () => {
  const b = ui("pages/budget.tsx");
  assert.match(b, /editWhy=\{policyEditWhy\(permit\.why, policyProjectId\(p, \(id\) => dir\.agentOf\(id\)\?\.projectId\)\)\}/);
  assert.match(b, /\{editWhy !== null && <Why why=\{editWhy\}/);
  assert.match(b, /\{editWhy === null && \(\n\s*<div className="mt-auto flex flex-wrap items-center gap-2 border-t/, "바꾸기·지우기 칸이 권한 이유와 상관없이 보인다");
  assert.doesNotMatch(b, /canEdit=\{canEdit\} reload/, "옛 '보기 전용만 막음' 판정이 남았다");
  assert.match(b, /disabled=\{s === "global" && globalWhy !== null\}/, "전체 범위 고르기를 막지 않는다");
  assert.match(b, /const globalWhy = permit\.why\("owner"\);/);
  assert.match(b, /const createWhy = firstWhy\(nowhereWhy, scopeWhy, \[/, "만들기 이유에 권한이 먼저 오지 않는다");
  assert.match(b, /dir\.projects\.filter\(\(p\) => manageable\.includes\(p\.id\)\)/, "고를 수 없는 프로젝트가 대상에 나온다");
});

test("ORB-299 Z-35·H-19 이슈 상세: 위임·상태 바꾸기는 그 프로젝트의 결정 권한(서버 delegate·asWorkApprover)", () => {
  const w = ui("pages/work.tsx");
  assert.match(w, /const permit = usePermit\(\);\n\s*const decideWhy = permit\.why\("decide", w\.projectId\);[\s\S]*const why =\n\s*decideWhy \?\? \(/, "위임 이유에 권한이 먼저 오지 않는다");
  // ORB-537-10: viewer 의 이유는 화면 위 한 줄을 가리킨다 - 꺼짐 조건(why !== null)은 그대로
  assert.match(buttonWith(w, "/delegate`"), /disabled=\{why !== null\}\s*disabledReason=\{viewer \? null : why\}\s*aria-describedby=\{viewer \? WORK_VIEWER_WHY_ID : undefined\}/);
  gated(w, "/transition`", "statusWhy", /const statusWhy = permit\.why\("decide", w\.projectId\);/);
  assert.match(w, /<ObservationNote workId=\{w\.id\} projectId=\{w\.projectId\} viewerWhyId=\{viewerWhyId\} \/>/); // ORB-537-10
});

test("ORB-299 H-19 모니터링: 연결·읽기 확인·진단·행동 카드 만들기는 그 프로젝트의 결정 권한(서버 approve)", () => {
  const o = ui("pages/observe.tsx");
  // ORB-367: 소스 한 건이 SourceItem 으로 - 읽는 중(서버 s.reading 또는 이 화면이 보낸 요청 busy)을 한 값으로 묶었다. 이유는 그 버튼 바로 아래(disabledReason).
  assert.match(o, /const reading = s\.reading === true \|\| busy;/);
  assert.match(o, /busy=\{reading\[s\.id\] === true\}/);
  assert.match(buttonWith(o, "onAct={() => connect(s)}"), /disabled=\{probeWhy !== null \|\| reading\}\s*disabledReason=\{probeWhy\}/);
  // #419: 「지금 읽기」는 지문 다시 확인 중에도 꺼진다 - 이유는 권한(probeWhy)이 먼저.
  assert.match(buttonWith(o, "onAct={() => connect(s, true)}"), /disabled=\{readWhy !== null \|\| reading\}\s*disabledReason=\{readWhy\}/);
  // #427: 지문 이유도 확인할 수 있는 사람(owner)과 없는 사람을 나눈다.
  assert.match(o, /const readWhy = probeWhy \?\? \(fingerprintNeedsReview\s*\? \(isOwner \? "서버 지문을 먼저 다시 확인해야 해요" : "전체 owner 가 서버 지문을 다시 확인해야 해요"\) : null\);/);
  assert.match(o, /const probeWhy = permit\.why\("decide", s\.projectId\) \?\? \(/);
  const actDef = /const actWhy = usePermit\(\)\.why\("decide", projectId\);/;
  gated(o, "/diagnose`", "actWhy", actDef);
  gated(o, "/action`", "actWhy", actDef);
});

test("ORB-299 J-28 트래커: 떼기·평문 http 는 프로젝트 관리, 지금 가져오기·연결 확인은 결정 권한 - 붙이기는 관리할 수 있는 프로젝트만", () => {
  const t = ui("pages/trackers.tsx");
  const manage = /const manageWhy = permit\.why\("manage", t\.projectId\);/;
  const decide = /const decideWhy = permit\.why\("decide", t\.projectId\);/;
  gated(t, "/sync`", "decideWhy", decide);
  gated(t, "/probe`", "decideWhy", decide);
  assert.match(t, /<Stethoscope \/> \{t\.kind === "gitlab" \? "기능 확인" : "연결 확인"\}/);
  gated(t, "<Trash2 /> 떼기", "manageWhy", manage);
  gated(t, "allowPlainHttp: false })}", "manageWhy", manage);
  // 켜기는 토큰이 걸린 트래커면 전체 owner 도(서버 mustOwnerForPlainToken - Codex r1 MAJOR)
  gated(t, "allowPlainHttp: true })}", "plainOnWhy", /const plainOnWhy = manageWhy \?\? \(t\.tokenEnv !== null \|\| t\.auth === "token" \? permit\.why\("owner"\) : null\);/);
  assert.match(t, /\{t\.plainHttp === "blocked" && plainOnWhy !== manageWhy && <Why why=\{plainOnWhy\}/);
  assert.match(t, /\{manageWhy !== decideWhy && <Why why=\{manageWhy\}/, "보기 전용이면 같은 이유가 두 줄");
  assert.match(t, /const manageable = permit\.projectsFor\("manage"\);\n\s*const projectOpts: \[string, string\]\[\] = dir\.projects\.filter\(\(p\) => manageable\.includes\(p\.id\)\)/);
  assert.match(t, /if \(dir\.ready && projectOpts\.length === 0\) return <Why why=\{permit\.why\("manage", dir\.projects\[0\]\?\.id \?\? null\)\} \/>;/, "붙일 수 있는 프로젝트가 없어도 「붙이기」 양식이 열린다");
});

test("ORB-299 하트비트: 깨우기는 결정 권한, 정기 점검 켜기·끄기·추가는 프로젝트 관리", () => {
  const h = ui("pages/heartbeat.tsx");
  const wake = buttonWith(h, "/wake`");
  assert.match(wake, /disabled=\{wakeDisabledReason !== null\}\s*disabledReason=\{wakeDisabledReason\}/);
  assert.match(h, /const wakeWhy = usePermit\(\)\.why\("decide", c\.id\);[\s\S]*?const wakeDisabledReason = [^\n]+ : wakeWhy;/);
  gated(h, "/api/routines/${enc(r.id)}`", "routineWhy", /const routineWhy = usePermit\(\)\.why\("manage", r\.projectId\);/);
  assert.match(h, /const addRoutineWhy = dir\.ready && permit\.projectsFor\("manage"\)\.length === 0 \? permit\.why\("manage", dir\.projects\[0\]\?\.id \?\? null\) : null;/);
  // 만들기 진입점은 머리와 빈 상태 두 곳이고, 같은 권한 이유로 꺼지고 바로 곁 이유를 가리킨다(빈 상태 버튼은 리뷰 3차에서 되살림)
  assert.equal(h.match(/disabled=\{addRoutineWhy !== null\} aria-describedby=\{addRoutineWhy \? "routine-why" : undefined\}/g)?.length ?? 0, 1);
  // 머리 버튼은 바로 곁의 이유 줄(routine-why-head)을 가리킨다 - 아래 정기 점검 칸의 줄은 멀어 이유로 읽히지 않았다(ORB-316 persons 3)
  assert.match(h, /disabled=\{addRoutineWhy !== null\}\n\s*aria-describedby=\{addRoutineWhy \? "routine-why-head" : undefined\}/);
  assert.match(h, /<Why id="routine-why-head" why=\{addRoutineWhy !== null/);
  assert.match(h, /<Why id="routine-why" why=\{addRoutineWhy\}/);
  assert.match(h, /const availableProjects = dir\.projects\.filter\(\(p\) => manageable\.includes\(p\.id\)\);/);
  assert.match(h, /availableProjects\.map/, "관리할 수 없는 프로젝트를 정기 점검 대상으로 고를 수 있다");
});
