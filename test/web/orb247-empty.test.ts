// ORB-247 - 빈 화면: 먼저 할 일을 말만 하지 않고 그 일을 하는 버튼을, 고를 것이 없으면 「다음」·제출을 끄고 이유를, 빈 상태 모양은 EmptyState 하나로.
// 순수 판정(ui/src/lib/empty.ts)은 직접 부르고, 화면 연결은 소스 글자로 본다(React 를 띄우지 않는다 - ui/CLAUDE.md).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { transformSync } from "esbuild";
import * as empty from "../../ui/src/lib/empty.ts";
import * as feedMotion from "../../ui/src/lib/feed-motion.ts";
import * as labels from "../../ui/src/lib/labels.ts";
import * as notePage from "../../ui/src/lib/note-page.ts";
import * as plain from "../../ui/src/lib/plain.ts";
import * as cardText from "../../ui/src/lib/card-text.ts";
import * as workTitle from "../../ui/src/lib/work-title.ts";
import * as route from "../../ui/src/lib/route.ts";
import * as runText from "../../ui/src/lib/run-text.ts";
import * as setup from "../../ui/src/lib/setup.ts";
import { NEED_PROJECT, agentAction, deployNeed, observeNeed, workNeed } from "../../ui/src/lib/empty.ts";
import { knownActivity } from "./home-render.ts";

const ui = (p: string): string => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const brain = (name: string) => ({ name, kind: "claude-code", label: name, model: null, permission: "workspace-write", timeoutSec: 900 });
const P = [{ id: "p1" }, { id: "p2" }];

test("ORB-247 observeNeed: 프로젝트 0 → 저장소·빈 프로젝트 · 일하는 에이전트 0 → 에이전트 만들기 · 고른 프로젝트에 없으면 그 프로젝트에 만들기 · 있으면 null", () => {
  assert.equal(observeNeed([], [], ""), NEED_PROJECT);
  assert.deepEqual(NEED_PROJECT.actions.map((a) => a.create), ["repo", "project"]);
  // 쉬는(paused)·은퇴·전사(projectId null) 에이전트는 관측을 맡을 수 없다(1단계 고르기 칸과 같은 기준)
  const none = observeNeed(P, [{ projectId: "p1", status: "paused" }, { projectId: null, status: "active" }, { projectId: "gone", status: "active" }], "");
  assert.match(none?.text ?? "", /모니터링을 맡을 에이전트/);
  assert.deepEqual(none?.actions[0], { label: "에이전트 만들기", create: "agent" });
  const agents = [{ projectId: "p1", status: "active" }];
  assert.equal(observeNeed(P, agents, ""), null, "아직 안 골랐는데 막았다");
  assert.equal(observeNeed(P, agents, "p1"), null);
  const other = observeNeed(P, agents, "p2");
  assert.deepEqual(other?.actions[0], { label: "이 프로젝트에 에이전트 만들기", create: "agent", preset: { projectId: "p2" } });
});

test("ORB-247 workNeed·deployNeed: 고를 것이 없을 때만 먼저 할 일 - 저장소가 먼저, 다음 대상, 그다음 확인된 대상", () => {
  assert.equal(workNeed([]), NEED_PROJECT);
  assert.equal(workNeed(P), null);
  assert.match(deployNeed(0, 0, 0, "p 1")?.text ?? "", /저장소/);
  // 이 프로젝트에 붙인다 - preset 이 없으면 저장소 양식 기본값이 '새 프로젝트'라 저장소 수가 계속 0(Codex r1)
  assert.deepEqual(deployNeed(0, 0, 0, "p 1")?.actions[0], { label: "저장소 붙이기", create: "repo", preset: { projectId: "p 1" } });
  assert.match(deployNeed(0, 0, 1, "p 1")?.text ?? "", /배포 대상이 없어요/);
  // 다른 화면이면 프로젝트 화면의 배포 대상 칸 그 자리로(맨 위가 아니라 칸을 펼치고 초점, DA-2)
  assert.equal(deployNeed(0, 0, 1, "p 1")?.actions[0]?.href, "#/projects/p%201?deploy=add");
  assert.match(deployNeed(0, 2, 1, "p 1")?.text ?? "", /연결을 확인한 배포 대상이 없어요.*이어서 붙이거나 설정에서 연결을 다시 확인/);
  assert.equal(deployNeed(1, 2, 1, "p 1"), null);
});

