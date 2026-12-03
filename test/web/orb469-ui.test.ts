// #469~#473 화면 - 이슈의 저장소 · 먼저 끝나야 할 이슈 · 약속 메모 · 하위 이슈, 저장소 기본 branch, 기다리는 이슈 표지.
// 순수 함수(lib/work-links.ts)는 바로 부르고, 화면 부품은 진짜 묶음(esbuild)과 진짜 React 로 그려 글을 본다(orb459 와 같은 방식).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import * as links from "../../ui/src/lib/work-links.ts";
import { activityRender } from "../helpers/activity-render.ts";
import { homeHtml } from "./home-render.ts";

const now = Date.parse("2026-11-26T00:00:00.000Z");
const read = (p: string) => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const tooltip = 'export { TooltipProvider } from "@/components/ui/tooltip";';
const requireUi = createRequire(new URL("../../ui/package.json", import.meta.url));
const runtime = requireUi("react/jsx-runtime");

const ROOT_A = "a".repeat(40);
const ROOT_B = "b".repeat(40);
const repoA = { rootCommit: ROOT_A, path: "/x/shop-api", name: "shop-api", addedAt: "2026-11-01T00:00:00Z" };
const repoB = { rootCommit: ROOT_B, path: "/x/shop-web", name: "shop-web", addedAt: "2026-11-01T00:00:00Z" };
const agent = { id: "agent-1", name: "shop-lead", role: "lead", projectId: "p", status: "active", brain: "fake", holds: [], look: null };
const base = {
  id: "w", projectId: "p", projectName: "쇼핑", goalId: null, title: "주문 화면 고치기", body: "", kind: "task", priority: "P2", status: "todo",
  assigneeAgentId: "agent-1", checkoutRunId: null, source: "local", externalRef: null, slaResolveBy: null, labels: [], createdBy: "person:o",
  createdAt: "2026-11-25T00:00:00Z", updatedAt: "2026-11-25T00:00:00Z", version: 3,
};
const item = (id: string, title: string, status: string, extra: Record<string, unknown> = {}) => ({ ...base, id, title, status, ...extra });

type Captured = { busyLabel?: string; onAct?: (f: unknown) => Promise<unknown>; freeze?: () => unknown; disabled?: boolean; disabledReason?: string | null; ok?: unknown };

