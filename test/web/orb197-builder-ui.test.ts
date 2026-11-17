// ORB-197 화면 소스 — 설명해서 만들기는 에이전트를 만들지 않고(저장은 기존 POST /api/agents 하나), 스위치는 초안과 무관하게 늘 꺼진 채 시작하며,
// 두뇌가 없을 때 #196 의 createOnly 연결 길을 다시 쓰고, 대화 창은 목적과 무관하며, 지침 고치기는 version 과 CONFLICT code 로 다룬다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import * as clarify from "../../ui/src/lib/clarify.ts";

const uiDir = fileURLToPath(new URL("../../ui/src/", import.meta.url));
const ui = (p: string) => readFileSync(join(uiDir, p), "utf8").replaceAll("\r\n", "\n");
/** 주석을 뺀 코드 — 설명 글이 아니라 실제로 부르는 길만 본다. */
const code = (p: string) => ui(p).replace(/^\s*\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");

test("ORB-197-ui 에이전트 양식의 스위치는 preset·초안과 무관하게 false 로 시작하고, agentFields 는 권한·스위치·모델을 preset 에서 읽지 않는다", () => {
  const src = ui("components/create-dialogs.tsx");
  assert.match(src, /\{ name: "autoPickup", [^}]*type: "checkbox", value: false \}, \/\/ GUARD:orb153-pickup-label/);
  assert.match(src, /\{ name: "autoStart", [^}]*type: "checkbox", value: false \}, \/\/ GUARD:orb153-start-label/);
  assert.match(src, /GUARD:orb184-review-brain/);
  const body = src.slice(src.indexOf("export function agentFields"), src.indexOf("/** 에이전트 만들기 - 설명해서"));
  assert.ok(body.length > 200);
  for (const k of ["autoPickup", "autoStart", "brain", "reviewBrain", "reportsTo", "heartbeatSec", "permission"]) assert.equal(new RegExp(`preset\\.${k}\\b`).test(body), false, `preset.${k} 를 읽는다`);
  assert.match(src, /draftPreset\(s\.draft\)/, "초안은 draftPreset 으로만 양식에 넣는다");
});

