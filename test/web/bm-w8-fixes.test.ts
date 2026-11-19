// 에이전트 만들기 창의 프로젝트 기본값(예행 측정 J2) - 고를 수 있는 프로젝트가 꼭 하나면 미리 고르고, 여럿이면 '없음'(ORB-272 의 약속 그대로).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { transformSync } from "esbuild";
import * as clarify from "../../ui/src/lib/clarify.ts";
import * as labels from "../../ui/src/lib/labels.ts";
import * as brains from "../../ui/src/lib/brains.ts";
import * as confirm from "../../ui/src/lib/confirm.ts";
import * as setup from "../../ui/src/lib/setup.ts";

const loose = new Proxy({}, { get: (_, k) => (k === "__esModule" ? false : String(k)) });
const source = (file: string) => readFileSync(new URL(`../../ui/src/${file}`, import.meta.url), "utf8");
function load(file: string, mocks: Record<string, unknown>): Record<string, any> {
  const module = { exports: {} as Record<string, any> };
  runInNewContext(transformSync(source(file), { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx" }).code, {
    module, exports: module.exports,
    jsx: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props: props ?? {}, children }),
    require: (name: string) => (name === "react" ? { useState: (v: unknown) => [v, () => {}], useEffect() {} } : mocks[name] ?? loose),
  });
  return module.exports;
}
const dialogs = () => load("components/create-dialogs.tsx", { "@/lib/labels": labels, "@/lib/brains": brains, "@/lib/setup": setup, "@/lib/clarify": clarify });
const builder = () => load("components/agent-builder.tsx", { "@/lib/clarify": clarify, "@/lib/brains": brains, "@/lib/confirm": confirm });
const P = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `p${i + 1}`, name: `프로젝트 ${i + 1}` }));
const dirOf = (n: number, owner = true) => ({ projects: P(n), agents: [], brains: [], reviewProfiles: [], reviewProfilesError: false, owner });
const formDefault = (preset: Record<string, string>, n: number, owner = true): string => dialogs().agentFields(preset, dirOf(n, owner)).find((f: { name: string }) => f.name === "projectId").value;

test("양식 탭: 고를 수 있는 프로젝트가 꼭 하나면 미리 고른다 - 여럿이면 '없음'(말없이 첫째로 잡지 않는다, ORB-272)", () => {
  assert.equal(formDefault({}, 1), "p1");
  assert.equal(formDefault({}, 1, false), "p1", "owner 가 아니어도 하나면 그것");
  // 음성 대조: 여럿·없음이면 빈 값 그대로
  assert.equal(formDefault({}, 2), "", "여럿인데 첫 프로젝트로 잡혔다");
  assert.equal(formDefault({}, 3, false), "", "여럿인데 첫 프로젝트로 잡혔다(owner 아님)");
  assert.equal(formDefault({}, 0), "");
});

test("양식 탭: 정해 준 값이 이긴다 - 프로젝트 화면에서 연 창, 전사 대화의 초안(빈 값)", () => {
  assert.equal(formDefault({ projectId: "p2" }, 2), "p2");
  assert.equal(formDefault({ projectId: "p9" }, 1), "p9");
  // 프로젝트 없이(전사) 한 대화의 초안은 projectId 를 빈 값으로 넘긴다 - 하나뿐인 프로젝트로 바꿔 잡지 않는다
  assert.equal(formDefault({ projectId: "" }, 1), "");
});

test("설명 탭: 같은 기본 - 하나면 미리 고르고, 여럿이면 owner 는 '없음', 이어받는 대화는 그 대화의 프로젝트 그대로", () => {
  const { initialBuilderProject } = builder();
  assert.equal(initialBuilderProject("", true, ["p1"], false), "p1");
  assert.equal(initialBuilderProject("", true, ["p1", "p2"], false), "", "여럿인데 첫 프로젝트로 잡혔다");
  assert.equal(initialBuilderProject("", true, [], false), "");
  assert.equal(initialBuilderProject("p2", true, ["p1"], false), "p2", "정해 준 프로젝트가 이긴다");
  // 이어받는 전사 대화(preset 빈 값)는 하나뿐인 프로젝트로 바꿔 잡지 않는다 - 원래 대화와 프로젝트가 어긋나면 이어받기가 거절된다
  assert.equal(initialBuilderProject("", true, ["p1"], true), "");
  // 전체 owner 가 아니면 빈 값('없음')을 고를 수 없어 첫 프로젝트(전부터의 규칙)
  assert.equal(initialBuilderProject("", false, ["p1", "p2"], false), "p1");
  assert.equal(initialBuilderProject("", false, [], false), "");
});