/** work.tsx 의 내보내지 않은 부품을 그린다 - 저장소 수 · 권한 · 읽기 결과 · 보낸 요청을 시험마다 정한다. */
function workScreen(o: { repos?: unknown[]; why?: string | null; reads?: Record<string, unknown> } = {}) {
  const project = { id: "p", name: "쇼핑", watchBranches: ["main"], repos: o.repos ?? [repoA] };
  const calls: { method: string; url: string; body: unknown }[] = [];
  const buttons: Captured[] = [];
  const dir = {
    ready: true, projects: [project], agents: [agent], work: [] as unknown[], myRoles: {},
    projectOf: (id: string) => (id === "p" ? project : undefined), leadOf: () => agent, moodOf: () => "idle",
    agentOf: (id: string | null) => (id === agent.id ? agent : undefined),
  };
  const render = activityRender(now, {
    source: `${read("pages/work.tsx")}\nexport { DelegateBox, WorkLinks, SubIssues, WaitingNote };\n${tooltip}`, wrapper: "TooltipProvider",
    mocks: {
      "@/hooks/use-directory": { useDir: () => dir, MOOD_TEXT: { idle: "쉬는 중" } },
      "@/hooks/use-permit": { usePermit: () => ({ why: () => o.why ?? null, estop: {}, person: null }) },
      "@/hooks/use-api": { useNow: () => now, useApi: (p: string | null) => ({ data: p === null ? undefined : o.reads?.[p], error: null, loading: false, refreshing: false, reload() {} }) },
      "@/lib/store": { useStore: () => null, sessionStore: {}, bumpChange() {} },
      "@/lib/api": {
        enc: encodeURIComponent,
        async api(method: string, url: string, body: unknown) { calls.push({ method, url, body }); return { version: 4 }; },
        async post(url: string, body: unknown) { calls.push({ method: "POST", url, body }); return { runId: "r", status: "running", hold: null }; },
      },
      "react/jsx-runtime": capturing(buttons),
    },
  });
  return { render: (name: string, props: object) => bare(render(name, props)), calls, buttons, dir };
}
/** 실행 버튼(onAct 가 있는 것)의 속성을 모은다 - 자식이 여럿이면 jsxs 로 온다. */
function capturing(buttons: Captured[]) {
  const keep = (props: Captured) => { if (typeof props?.onAct === "function") buttons.push(props); };
  return {
    ...runtime,
    jsx(type: unknown, props: Captured, key?: string) { keep(props); return runtime.jsx(type, props, key); },
    jsxs(type: unknown, props: Captured, key?: string) { keep(props); return runtime.jsxs(type, props, key); },
  };
}
/** vm 안에서 만든 값은 원형이 달라 JSON 으로 옮겨 견준다. */
const plain = (v: unknown) => JSON.parse(JSON.stringify(v));
/** React 가 글 조각 사이에 넣는 빈 주석을 뗀다. */
const bare = (html: string) => html.replaceAll("<!-- -->", "");
const visible = (html: string) => html.replace(/<[^>]*>/g, "");
/** 선택지의 꾸밈 속성(data-slot · class · selected)을 떼어 값과 글만 본다. */
const plainOptions = (html: string) => html.replace(/<option[^>]*?( value="[^"]*")[^>]*>/g, "<option$1>");
const delegateProps = (w: unknown) => ({ w, pickedAgent: "", onPickAgent() {}, lastHold: null, onHold() {}, onDone() {} });

test("#470 기본 branch 는 저장소 것 → 감시 branch 첫째 → main 차례, 빈 칸은 비우기(null)", () => {
  assert.equal(links.repoBranchOf({ watchBranches: ["release"] }, { baseBranch: "develop" }), "develop");
  assert.equal(links.repoBranchOf({ watchBranches: ["release", "main"] }, { baseBranch: null }), "release");
  assert.equal(links.repoBranchOf({ watchBranches: ["release"] }, {}), "release", "옛 서버(칸 없음)는 감시 branch 를 따른다");
  assert.equal(links.repoBranchOf({ watchBranches: [] }, { baseBranch: null }), "main");
  assert.equal(links.branchInput("  "), null);
  assert.equal(links.branchInput(" feature/x "), "feature/x");
});

test("#471 기다림 표지 - 끝(done)만 풀리고, 취소와 목록에서 못 찾은 앞 이슈는 기다림으로 센다", () => {
  const known = [item("a", "API 바꾸기", "done"), item("b", "DB 옮기기", "cancelled"), item("c", "화면 잇기", "todo")];
  assert.equal(links.waitMark(undefined, known), null, "옛 이슈(칸 없음)는 표지가 없다");
  assert.equal(links.waitMark([], known), null);
  assert.equal(links.waitMark(["a"], known), null, "끝난 앞 이슈는 기다리지 않는다");
  assert.deepEqual(links.waitMark(["b"], known), { waiting: [{ id: "b", title: "DB 옮기기" }], unknown: 0 }, "취소는 통과가 아니다");
  assert.deepEqual(links.waitMark(["zz"], known), { waiting: [], unknown: 1 }, "못 찾으면 모름 - 기다리지 않음으로 그리지 않는다");
  // 뒤에 온 목록(이 화면이 받은 것)이 디렉터리 목록보다 앞선다
  assert.equal(links.waitMark(["c"], [...known, item("c", "화면 잇기", "done")]), null);
  assert.equal(links.waitText({ waiting: [{ id: "c", title: "화면 잇기" }], unknown: 0 }), "❗ 먼저: 화면 잇기");
  assert.equal(links.waitText({ waiting: [{ id: "c", title: "화면 잇기" }, { id: "b", title: "DB 옮기기" }], unknown: 1 }), "❗ 먼저: 화면 잇기 외 2개");
  assert.equal(links.waitText({ waiting: [], unknown: 2 }), "❗ 먼저 끝나야 할 이슈를 확인하지 못했어요");
});

test("#469 #471 #473 이슈 칸 저장은 손댄 칸만 - 앞 이슈는 지금 값에서 더하고 빼며, 안 고쳤으면 보내지 않는다", () => {
  const cur = links.workLinksOf({ repoRoot: null, dependsOn: ["x", "y"], promiseNote: "" });
  const E = links.NO_LINKS_EDIT;
  assert.deepEqual(links.workLinksOf({}), { repoRoot: null, dependsOn: [], promiseNote: "" }, "옛 이슈는 빈 값");
  assert.equal(links.workLinksPatch(cur, E), null);
  assert.equal(links.workLinksPatch(cur, links.addDep(E, "x", cur)), null, "이미 있는 앞 이슈를 더해도 바뀐 것이 없다");
  assert.equal(links.workLinksPatch(cur, links.addDep(links.removeDep(E, "x", cur), "x", cur)), null, "뺐다가 다시 더하면 그대로");
  assert.deepEqual(links.workLinksPatch(cur, { ...E, promiseNote: "GET /orders 는 page 를 받아요" }), { promiseNote: "GET /orders 는 page 를 받아요" });
  assert.deepEqual(links.workLinksPatch(cur, links.removeDep(E, "x", cur)), { dependsOn: ["y"] }, "뺀 것만 빠지고 나머지는 남는다");
  assert.deepEqual(links.workLinksPatch(cur, links.addDep(E, "z", cur)), { dependsOn: ["x", "y", "z"] }, "더한 것은 뒤에 붙는다");
  assert.deepEqual(links.workLinksPatch(cur, { ...E, repoRoot: ROOT_B }), { repoRoot: ROOT_B });
  assert.deepEqual(links.workLinksPatch({ ...cur, repoRoot: ROOT_B }, { ...E, repoRoot: null }), { repoRoot: null }, "고르지 않음은 null 로 비운다");
  assert.deepEqual(links.linksView(cur, links.removeDep({ ...E, promiseNote: "메모" }, "y", cur)), { repoRoot: null, dependsOn: ["x"], promiseNote: "메모" });
  // 고치는 사이 다른 사람이 앞 이슈를 더했다(다시 읽은 서버 값) - 메모만 고쳤으면 앞 이슈를 싣지 않고, 앞 이슈를 고쳤어도 그 사이 더한 것을 지우지 않는다(#469 리뷰)
  const later = links.workLinksOf({ repoRoot: null, dependsOn: ["x", "y", "w"], promiseNote: "" });
  const memoOnly = { ...E, promiseNote: "page 를 받아요" };
  assert.deepEqual(links.workLinksPatch(later, memoOnly), { promiseNote: "page 를 받아요" });
  assert.deepEqual(links.linksView(later, memoOnly).dependsOn, ["x", "y", "w"], "화면도 다시 읽은 앞 이슈를 보인다");
  assert.deepEqual(links.workLinksPatch(later, links.removeDep(E, "x", cur)), { dependsOn: ["y", "w"] });
  // 편집을 되돌린 흔적이 남지 않는다(#469 리뷰 2차) - 서버에 없던 z 를 더했다가 빼고 메모를 고치는 사이 남이 z 를 더하면, 다시 읽은 뒤 저장에 앞 이슈가 실리지 않는다
  const undone = links.removeDep(links.addDep(E, "z", cur), "z", cur);
  assert.deepEqual([undone.add, undone.remove], [[], []], "되돌린 더하기가 빼기 목록에 남았다");
  const otherAddedZ = links.workLinksOf({ repoRoot: null, dependsOn: ["x", "y", "z"], promiseNote: "" });
  assert.deepEqual(links.workLinksPatch(otherAddedZ, { ...undone, promiseNote: "메모만" }), { promiseNote: "메모만" }, "남이 더한 앞 이슈를 내 메모 저장이 지웠다");
  // 서버에 있던 x 를 뺐다가 다시 더하면 두 목록 모두에서 빠진다
  const back = links.addDep(links.removeDep(E, "x", cur), "x", cur);
  assert.deepEqual([back.add, back.remove], [[], []]);
  // 화면은 version 과 손댄 칸만 보낸다(트래커 이슈의 제목 · 본문을 건드리지 않는다)
  const page = read("pages/work.tsx");
  assert.match(page, /api<WorkItem>\("PATCH", `\/api\/work\/\$\{enc\(w\.id\)\}`, \{ version: w\.version, \.\.\.patch \}\)/);
  // 다른 변경으로 다시 읽어도 쓰던 칸을 지우지 않는다 - 칸은 이슈마다 한 번 열고, 손댄 것만 쥐어 서버 값 위에 얹는다
  assert.match(page, /<WorkLinks key=\{w\.id\} w=\{w\}/);
  assert.match(page, /const \[edit, setEdit\] = useState<LinksEdit>\(NO_LINKS_EDIT\);\n\s*const draft = linksView\(base, edit\);\n\s*const patch = workLinksPatch\(base, edit\);/);
});

test("#472 하위 이슈 본문 - 상위 · 프로젝트 · 제목, 고른 저장소 · 먼저 칸만 싣는다", () => {
  const parent = { id: "w", projectId: "p" };
  assert.deepEqual(links.subIssueBody(parent, { title: "  웹 고치기 ", repoRoot: "", dependsOn: "" }), { projectId: "p", parentId: "w", title: "웹 고치기" });
  assert.deepEqual(links.subIssueBody(parent, { title: "웹", repoRoot: ROOT_B, dependsOn: "w-api" }), { projectId: "p", parentId: "w", title: "웹", repoRoot: ROOT_B, dependsOn: ["w-api"] });
  assert.equal(links.repoNameOf([repoA, repoB], ROOT_B), "shop-web");
  assert.equal(links.repoNameOf([repoA], ROOT_B), null);
  assert.equal(links.repoNameOf([repoA], null), null);
});

test("#469 옛 이슈 + 저장소 하나: 위임 버튼과 보내는 본문이 지금과 같다", async () => {
  const s = workScreen();
  const html = s.render("DelegateBox", delegateProps(base));
  assert.doesNotMatch(html, /저장소를 먼저 골라|CLI\(orbit work delegate/);
  const btn = s.buttons.find((b) => b.busyLabel === "위임 요청 중…")!;
  assert.equal(btn.disabled, false);
  await btn.onAct!(btn.freeze!());
  assert.deepEqual(plain(s.calls), [{ method: "POST", url: "/api/work/w/delegate", body: { version: 3, agentId: "agent-1" } }]);
});

test("#469 저장소가 여럿이면 고르기 전에는 위임을 막고, 고른 저장소를 위임 본문에 싣는다", async () => {
  const s = workScreen({ repos: [repoA, repoB] });
  const html = s.render("DelegateBox", delegateProps(base));
  assert.match(html, /저장소를 먼저 골라 주세요/);
  assert.doesNotMatch(html, /CLI\(orbit work delegate/, "CLI 안내 대신 이 화면에서 고르게 한다");
  assert.equal(s.buttons.find((b) => b.busyLabel === "위임 요청 중…")!.disabled, true);
  // 붙어 있지 않은 저장소를 고른 옛 값도 고르지 않은 것으로 본다
  const gone = workScreen({ repos: [repoA, repoB] });
  gone.render("DelegateBox", delegateProps({ ...base, repoRoot: "c".repeat(40) }));
  assert.equal(gone.buttons.find((b) => b.busyLabel === "위임 요청 중…")!.disabledReason, "저장소를 먼저 골라 주세요. 아래 「저장소와 순서」에서 골라요.");
  const picked = workScreen({ repos: [repoA, repoB] });
  picked.render("DelegateBox", delegateProps({ ...base, repoRoot: ROOT_B }));
  const btn = picked.buttons.find((b) => b.busyLabel === "위임 요청 중…")!;
  assert.equal(btn.disabled, false);
  await btn.onAct!(btn.freeze!());
  assert.deepEqual(plain(picked.calls), [{ method: "POST", url: "/api/work/w/delegate", body: { version: 3, agentId: "agent-1", repoRoot: ROOT_B } }]);
});

test("#471 앞 이슈가 안 끝났거나 모르면 위임을 막고 이유를 서버 보류와 같은 꼴로 말한다", () => {
  const waiting = workScreen();
  waiting.render("DelegateBox", delegateProps({ ...base, dependsOn: ["a", "b"], waitingOn: [{ id: "a", title: "API 바꾸기", status: "cancelled" }, { id: "b", title: "DB 옮기기", status: "todo" }] }));
  const btn = waiting.buttons.find((b) => b.busyLabel === "위임 요청 중…")!;
  assert.equal(btn.disabled, true);
  assert.equal(btn.disabledReason, "먼저 끝나야 할 이슈가 있어요: API 바꾸기 외 1개");
  const unknown = workScreen();
  unknown.render("DelegateBox", delegateProps({ ...base, dependsOn: ["a"] }));
  assert.match(String(unknown.buttons.find((b) => b.busyLabel === "위임 요청 중…")!.disabledReason), /먼저 끝나야 할 이슈를 확인하지 못했어요/, "waitingOn 이 없으면 통과가 아니다");
  const done = workScreen();
  done.render("DelegateBox", delegateProps({ ...base, dependsOn: ["a"], waitingOn: [] }));
  assert.equal(done.buttons.find((b) => b.busyLabel === "위임 요청 중…")!.disabled, false);
});

test("#471 이슈 화면 기다림 표지 - ❗ 먼저: <제목>, 취소도 기다림, 모르면 모른다고, 끝난 이슈에는 없다", () => {
  const s = workScreen();
  const html = s.render("WaitingNote", { w: { ...base, dependsOn: ["a"], waitingOn: [{ id: "a", title: "API 바꾸기", status: "cancelled" }] } });
  assert.match(html, /❗ 먼저: <span><a href="#\/work\/a">API 바꾸기<\/a> \(취소\)<\/span>/);
  assert.match(html, /이 이슈가 끝나야 위임할 수 있어요\. 취소한 이슈는 끝난 것으로 보지 않아요\./);
  assert.match(s.render("WaitingNote", { w: { ...base, dependsOn: ["a"] } }), /먼저 끝나야 할 이슈를 확인하지 못했어요/);
  assert.equal(s.render("WaitingNote", { w: { ...base, dependsOn: [], waitingOn: [] } }), "");
  assert.equal(s.render("WaitingNote", { w: base }), "", "옛 이슈는 표지가 없다");
  assert.equal(s.render("WaitingNote", { w: { ...base, status: "done", dependsOn: ["a"] } }), "");
});

test("#469 #471 #473 저장소와 순서 칸 - 저장소는 둘 이상일 때만 고르고, 앞 이슈 후보에서 자신 · 고른 것 · 취소를 뺀다", () => {
  const pool = { "/api/work?projectId=p": { items: [base, item("a", "API 바꾸기", "done"), item("b", "DB 옮기기", "cancelled"), item("c", "화면 잇기", "todo")] } };
  const many = workScreen({ repos: [repoA, repoB], reads: pool });
  const html = plainOptions(many.render("WorkLinks", { w: { ...base, dependsOn: ["a", "gone"], promiseNote: "page 를 받아요" }, onSaved() {} }));
  assert.match(html, /<select[^>]*id="work-repo"/);
  assert.match(html, />고르지 않음<\/option><option value="a{40}">shop-api<\/option><option value="b{40}">shop-web<\/option>/);
  assert.match(html, /저장소가 여럿이라 골라야 위임할 수 있어요/);
  assert.match(html, /<a href="#\/work\/a"[^>]*>API 바꾸기<\/a>/);
  assert.match(html, />찾지 못한 이슈<\/a>/, "목록에 없는 앞 이슈도 말없이 지우지 않고 보인다");
  const options = [...html.matchAll(/<option value="([^"]*)">([^<]*)<\/option>/g)].filter((m) => m[1] !== "" && !m[1]!.startsWith("a".repeat(40)) && !m[1]!.startsWith("b".repeat(40))).map((m) => m[2]);
  assert.deepEqual(options, ["화면 잇기"], "자신 · 이미 고른 것 · 취소한 이슈는 후보가 아니다");
  assert.match(html, /<textarea[^>]*maxLength="2000"[^>]*>page 를 받아요<\/textarea>/);
  const save = many.buttons.find((b) => b.busyLabel === "저장 중…")!;
  assert.equal(save.disabled, true);
  assert.equal(save.disabledReason, "바꾼 것이 없어요");
  const one = workScreen({ reads: pool });
  const single = one.render("WorkLinks", { w: base, onSaved() {} });
  assert.doesNotMatch(single, /id="work-repo"/, "저장소가 하나면 고르기 칸이 없다");
  assert.match(single, /저장소 · <\/span>shop-api/);
  const viewer = workScreen({ why: "보기만 할 수 있는 계정이에요", reads: pool });
  viewer.render("WorkLinks", { w: base, onSaved() {} });
  assert.equal(viewer.buttons.find((b) => b.busyLabel === "저장 중…")!.disabledReason, "보기만 할 수 있는 계정이에요");
});

test("#472 하위 이슈 - 제목 · 저장소 · 상태 · 기다림 줄과, 저장소가 여럿일 때만 저장소 칸이 있는 더하기", () => {
  const kids = { items: [item("k1", "API 바꾸기", "todo", { parentId: "w", repoRoot: ROOT_A }), item("k2", "웹 고치기", "todo", { parentId: "w", dependsOn: ["k1"] })] };
  const s = workScreen({ repos: [repoA, repoB], reads: { "/api/work?parentId=w": kids } });
  const html = plainOptions(s.render("SubIssues", { w: base }));
  assert.match(html, /API 바꾸기[\s\S]*shop-api/);
  const progress = html.split('id="repo-progress-title"')[1]?.split("</section>")[0] ?? "";
  assert.match(progress, /저장소 고르지 않음[\s\S]*기다림[\s\S]*웹 고치기[\s\S]*href="#\/work\/k1"[^>]*>먼저: API 바꾸기<\/a>/);
  assert.match(html, /id="sub-repo"/);
  assert.match(html, /<select[^>]*id="sub-dep"[^>]*><option value="">없음<\/option><option value="k1">API 바꾸기<\/option><option value="k2">웹 고치기<\/option>/);
  const add = s.buttons.find((b) => b.busyLabel === "만드는 중…")!;
  assert.equal(add.disabledReason, "제목을 적어 주세요");
  const single = workScreen({ reads: { "/api/work?parentId=w": { items: [] } } });
  const empty = single.render("SubIssues", { w: base });
  assert.match(empty, /하위 이슈가 없어요/);
  assert.doesNotMatch(empty, /id="sub-repo"/);
  const legacy = workScreen({ reads: { "/api/work?parentId=w": kids } }).render("SubIssues", { w: base });
  assert.match(visible(legacy), /웹 고치기[\s\S]*shop-api[\s\S]*❗ 먼저: API 바꾸기/);
  assert.doesNotMatch(legacy, /저장소 고르지 않음/);
});

test("#471 이슈 목록 줄 · 홈 모니터링 줄에 기다림 표지 - 앞 이슈가 없으면 칸이 그대로다", () => {
  const rowScreen = workScreen();
  const draw = activityRender(now, {
    source: `${read("pages/work.tsx")}\n${tooltip}`, wrapper: "TooltipProvider",
    mocks: { "@/hooks/use-directory": { useDir: () => rowScreen.dir }, "@/hooks/use-api": { useNow: () => now, useApi: () => ({}) }, "@/lib/store": { useStore: () => null } },
  });
  const row = (name: string, props: object) => bare(draw(name, props));
  const later = item("w2", "웹 고치기", "todo", { dependsOn: ["w1"] });
  assert.match(visible(row("Row", { w: later, projectName: "쇼핑", known: [item("w1", "API 바꾸기", "in_progress")] })), /❗ 먼저: API 바꾸기/);
  assert.doesNotMatch(row("Row", { w: later, projectName: "쇼핑", known: [item("w1", "API 바꾸기", "done")] }), /❗/);
  assert.match(row("Row", { w: later, projectName: "쇼핑" }), /❗ 먼저 끝나야 할 이슈를 확인하지 못했어요/, "목록에서 못 찾으면 모름");
  assert.doesNotMatch(row("Row", { w: base, projectName: "쇼핑" }), /❗/);
  // 홈 - 모니터링이 만든 이슈 줄(디렉터리 이슈 목록에서 앞 이슈를 찾는다)
  const incident = { ...item("m1", "에러 늘어남", "todo", { kind: "incident", dependsOn: ["w1"] }), assigneeAgentId: null };
  const shown = bare(homeHtml(now, { dir: { monitoringWork: [incident], work: [item("w1", "API 바꾸기", "todo")] } }));
  assert.match(visible(shown), /에러 늘어남[\s\S]*❗ 먼저: API 바꾸기/);
  const quiet = bare(homeHtml(now, { dir: { monitoringWork: [incident], work: [item("w1", "API 바꾸기", "done")] } }));
  assert.match(quiet, /에러 늘어남/);
  assert.doesNotMatch(quiet, /❗/);
});

test("#470 프로젝트 저장소 줄 - 기본 branch 와 따르는 곳, 못 찾았으면 이유 한 줄, 바꾸기는 관리 권한만", async () => {
  const calls: unknown[] = [];
  const buttons: Captured[] = [];
  const draw = activityRender(now, {
    source: `${read("pages/projects.tsx")}\nexport { RepoBranch };\n${tooltip}`, wrapper: "TooltipProvider",
    mocks: {
      "@/hooks/use-directory": { useDir: () => ({ projects: [], agents: [], myRoles: {} }), MOOD_TEXT: {} },
      "@/hooks/use-api": { useNow: () => now, useApi: () => ({}) },
      "@/lib/store": { useStore: () => null, bumpChange() {} },
      "@/lib/api": { enc: encodeURIComponent, async api(method: string, url: string, body: unknown) { calls.push({ method, url, body }); return {}; } },
      "react/jsx-runtime": capturing(buttons),
    },
  });
  const render = (name: string, props: object) => bare(draw(name, props));
  const p = { id: "p 1", name: "쇼핑", watchBranches: ["release"], repos: [] };
  const follow = render("RepoBranch", { p, r: repoA, canManage: true, reload() {} });
  assert.match(follow, /기본 branch <span[^>]*>release<\/span> \(감시 branch 를 따라요\)/, "옛 저장소(칸 없음)는 감시 branch 를 따른다");
  assert.doesNotMatch(follow, /찾지 못했어요/);
  const own = render("RepoBranch", { p, r: { ...repoA, baseBranch: "develop", branchMissing: true }, canManage: false, reload() {} });
  assert.match(own, /기본 branch <span[^>]*>develop<\/span><\/p>/);
  assert.match(own, /감시가 이 저장소에서 develop branch 를 찾지 못했어요\. branch 이름을 확인해 주세요\./);
  assert.doesNotMatch(own, /기본 branch 바꾸기/, "관리 권한이 없으면 바꾸기 칸이 없다");
  buttons.length = 0;
  render("RepoBranch", { p, r: { ...repoA, baseBranch: "develop" }, canManage: true, reload() {} });
  const btn = buttons[0]!;
  assert.equal(btn.disabledReason, "지금 branch 와 같아요");
  await btn.onAct!(undefined);
  assert.deepEqual(plain(calls), [{ method: "PATCH", url: `/api/projects/p%201/repos/${ROOT_A}`, body: { baseBranch: "develop" } }]);
  // 빈 칸은 빈 글("")이 아니라 null(감시 branch 따르기)로 보낸다 - 서버는 ""를 거절한다
  buttons.length = 0;
  calls.length = 0;
  render("RepoBranch", { p, r: repoA, canManage: true, reload() {} });
  await buttons[0]!.onAct!(undefined);
  assert.deepEqual(plain(calls), [{ method: "PATCH", url: `/api/projects/p%201/repos/${ROOT_A}`, body: { baseBranch: null } }]);
});