test("ORB-197-ui 설명해서 만들기 화면은 에이전트를 만들지 않는다 - /api/agents 를 부르는 곳은 양식의 [만들기] 하나, 대화 API 는 /api/clarify 뿐", () => {
  const builder = code("components/agent-builder.tsx");
  const chat = code("components/clarify-chat.tsx");
  assert.equal(/\/api\/agents/.test(builder), false);
  assert.equal(/\/api\/agents/.test(chat), false);
  assert.equal(/\bpost\b|\bapi\(|fetch\(/.test(chat), false, "대화 창이 직접 요청을 보낸다(목적 중립이 아니다)");
  assert.equal(/agent|에이전트/i.test(chat), false, "대화 창에 에이전트 목적 글이 박혔다");
  const dialogs = ui("components/create-dialogs.tsx");
  assert.equal((dialogs.match(/post<Agent>\("\/api\/agents"/g) ?? []).length, 1);
  assert.match(dialogs, /put\(`\/api\/clarify\/\$\{enc\(preset\.clarifyId\)\}\/saved`, \{ agentId: a\.id \}\)/);
});

test("ORB-197-ui 모델이 없으면 #196 연결 길(목록 다시 읽기 + connectBody createOnly + CONFLICT 는 NAME_TAKEN)·API 키 모델 창·양식으로 직접", () => {
  const b = ui("components/agent-builder.tsx");
  assert.match(b, /const fresh = await get<unknown>\("\/api\/brains"\)\.catch\(\(\) => null\);\n\s*const plan = connectBody\("claude-code", taken, fresh\);/);
  assert.match(b, /code === "CONFLICT"[\s\S]{0,80}throw new Error\(NAME_TAKEN\)/);
  assert.match(b, /openCreate\("brain"\)/);
  assert.match(b, /NO_TOOL_GUARANTEE/);
  assert.match(b, /FORM_INSTEAD/);
  assert.match(b, /clarifyBrains\(list\.data\)/, "되묻기 모델 판정을 lib 밖에서 했다");
  assert.equal(/"claude-code"\s*\|\||kind === "codex"/.test(b), false);
});

test("ORB-218-ui 되묻기 모델이 없으면 '양식으로 직접'이 맨 위 주 버튼, 안내는 info 톤·오류 꼬리 없음, 찾기 줄은 lib(Claude Code·Codex), Codex 한 줄", () => {
  const b = ui("components/agent-builder.tsx");
  const none = b.slice(b.indexOf('data-testid="agent-builder-no-brain"'), b.indexOf('data-testid="agent-builder"'));
  assert.ok(none.length > 0, "모델 없음 분기를 찾지 못했다");
  const form = none.indexOf("{FORM_INSTEAD}");
  const notice = none.indexOf("{NO_TOOL_GUARANTEE}");
  assert.ok(form >= 0 && notice >= 0 && form < notice, "'양식으로 직접'이 안내보다 먼저가 아니다");
  assert.equal((none.match(/\{FORM_INSTEAD\}/g) ?? []).length, 1, "모델 없음 분기에 '양식으로 직접'이 두 번 있다");
  assert.match(none, /<Notice tone="info">\{NO_TOOL_GUARANTEE\}<\/Notice>/);
  assert.equal(/tone="warn"/.test(none), false, "모델 없음 안내가 경고 톤이다");
  assert.equal(/Claude Code 모델이 필요해요|로그인이 확인되지 않았어요/.test(b), false, "안내 글이 컴포넌트에 박혀 있다(lib 로)");
  assert.match(none, /detectLines\(detected\)/);
  // 주 버튼은 '양식으로 직접' 하나 — 나머지(찾기·이걸로 연결·API 키)는 보조 모양
  const primary = none.slice(0, notice);
  assert.equal(/variant=/.test(primary), false, "'양식으로 직접'이 주 버튼 모양이 아니다");
  for (const m of none.slice(notice).matchAll(/<(?:ActionButton|Button)\b[^>]*?>/gs)) assert.match(m[0], /variant="(?:outline|ghost)"/, m[0].slice(0, 60));
  assert.match(b, /clarifyBrainNote\(/);
  // 첫 세팅 4번·만들기 창 모두 같은 AgentBuilder 를 거친다
  assert.match(ui("components/first-setup.tsx"), /openCreate\("agent"/);
  assert.match(ui("components/create-dialogs.tsx"), /<AgentBuilder\b/);
});

test("ORB-197-ui 지침 고치기 - version 을 보내고, CONFLICT 만 새로 읽기, 성공 뒤 다시 읽기(미리 바꾸지 않음), 남은 글자", () => {
  const org = ui("pages/org.tsx");
  const ed = org.slice(org.indexOf("function InstructionsEditor"), org.indexOf("/** 모델·AI 리뷰 모델 바꾸기"));
  assert.match(ed, /api\("PATCH", `\/api\/agents\/\$\{enc\(agent\.id\)\}`, \{ version: agent\.version, instructions: text \}\)/);
  assert.match(ed, /isConflict\(e\)/);
  assert.match(ed, /CONFLICT_NOTICE/); // ORB-256: 충돌 띠는 무엇을 누르면 어떻게 되는지까지
  assert.match(ed, /after=\{refresh\}/);
  assert.match(ed, /remainingChars\(text\)/);
  assert.equal(/setAgent|mutate|optimistic/.test(ed), false);
});

test("ORB-197-ui 고급 설정 접힘 - SpecForm 의 advanced 칸도 같은 값으로 보낸다, 대화 글은 Prose(글자 그대로)", () => {
  const f = ui("components/spec-form.tsx");
  assert.match(f, /advanced\?: boolean/);
  assert.match(f, /<summary[^>]*>고급 설정<\/summary>/);
  assert.match(f, /for \(const f of fields\)/, "보낼 값은 접힘과 무관하게 모든 칸");
  const chat = ui("components/clarify-chat.tsx");
  assert.match(chat, /<Prose /);
  assert.equal(/dangerouslySetInnerHTML|innerHTML/.test(chat + ui("components/agent-builder.tsx")), false);
});

test("ORB-197-ui run 줄의 종류 글 - 되묻기 대화 run 은 '에이전트 만들기 대화'(runKindText)", () => {
  // ORB-255: 두 화면이 runKindLabel(run-text)을 부르고, 그 함수가 되묻기 대화 이름을 runKindText 에 맡긴다
  assert.match(ui("pages/runs.tsx"), /runKindLabel\(r\)/);
  assert.match(ui("pages/home.tsx"), /runKindLabel\(r\)/);
  assert.match(ui("lib/run-text.ts"), /return runKindText\(r, RUN_KIND\);/);
});

// ── R1: 요약 줄 뒤의 질문 보기 — 진짜 소스(clarify-chat.tsx)를 esbuild 로 바꿔 vm 에서 그린다(React 없음) ──
type VNode = { type: unknown; props: Record<string, any>; children: unknown[] };
function renderChat(session: unknown, onSend: (t: string) => Promise<void>): VNode[] {
  const module = { exports: {} as Record<string, any> };
  const state: unknown[] = [];
  let i = 0;
  const react = { useState: (init: unknown) => { const k = i++; if (!(k in state)) state[k] = init; return [state[k], (v: unknown) => { state[k] = v; }]; } };
  const loose = new Proxy({}, { get: (_t, k) => (k === "__esModule" ? false : String(k)) });
  const src = transformSync(ui("components/clarify-chat.tsx"), { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code;
  runInNewContext(src, {
    module, exports: module.exports, Promise, Error, Fragment: "Fragment",
    jsx: (type: unknown, props: VNode["props"] | null, ...children: unknown[]) => ({ type, props: props ?? {}, children }),
    require: (name: string) => (name === "react" ? react : name === "cn" ? { cn: (...v: unknown[]) => v.filter(Boolean).join(" ") } : name === "@/lib/clarify" ? clarify : name === "@/lib/store" ? { toast() {} } : loose),
  });
  const out: VNode[] = [];
  const walk = (n: unknown) => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (typeof n !== "object" || n === null || !("children" in n)) return;
    const v = n as VNode;
    if (typeof v.type === "function") return walk((v.type as (p: unknown) => unknown)({ ...v.props, children: v.children }));
    out.push(v);
    v.children.forEach(walk);
  };
  walk(module.exports.ClarifyChat({ session, onSend }));
  return out;
}
const textOf = (n: unknown): string => (Array.isArray(n) ? n.map(textOf).join("") : typeof n === "object" && n !== null && "children" in n ? textOf((n as VNode).children) : n === null || n === undefined || typeof n === "boolean" ? "" : String(n));
const q = (t: string, labels: string[]) => ({ role: "assistant", text: t, question: { text: t, options: labels.map((l) => ({ label: l, description: `${l} 설명` })), recommended: 0 } });
const sessionWith = (chat: unknown[]) => ({ id: "clr-1", purpose: "agent", projectId: null, agentId: null, brain: "b", status: "open", asked: 5, maxAsk: 20, busy: null, chat, draft: null, missing: [], slotLabels: {} });

test("ORB-197-R1 마지막 줄이 요약이어도 답하지 않은 질문에 보기 버튼이 그려지고, 누르면 그 label 로 보낸다 - 이미 답한 옛 질문에는 보기가 없다", async () => {
  const sent: string[] = [];
  const chat = [q("옛 질문", ["옛-가", "옛-나"]), { role: "human", text: "옛-가" }, q("다섯째 질문", ["새-가", "새-나"]), { role: "assistant", text: "지금까지 정한 내용(질문 5/20)\n이름: x", summary: true }];
  const tree = renderChat(sessionWith(chat), async (t) => void sent.push(t));
  const buttons = tree.filter((n) => n.type === "Button");
  assert.ok(buttons.some((b) => /새-가/.test(textOf(b))), "요약 줄 뒤의 질문에 보기가 없다");
  assert.equal(buttons.some((b) => /옛-가/.test(textOf(b))), false, "이미 답한 옛 질문에 보기가 그려졌다");
  const pick = buttons.find((b) => /새-나/.test(textOf(b)))!;
  await pick.props.onClick();
  assert.deepEqual(sent, ["새-나"]);
  // 닫힌 대화·사람이 이미 답한 뒤에는 어떤 보기도 없다
  assert.equal(renderChat({ ...sessionWith(chat), status: "drafted" }, async () => {}).filter((n) => n.type === "Button" && /새-가/.test(textOf(n))).length, 0);
  assert.equal(renderChat(sessionWith([...chat, { role: "human", text: "직접 답" }]), async () => {}).filter((n) => n.type === "Button" && /새-가/.test(textOf(n))).length, 0);
});