test("두 탭의 기본 프로젝트는 같다(전체 owner, ORB-272 인수조건) - 0·1·2·3개", () => {
  const { initialBuilderProject } = builder();
  for (const n of [0, 1, 2, 3]) assert.equal(formDefault({}, n), initialBuilderProject("", true, P(n).map((p) => p.id), false), `프로젝트 ${n}개`);
});

test("소스: 설명 탭 칸의 처음 값은 그 규칙을 쓰고, 이어받기 대조와 초안의 프로젝트는 그대로 넘긴다", () => {
  const b = source("components/agent-builder.tsx").replaceAll("\r\n", "\n");
  assert.match(b, /useState\(initialBuilderProject\(preset, owner, projects\.map\(\(p\) => p\.id\), Boolean\(resumeClarifyId\)\)\)/);
  assert.match(b, /s\.projectId !== \(preset \|\| null\)/);
  const d = source("components/create-dialogs.tsx").replaceAll("\r\n", "\n");
  assert.match(d, /<AgentBuilder\n\s+projectId=\{preset\.projectId \?\? ""\}/);
  assert.match(d, /projectId: s\.projectId \?\? ""/);
});

test("확인 창 본문의 줄바꿈은 줄로 그려진다 - '한 줄 질문 + 짧은 항목'(배포 요청 확인 창이 한 문단으로 붙어 보이던 것)", () => {
  const c = source("components/common.tsx").replaceAll("\r\n", "\n");
  assert.match(c, /<AlertDialogDescription className="text-pretty whitespace-pre-line">\{confirm\}<\/AlertDialogDescription>/);
  // 줄바꿈으로 항목을 나눈 문구가 실제로 있다(없으면 이 고정은 뜻이 없다) - 항목은 세 줄 이하, 줄마다 한 문장
  const lines = (confirm.DEPLOY_REQUEST_CONFIRM.body as string).split("\n");
  assert.equal(lines.length, 3);
  for (const l of lines) assert.ok(l.length > 0 && l.length <= 40 && !/\. /.test(l), l);
});

