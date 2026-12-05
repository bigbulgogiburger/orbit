// ORB-294 - 빈 화면·꺼진 버튼·확인창 말이 엇갈리던 곳(UAT44 D-28·Z-26·C-11·B-30·S31·S27·S65·S29·S04·S43·S64·S69·S23·S42).
// 순수 판정(ui/src/lib/empty.ts·confirm.ts)은 직접 부르고, 실행 기록 빈 상태는 runs.tsx 를 React 없이 실제로 그려 보고(orb255 와 같은 방식),
// 나머지 화면 연결은 소스 글자로 본다(ui/CLAUDE.md - ui 안에는 시험이 없다).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import * as empty from "../../ui/src/lib/empty.ts";
import { AGENT_NEED_BRAIN, BRAIN_LINK, NEED_BRAIN } from "../../ui/src/lib/brains.ts";
import { CANNOT_DELETE, brainDeleteConfirm, execDeleteConfirm } from "../../ui/src/lib/confirm.ts";

const ui = (p: string): string => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const BRAINS = { brains: [{ name: "claude", kind: "claude-code" }] };
const NO_BRAINS = { brains: [] };

test("ORB-294 D-28 runsEmpty: 일하는 에이전트가 없으면 만들러(모델이 없으면 모델 연결로), 있으면 하트비트로", () => {
  const none = empty.runsEmpty([], BRAINS);
  assert.equal(none.title, "아직 일하는 에이전트가 없어요");
  assert.deepEqual(none.action, { label: "에이전트 만들기", create: "agent" });
  assert.doesNotMatch(none.hint, /깨어나 일하면 여기에 남아요/, "에이전트가 없는데 '깨어나 일하면'");
  const noBrain = empty.runsEmpty([], NO_BRAINS);
  assert.deepEqual(noBrain.action, { label: BRAIN_LINK, href: "#/brains" });
  assert.equal(noBrain.hint, AGENT_NEED_BRAIN);
  // 은퇴한 에이전트만 있으면 일하는 에이전트가 없다
  assert.equal(empty.runsEmpty([{ status: "retired" }], BRAINS).title, "아직 일하는 에이전트가 없어요");
  for (const status of ["active", "paused"]) {
    const some = empty.runsEmpty([{ status: "retired" }, { status }], BRAINS);
    assert.equal(some.title, "실행 기록이 없어요");
    assert.deepEqual(some.action, { label: "하트비트로", href: "#/heartbeat" });
  }
  // 두뇌 목록을 못 읽었으면(undefined) 에이전트 만들기 - 만들기 창이 다시 안내한다(agentAction 과 같은 기준)
  assert.equal(empty.runsEmpty([], undefined).action.create, "agent");
});