test("ORB-247 홈 머리·에이전트 버튼: 에이전트 0 이면 '지켜보고 있어요' 대신 첫 세팅 안내 · 모델이 없으면 에이전트 만들기 대신 모델 연결(첫 세팅 ④와 같은 기준)", () => {
  assert.deepEqual(agentAction({ brains: [] }).action, { label: "모델 연결하러 가기", href: "#/brains" });
  assert.ok(agentAction({ brains: [] }).hint);
  assert.deepEqual(agentAction({ brains: [brain("a")] }, "p1"), { action: { label: "에이전트 만들기", create: "agent", preset: { projectId: "p1" } }, hint: null });
  assert.equal(agentAction(undefined).action.create, "agent", "못 읽었을 때 모델 없음으로 단정했다");
  assert.equal(/state=\{null\}/.test(ui("components/first-setup.tsx")), false, "첫 세팅 ④에 상태 표지가 없다");
  assert.match(ui("components/first-setup.tsx"), /<Step n=\{4\} icon=\{Bot\} title="첫 에이전트" state="todo">/);
});

test("ORB-247 프로젝트가 없으면 먼저 만드는 길을 보이고 연결 시험을 끈다", () => {
  const wizard = ui("pages/observe-wizard.tsx");
  assert.match(wizard, /const missingSetup = observeNeed\(projects, dir\.agents, f\.projectId!\)/);
  assert.match(wizard, /projects\.length > 0 && select\("projectId"/);
  // #458: 자동으로 고른 담당도 1단계에서 늘 보이고 바꿀 수 있다 - 프로젝트가 없으면 여전히 칸이 없다
  assert.match(wizard, /projects\.length > 0 && agentField\(\)/);
  assert.match(wizard, /\{missingSetup && <NeedBox need=\{missingSetup\}/);
  assert.match(wizard, /next=\{step === 1 \? \{ label: "연결 시험하기", reason: [\s\S]*!projects\.length \? "프로젝트를 먼저 만들면 서버를 붙일 수 있어요\."/);
  assert.match(wizard, /이 프로젝트에 담당 에이전트가 없어요/);
  const page = ui("pages/observe.tsx");
  assert.match(page, /actions=\{isOwner \? <Button asChild><a href="#\/observe\/new\?step=1"/);
  assert.match(page, /<EmptyState\s+title="아직 모니터링 소스가 없어요"/);
  assert.doesNotMatch(page, /<Section title="아직 소스가 없어요">/);
});

test("ORB-247 이슈 만들기·배포 카드 받기: 고를 것이 없으면 칸 대신 먼저 할 일(같은 창에서 그 만들기로)", () => {
  const c = ui("components/create-dialogs.tsx");
  assert.match(c, /const need = kind === "work" \? workNeed\(dir\.projects\) : null;\n\s*if \(need !== null\) return <NeedBox need=\{need\} \/>;/);
  assert.match(c, /value: preset\.mode !== undefined && preset\.mode in MODE \? preset\.mode : "general"/);
  const d = ui("components/deploy.tsx");
  assert.match(d, /const need=deployNeed\(usable\.length,targets\.filter\(t=>!t\.archived\)\.length,project\?\.repos\.length\?\?0,projectId,\{offTargets:targets\.filter\(t=>t\.archived\)\.length,here,manage:canConfigure\}\);/);
  // 먼저 할 일이 있으면 양식(접힘) 대신 NeedBox - 양식이 아니라 접지 않는다
  assert.match(d, /return need\?<div id=\{DEPLOY_FORM_ID\} tabIndex=\{-1\} className="min-w-0 space-y-2"><h3 className="text-sm font-medium">배포 카드 받기<\/h3><NeedBox need=\{need\}\/><\/div>\n\s*:<details id=\{follow\?undefined:DEPLOY_FORM_ID\}[^\n]*<form/);
  // 배포 대상 칸 빈 상태는 꺼진 대상 수를 아는 deployTargetsEmpty 로(ORB-317 G-13) - 대상이 정말 없을 때의 글은 그대로
  assert.match(d, /<EmptyState compact \{\.\.\.deployTargetsEmpty\(q\.data\.targets\.filter\(t=>t\.archived\)\.length,q\.data\.canConfigure\)\}\/>/);
  assert.match(ui("lib/empty.ts"), /return \{ title: "아직 배포 대상이 없어요"/);
});

test("ORB-247 빈 상태 안의 버튼: 알림 채널·실행 환경·하트비트·SI/SM 요청·프로젝트 상세·메모리·홈·조직도", () => {
  // 추가 버튼은 전체 owner 에게만(서버도 403) - owner 가 아니면 머리 버튼 자체가 없다(TESTS-7: 옛 `action={owner && !adding ? <Button` 의 뜻을 새 모양으로)
  // ORB-510 R14: 빈 목록이면 추가 버튼은 빈 상태 안에 하나(머리는 채널이 있거나 양식을 열었을 때만) - 둘 다 owner 에게만, 같은 열기(jumpToForm)
  const ch = ui("pages/channels.tsx");
  assert.match(ch, /const toggleAdd = \(\) => \{\s*setAdding\(!adding\);\s*if \(!adding\) requestAnimationFrame\(\(\) => jumpToForm\("add-channel"\)\);/);
  assert.match(ch, /actions=\{\s*owner && \(adding \|\| chans\.length > 0\) \? \(\s*<Button[^>]*onClick=\{toggleAdd\}[\s\S]{0,120}?"알림 채널 추가"\}\s*<\/Button>\s*\) : undefined\s*\}/);
  assert.match(ch, /title=\{CHANNELS_EMPTY\.title\}\s*hint=\{owner \?[^\n]*\n\s*action=\{owner && <Button[^>]*onClick=\{toggleAdd\}><Plus \/> 알림 채널 추가<\/Button>\}/);
  assert.match(ui("lib/empty.ts"), /CHANNELS_EMPTY = \{ title: "아직 알림 채널이 없어요/);
  assert.doesNotMatch(ui("pages/channels.tsx"), /action=\{owner && !adding/);
  assert.match(ui("pages/exec.tsx"), /title="프로젝트가 아직 없어요"[^\n]*action=\{<span className="secondary-actions contents"><NeedButtons actions=\{NEED_PROJECT\.actions\} \/><\/span>\}/);
  const h = ui("pages/heartbeat.tsx");
  assert.match(h, /title="아직 지켜볼 프로젝트가 없어요"[^\n]*action=\{<span className="secondary-actions contents"><NeedButtons actions=\{NEED_PROJECT\.actions\} \/><\/span>\}/);
  assert.match(h, /title="정기 점검이 없어요"/);
  const head = h.slice(h.indexOf("<PageHeader"), h.indexOf("<StatusStrip"));
  assert.match(head, /onClick=\{\(\) => \{[\s\S]*setAdding\(true\)/);
  // 빈 칸 안에도 만드는 길이 있다(ORB-247 의 뜻 - 기준선 그대로). 머리 버튼과 합쳐 두 곳
  assert.match(h, /title="정기 점검이 없어요"[^\n]*action=\{<Button[^\n]*setAdding\(true\)/);
  assert.equal((h.match(/<CalendarClock \/> 점검 추가/g) ?? []).length, 2, "점검 만들기 진입점은 머리와 빈 칸 두 곳");
  assert.match(ui("pages/sism.tsx"), /title="먼저 프로젝트가 필요해요"[\s\S]{0,300}create: "project", preset: \{ mode: "sm" \}/);
  assert.equal(/오른쪽에서 고객사를/.test(ui("pages/sism.tsx")), false, "좁은 폭에선 양식이 아래인데 '오른쪽'이라 한다");
  const p = ui("pages/projects.tsx");
  assert.match(p, /p\.repos\.length === 0 \? <Button[^>]*disabled=\{manageWhy !== null\}[^>]*onClick=\{\(\) => openCreate\("repo", \{ projectId: p\.id \}\)\}/);
  assert.match(p, /!lead \? <Button[^>]*disabled=\{manageWhy !== null\}[^>]*onClick=\{\(\) => openCreate\("agent", \{ projectId: p\.id \}\)\}/);
  assert.match(ui("pages/memory.tsx"), /action=\{<NeedButtons actions=\{NEED_PROJECT\.actions\} size="default" \/>\}/);
  type Node = { type: unknown; props: Record<string, unknown>; children: unknown[] };
  const nodes = (v: unknown): Node[] => {
    if (Array.isArray(v)) return v.flatMap(nodes);
    if (!v || typeof v !== "object" || !("children" in v)) return [];
    return [v as Node, ...nodes(v.children)];
  };
  const text = (v: unknown): string => {
    if (typeof v === "string") return v;
    if (Array.isArray(v)) return v.map(text).join("");
    if (!v || typeof v !== "object" || !("children" in v)) return "";
    return text(v.children);
  };
  const module = { exports: {} as { HomePage: () => Node } };
  const agents = [{ id: "a", name: "담당", status: "active" }];
  const attention = { items: [], summary: { running: 0 } };
  const initialDir = {
    ready: true, attention, workLoaded: true, monitoringWork: [], agents: [], projects: [], work: [],
    leadOf: () => undefined, projectOf: () => undefined, moodOf: () => "idle",
  };
  let dir: Record<string, unknown> = initialDir;
  let why: string | null = null;
  const brainList = { data: { brains: [] }, error: null };
  const mocks: Record<string, unknown> = {
    react: { useMemo: (fn: () => unknown) => fn(), useState: (v: unknown) => [v, () => {}] },
    "@/hooks/use-directory": { useDir: () => dir, MOOD_TEXT: { idle: "쉬는 중" } },
    "@/hooks/use-permit": { usePermit: () => ({ whyCreate: (k: string) => k === "agent" ? why : null, canCreate: () => true }) },
    "@/hooks/use-route": { useQueryState: () => ["all", () => {}] },
    "@/hooks/use-activity": { useActivity: () => knownActivity },
    "@/hooks/use-api": { useApi: (path: string | null) => path === "/api/brains" ? brainList : { error: null } },
    "@/lib/store": { useStore: () => null },
    "@/lib/empty": empty, "@/lib/setup": setup, "@/lib/note-page": notePage, "@/lib/labels": labels,
    "@/lib/plain": plain, "@/lib/route": route, "@/lib/run-text": runText, "@/lib/feed-motion": feedMotion, "@/lib/card-text": cardText, "@/lib/work-title": workTitle,
  };
  const parts = new Proxy({}, { get: (_, key) => String(key) });
  const { code } = transformSync(ui("pages/home.tsx"), { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" });
  runInNewContext(code, {
    module, exports: module.exports, Fragment: "Fragment",
    jsx: (type: unknown, props: Node["props"] | null, ...children: unknown[]): Node => ({ type, props: props ?? {}, children }),
    require: (name: string) => mocks[name] ?? parts,
  });
  const render = () => nodes(module.exports.HomePage());
  const subtitle = () => text(render().find(n => n.type === "PageHeader")?.props.description);
  const action = render().find(n => n.type === "HomeAgentEmpty");
  assert.ok(action);
  assert.equal(action.props.brains, brainList);
  assert.equal(action.props.why, null);
  assert.ok(render().some(n => n.type === "FirstSetup"));
  assert.match(subtitle(), /지금 일하는 에이전트는 없어요/);
  assert.doesNotMatch(subtitle(), /지켜보고 있어요/);
  why = "에이전트를 만들 권한이 없어요";
  assert.equal(render().find(n => n.type === "HomeAgentEmpty")?.props.why, why);
  dir = { ...initialDir, agents };
  assert.match(subtitle(), /지금 일하는 에이전트는 없어요/);
  assert.equal(render().some(n => n.type === "FirstSetup"), false);
  assert.equal(render().some(n => n.type === "HomeAgentEmpty"), false);
  dir = { ...initialDir, ready: false };
  assert.match(subtitle(), /확인하는 중/);
  dir = { ...initialDir, attention: undefined };
  assert.match(subtitle(), /확인하는 중/);
  dir = { ...initialDir, attention: undefined, attentionError: new Error("읽기 실패") };
  assert.match(subtitle(), /확인하지 못했어요/);
  dir = { ...initialDir, attention: { ...attention, items: [{ kind: "blocked", href: "#/work/w", workOrigin: "monitoring" }] } };
  assert.match(subtitle(), /모니터링이 만든 이슈/);
  assert.doesNotMatch(subtitle(), /지금 기다리는 일이 없어요/);
  const alert = { kind: "alert", href: "#/budget", title: "확인할 알림", why: "이유", notificationId: "n" };
  dir = { ...initialDir, attention: { ...attention, items: [alert] } };
  assert.match(subtitle(), /확인이 필요한 알림/);
  assert.doesNotMatch(subtitle(), /지금 기다리는 일이 없어요/);
  assert.match(ui("pages/org.tsx"), /<AgentEmpty compact=\{false\}/);
  const common = ui("components/common.tsx");
  assert.match(common, /export function AgentEmpty[\s\S]{0,400}agentAction\(brains\.error === null \? brains\.data : undefined, projectId\)/);
});

test("ORB-247 빈 상태 제목에 이모지를 쓰지 않는다(화면마다 ✨🗂️📮💸🪙🌱 제각각이던 것)", () => {
  const files = ["components/common.tsx", "pages/home.tsx", "pages/approvals.tsx", "pages/budget.tsx", "pages/channels.tsx", "pages/memory.tsx", "pages/sism.tsx", "pages/skills.tsx", "pages/trackers.tsx", "pages/work.tsx"];
  const emoji = /[✨\u{1F5C2}\u{1F4EE}\u{1F4B8}\u{1FA99}\u{1F331}]/u;
  for (const f of files) {
    const s = ui(f);
    for (const m of s.matchAll(/<EmptyState\b[\s\S]*?\/>/g)) assert.equal(emoji.test(m[0]), false, `${f}: ${m[0].slice(0, 80)}`);
  }
  assert.match(ui("components/common.tsx"), /export function EmptyState\(\{ title = "지금은 할 일이 없어요",/);
});