test("만들기 창: 설명 탭은 목록을 받은 뒤에만 그린다 - 그 전에는 양식 탭과 같은 뼈대(좁은 리뷰 CODE-1)", () => {
  const d = readFileSync(new URL("../../ui/src/components/create-dialogs.tsx", import.meta.url), "utf8").replaceAll("\r\n", "\n");
  // 처음 값은 AgentBuilder 가 그려질 때 한 번 정해진다(useState) - 목록 전에 그리면 프로젝트가 하나여도 '없음'으로 굳는다
  assert.match(d, /const dirReady = useDir\(\)\.ready;\n  const blocked = dirReady \? createBlock\("agent", preset, permit\) : null;/);
  assert.match(d, /\{mode === "describe" \? \(\n\s+dirReady \? \(\n\s+<AgentBuilder\n[\s\S]{0,420}?\/>\n\s+\) : \(\n\s+<CreateLoading \/>\n\s+\)\n\s+\) : \(\n\s+<CreateBody /);
  // 양식 탭도 같은 뼈대를 쓴다(두 탭이 읽는 중에 같은 모양)
  assert.match(d, /if \(!ready\) return <CreateLoading \/>;/);
  // 목록 읽기에 실패했으면 뼈대(읽는 중)가 아니라 못 읽었다는 말과 「다시 읽기」 - 읽는 중과 못 읽음을 같은 모양으로 보이지 않는다
  assert.match(d, /function CreateLoading\(\) \{\n  const dir = useDir\(\);\n[^\n]*\n  if \(dir\.readyError\)\n    return \(\n      <StaleOrLoading>\n        <Notice tone="warn" action=\{<Button size="sm" variant="outline" onClick=\{\(\) => dir\.reloadDirectory\?\.\(\)\}>다시 읽기<\/Button>\}>\n          사람·에이전트·프로젝트 목록을 읽지 못했어요\.\n        <\/Notice>\n      <\/StaleOrLoading>\n    \);\n  return \(\n    <StaleOrLoading>\n      <div className="space-y-3 py-2" aria-busy="true">/);
  const hook = readFileSync(new URL("../../ui/src/hooks/use-directory.tsx", import.meta.url), "utf8");
  assert.match(hook, /readyError: \(people\.data === undefined \? people\.error : null\) \?\? \(agents\.data === undefined \? agents\.error : null\) \?\? \(projects\.data === undefined \? projects\.error : null\),/, "readyError 는 '한 번도 못 받은 목록의 읽기 오류'여야 한다 - 뜻이 바뀌면 이 갈래도 같이 본다");
});

test("예산: 열린 멈춤 줄의 원인 코드는 서버가 같은 멈춤에 쓰는 BUDGET_HARD(등급 원값 hard 가 아니다, 좁은 리뷰 CODE-2)", () => {
  const b = readFileSync(new URL("../../ui/src/pages/budget.tsx", import.meta.url), "utf8");
  const s = readFileSync(new URL("../../src/budget/budget.ts", import.meta.url), "utf8");
  assert.match(b, /i\.level === "hard" && <CodeHint code="BUDGET_HARD" \/>/);
  assert.doesNotMatch(b, /<CodeHint code=\{i\.level\}/);
  assert.match(s, /no\("BUDGET_HARD", `예산 한도에 닿아 멈춰 있어요/, "서버가 이 멈춤에 쓰는 코드 이름이 바뀌면 화면 표지도 같이 바꾼다");
});

test("첫 세팅: 로그인·키를 지금 확인하지 못한 모델의 안내가 순환하지 않는다(예행 측정 J1 Major)", () => {
  const f = readFileSync(new URL("../../ui/src/components/first-setup.tsx", import.meta.url), "utf8");
  // 전에는 이유 줄이 '「연결 확인」을 눌러 다시 확인'이라 하고, 누르면 '아래 이유를 봐 주세요'가 같은 이유 줄을 가리켰다
  assert.doesNotMatch(f, /눌러 다시 확인해 주세요/);
  assert.doesNotMatch(f, /probeUnchecked\(p\) \? "[^"]*아래 이유를 봐 주세요"/, "확인 못 한 결과의 알림이 다시 이유 줄을 가리킨다(순환)");
  assert.doesNotMatch(f, /probeUnchecked\(p\) \? "[^"]*다시 확인해 주세요"/);
  // 갈 길 둘: 이대로 다음 칸 · 잠시 뒤 다시 확인
  assert.match(f, /probeUnchecked\(p\) && " - 다음 칸으로 가도 돼요\. 다시 보려면 잠시 뒤 「연결 확인」을 눌러 주세요\."/);
  assert.match(f, /probeUnchecked\(p\) \? "지금은 확인하지 못했어요"/);
  // 못 본 것(로그인·키)을 '됐다'고 말하지 않는다 - 확인 못 한 갈래의 글에 '연결은 됐어요·된 상태'가 없어야 한다(주의할 점만 있는 갈래는 확인이 끝난 것이라 그 말을 쓴다)
  assert.doesNotMatch(f, /probeUnchecked\(p\) (?:&&|\?) "[^"]*연결은 (?:됐어요|된 상태)/);
  assert.match(f, /probeUnchecked\(p\) \? "모델을 연결했어요\. 확인 일부는 아직 못 했어요 - 이대로 다음 칸으로 가도 돼요"/);
  // '가도 된다'는 말의 근거: 주의 결과는 이 칸을 끝난 것으로 치고, 위임도 막지 않는다
  const setup = readFileSync(new URL("../../ui/src/lib/setup.ts", import.meta.url), "utf8");
  assert.match(setup, /if \(seen\.some\(\(s\) => s === "pass" \|\| s === "warn"\)\) return \{ state: "done", brains \};/);
  const delegate = readFileSync(new URL("../../src/delegate/delegate.ts", import.meta.url), "utf8");
  assert.match(delegate, /if \(probe\.status !== "pass" && probe\.status !== "warn"\) \{/, "주의(warn)가 위임을 막게 바뀌면 화면의 '다음 칸으로 가도 돼요'도 같이 바꾼다");
});