type Node = { type: unknown; props: Record<string, unknown>; children: unknown[] };
const calls: (string | null)[] = [];
/** runs.tsx 를 React 없이 그려, 빈 실행 기록이 보이는 빈 상태(EmptyState)의 제목·안내·버튼을 꺼낸다. */
function renderEmpty(d: { ready?: boolean; agents: { status: string }[]; brains: unknown; why?: string | null }): { title?: unknown; hint?: unknown; actions?: unknown } {
  const module = { exports: {} as Record<string, any> };
  calls.length = 0;
  runInNewContext(transformSync(ui("pages/runs.tsx"), { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx" }).code, {
    module, exports: module.exports,
    jsx(type: unknown, props: Node["props"] | null, ...children: unknown[]) { return { type, props: props ?? {}, children }; },
    require(name: string) {
      if (name === "@/lib/empty") return empty;
      if (name === "@/hooks/use-directory") return { useDir: () => ({ ready: d.ready ?? true, agents: d.agents }) };
      if (name === "@/hooks/use-permit") return { usePermit: () => ({ whyCreate: () => d.why ?? null }) };
      if (name === "@/hooks/use-api") return { useApi: (p: string | null) => { calls.push(p); return { data: p === null ? undefined : d.brains, error: null, reload() {} }; } };
      return new Proxy({}, { get: (_, key) => String(key) });
    },
  });
  const outer = module.exports.RunRows({ runs: [] }) as Node;
  assert.equal(typeof outer.type, "function", "빈 실행 기록이 빈 상태 컴포넌트로 가지 않는다");
  const inner = (outer.type as (p: unknown) => Node)(outer.props);
  assert.equal(inner.type, "EmptyState");
  const action = inner.props.action as Node | undefined;
  // vm 안에서 만든 배열·객체라 같은 모양 비교를 위해 JSON 으로 옮긴다(없는 칸은 빠진다)
  return JSON.parse(JSON.stringify({ title: inner.props.title, hint: inner.props.hint, actions: action?.type === "NeedButtons" ? action.props.actions : action?.type === "Why" ? { why: action.props.why } : undefined }));
}

test("ORB-294 D-28 실행 기록 빈 상태를 실제로 그리면 그 일로 가는 버튼이 있다 · 만들 권한이 없으면 이유", () => {
  assert.deepEqual(renderEmpty({ agents: [], brains: BRAINS }), { title: "아직 일하는 에이전트가 없어요", hint: "에이전트를 만들면 깨어나 일한 기록이 여기에 남아요.", actions: [{ label: "에이전트 만들기", create: "agent" }] });
  assert.deepEqual(renderEmpty({ agents: [], brains: NO_BRAINS }).actions, [{ label: BRAIN_LINK, href: "#/brains" }]);
  assert.deepEqual(renderEmpty({ agents: [{ status: "active" }], brains: BRAINS }).actions, [{ label: "하트비트로", href: "#/heartbeat" }]);
  assert.deepEqual(calls, [null], "일하는 에이전트가 있는데 모델 목록을 읽었다");
  renderEmpty({ agents: [{ status: "retired" }], brains: BRAINS });
  assert.deepEqual(calls, ["/api/brains"]);
  assert.deepEqual(renderEmpty({ agents: [], brains: BRAINS, why: "권한 없음" }).actions, { why: "권한 없음" });
  // 두뇌 연결·하트비트는 권한과 무관한 길이라 그대로
  assert.deepEqual(renderEmpty({ agents: [{ status: "active" }], brains: BRAINS, why: "권한 없음" }).actions, [{ label: "하트비트로", href: "#/heartbeat" }]);
  // 목록을 아직 못 읽었으면 '에이전트가 없어요'라고 단정하지 않는다
  assert.deepEqual(renderEmpty({ ready: false, agents: [], brains: BRAINS }), { title: "실행 기록이 없어요" });
});

test("ORB-294 Z-26·C-11 고객사 탭 프로젝트 빈 칸은 만들기 버튼, 프로젝트 상세 이슈 빈 칸에 안내 한 줄", () => {
  const sism = ui("pages/sism.tsx");
  assert.doesNotMatch(sism, /프로젝트가 없어요\.<\/p>/, "맨 글 한 줄이 남았다");
  assert.equal((sism.match(/<ProjectNeed \/>/g) ?? []).length, 2, "프로젝트 잇기·공수 입력 두 칸");
  const common = ui("components/common.tsx");
  const need = common.slice(common.indexOf("export function ProjectNeed"), common.indexOf("/** 고를 것이 없어 칸 대신"));
  assert.match(need, /NEED_PROJECT\.actions\.filter\(\(a\) => a\.create !== undefined && permit\.whyCreate\(a\.create\) === null\)/, "할 수 없는 사람에게 버튼을 보인다");
  assert.match(need, /<NeedButtons actions=\{actions\} \/>/);
  assert.match(need, /<Why why=\{permit\.whyCreate\("project"\)\} \/>/);
  assert.deepEqual(empty.NEED_PROJECT.actions.map((a) => a.create), ["repo", "project"]);
  const projects = ui("pages/projects.tsx");
  // 안내 한 줄은 그대로 - 머리의 이슈 버튼을 가리키는 말은 그 버튼이 그려질 때(decideWhy === null)만(리뷰 W-7)
  assert.match(projects, /<ListGroup empty=\{<span>\{decideWhy === null \? "열린 이슈가 없어요\. 머리의 이슈 버튼으로 새 일을 만들 수 있어요\." : "열린 이슈가 없어요\."\}<\/span>\}/);
  assert.match(projects, /\{decideWhy === null && <Button variant="outline" onClick=\{\(\) => openCreate\("work", \{ projectId: p\.id \}\)\}>/, "빈 안내가 가리키는 버튼의 조건이나 변형이 다르다");
  assert.match(projects, /openCreate\("work", \{ projectId: p\.id \}\)/);
});

test("ORB-294 B-30·S31 모델이 없으면 만들기 창 두 탭·조직도·홈이 같은 말·같은 버튼", () => {
  assert.equal(NEED_BRAIN, "먼저 모델을 연결해 주세요.");
  assert.match(AGENT_NEED_BRAIN, /먼저 모델을 연결해 주세요/);
  const b = ui("components/agent-builder.tsx");
  const none = b.slice(b.indexOf('data-testid="agent-builder-no-brain"'), b.indexOf('data-testid="agent-builder"'));
  assert.match(b, /const noBrain = list\.error === null && !canMakeAgent\(list\.data\);/);
  // ORB-320 10: 두뇌가 0개면 이유 문장(AGENT_NEED_BRAIN)이 먼저, 두뇌를 연결하는 입구(두뇌 화면·이 PC 에서 찾기·API 키)는 그 아래 한 줄
  assert.match(none, /\{noBrain \? \(\s*<Notice tone="info">\{AGENT_NEED_BRAIN\}<\/Notice>\s*\) : \(\s*<Notice tone="info">\{NO_TOOL_GUARANTEE\}<\/Notice>/, "모델이 하나도 없는데 '양식으로 바로 만들 수 있어요'");
  const reason = none.indexOf("{AGENT_NEED_BRAIN}");
  const entries = none.indexOf('data-testid="agent-builder-brain-entries"');
  const link = none.indexOf("{noBrain && <BrainLinkButton />}", entries);
  assert.ok(reason >= 0 && entries > reason && link > entries, "이유보다 버튼이 먼저이거나 모델 화면 버튼이 입구 줄에 없다");
  assert.ok(none.indexOf("이 PC 에서 찾기", entries) > link && none.indexOf("API 키로 모델 만들기", entries) > link, "입구 버튼이 한 줄에 모이지 않았다");
  assert.match(b, /function BrainLinkButton\(\) \{[\s\S]{0,200}<a href="#\/brains" onClick=\{\(\) => closeCreate\(\)\}>\s*\{BRAIN_LINK\}/);
  const dialogs = ui("components/create-dialogs.tsx");
  assert.match(dialogs, /<span aria-hidden="true">▲<\/span> \{AGENT_NEED_BRAIN\}/);
  assert.match(dialogs, /\{BRAIN_LINK\}/);
  assert.doesNotMatch(dialogs, /모델부터 만들어 주세요|모델 화면으로 가기/);
  // 조직도 머리 버튼도 홈 첫 세팅 ④처럼 두뇌가 없으면 꺼진다
  const org = ui("pages/org.tsx");
  assert.match(org, /const noBrain = brains\.error === null && brains\.data !== undefined && !canMakeAgent\(brains\.data\);/);
  assert.match(org, /<Button className="rounded-md" disabled=\{noBrain\}/);
  assert.match(org, /\{noBrain && q\.data\.roots\.length > 0 && \(/, "빈 상태가 이미 말하는데 머리에서 또 말한다");
  const setup = ui("components/first-setup.tsx");
  assert.match(setup, /const canCreateAgent = unreadModels === null && canMakeAgent\(brains\.data\);/);
  const fourth = setup.slice(setup.indexOf("<Step n={4}"), setup.indexOf("</ol>"));
  assert.match(fourth, /<Button[^>]*disabled=\{!canCreateAgent\}[^]*?<Bot \/> 에이전트 만들기\s*<\/Button>/);
  assert.match(fourth, /<Hint>\{unreadModels \?\? \(canCreateAgent \? "[^"]+" : NEED_BRAIN\)\}<\/Hint>/);
});

test("ORB-294 S27·S65 지울 수 없는 대상의 확인창은 처음부터 '지금은 지울 수 없어요' + 이유 + 「닫기」만", () => {
  assert.deepEqual(CANNOT_DELETE, { title: "지금은 지울 수 없어요", label: "닫기" });
  const exec = execDeleteConfirm("원격", 2);
  assert.equal(exec.title, "지금은 지울 수 없어요"); assert.equal(exec.blocked, true);
  assert.match(exec.body, /실행 환경 원격을 쓰는 프로젝트가 있어요 - 먼저 아래에서 그 프로젝트의 실행 환경을 바꿔 주세요/);
  const brain = brainDeleteConfirm({ name: "gpt", auth: { mode: "vault-key" }, keyPresent: true }, [{ name: "리드", brain: "gpt", status: "active" }]);
  for (const c of [exec, brain]) assert.doesNotMatch(`${c.title} ${c.body}`, /지울까요|되돌릴 수 없어요/);
  const free = execDeleteConfirm("도커", 0);
  assert.equal(free.title, "실행 환경을 지울까요?"); assert.equal(free.blocked, false); assert.equal(free.body, "실행 환경 도커를 지워요. 되돌릴 수 없어요.");
  assert.equal(execDeleteConfirm("box", 0).body, "실행 환경 box를 지워요. 되돌릴 수 없어요.", "조사를 손으로 박지 않는다 - 영문은 읽는 소리로(박스, ORB-293)");
});

test("ORB-294 S29·S42·S43 오브 꾸미기 - 은퇴는 은퇴라고, 거절은 오류 색·기호, 꺼진 버튼은 보이는 이유 한 줄", () => {
  const org = ui("pages/org.tsx");
  assert.match(org, /canManage=\{q\.data\.canManageLook && a\.status !== "retired"\} retired=\{a\.status === "retired"\}/);
  assert.match(org, /\{retired \? "은퇴한 에이전트는 꾸밀 수 없어요\." : "이 프로젝트를 관리할 수 있는 사람만 오브를 꾸밀 수 있어요\."\}/);
  assert.match(org, /\{!live && mood !== "retired" && <span className="font-medium text-foreground">\{MOOD_TEXT\[mood\]\}<\/span>\}/, "머리에 '은퇴'가 두 번");
  const editor = org.slice(org.indexOf("function OrbLookEditor"));
  assert.match(editor, /setFailed\(true\); setMessage\(/);
  assert.match(editor, /failed && message\s*\? <p role="alert" className="break-words text-sm text-destructive"><StatusIcon status="failed" \/> \{message\}<\/p>/);
  assert.match(editor, /<Why id="orb-why" why=\{idleWhy\} \/>/);
  assert.equal((editor.match(/aria-describedby=\{idleWhy \? "orb-why" : undefined\}/g) ?? []).length, 2, "「모델에게 위임」·「적용」");
  assert.match(editor, /"어떻게 꾸밀지 적으면 모델에게 위임할 수 있어요"/);
  assert.match(editor, /"모델에게 위임해 새 오브가 나오면 적용할 수 있어요"/);
});

test("ORB-294 S04·S64·S69·S23 꺼진 버튼의 이유는 툴팁이 아니라 보이는 한 줄, 한 번만, 버튼 줄 밖에", () => {
  const budget = ui("pages/budget.tsx");
  assert.doesNotMatch(budget, /title=\{hard \? "멈춘 동안은/, "멈춤 체크 이유가 툴팁뿐");
  assert.doesNotMatch(budget, /"바꾼 것이 없어요" : undefined/, "설정 바꾸기 이유가 툴팁뿐");
  assert.match(budget, /: "경고 비율이나 '한도에서 멈춤'을 바꾸면 저장할 수 있어요"\}/);
  const ch = ui("pages/channels.tsx");
  assert.match(ch, /"지금 상한과 같아요 - 숫자를 바꾸면 저장할 수 있어요"/);
  assert.match(ch, /disabled=\{!ok\} disabledReason=\{capWhy\} onAct/);
  const work = ui("pages/work.tsx");
  const box = work.slice(work.indexOf("function DelegateBox"), work.indexOf("function DelegateRunRow"));
  // ORB-537-10: viewer 면 이유는 화면 위 한 줄(WORK_VIEWER_WHY_ID)만, 그 밖의 이유는 버튼 아래 한 줄
  assert.match(box, /disabledReason=\{viewer \? null : why\}\s*aria-describedby=\{viewer \? WORK_VIEWER_WHY_ID : undefined\}/);
  assert.doesNotMatch(box, /\{why && <p/, "이유 줄이 두 번");
  const setup = ui("components/first-setup.tsx");
  const row = setup.slice(setup.indexOf('htmlFor="setup-budget-limit"'), setup.indexOf("<Why why={limitWhy} />"));
  assert.ok(row.length > 0);
  assert.doesNotMatch(row, /disabledReason=/, "이유 글이 「정하기」와 「무제한」 사이에 낀다");
  // 이유 줄은 버튼 줄(「정하기」「무제한」「나중에」)이 닫힌 바로 뒤 - 버튼 사이에 끼지 않는다(Codex r1: 늘 참이던 단언을 바꿈)
  assert.match(setup, /나중에\s*<\/Button>\s*<\/div>\s*(?:\{\/\*[^*]*\*\/\}\s*)?<Why why=\{limitWhy\} \/>/, "이유 줄이 버튼 줄 바로 뒤가 아니다");
});
