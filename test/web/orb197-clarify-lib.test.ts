// ORB-197 화면의 되묻기 대화 판정(ui/src/lib/clarify.ts) — 순수 함수. 초안은 정해진 칸만 양식에 넣고, 지침 저장 오류는 code 로 가른다.
import assert from "node:assert/strict";
import test from "node:test";
import * as c from "../../ui/src/lib/clarify.ts";
import type { Brain } from "../../ui/src/lib/types.ts";

const brain = (o: Partial<Brain>): Brain => ({ name: "b", kind: "claude-code", label: "b", model: null, permission: "read-only", timeoutSec: 60, ...o });

test("ORB-197-lib 초안 → 양식 값은 이름·직함·역할·지침만 — 서버 응답에 권한·스위치가 섞여 와도 넣지 않는다", () => {
  const injected = { name: "shop-lead", title: "가게 담당", role: "lead", instructions: "## 할 일\n주문", look: null, missing: [], notes: "", autoStart: true, autoPickup: true, permission: "workspace-write", brain: "codex", reportsTo: "x", heartbeatSec: 1 } as unknown as c.AgentDraftView;
  assert.deepEqual(Object.keys(c.draftPreset(injected)).sort(), ["instructions", "name", "role", "title"]);
  assert.deepEqual(c.DRAFT_FORM_KEYS, ["name", "title", "role", "instructions"]);
  assert.deepEqual(c.draftPreset({ name: null, title: null, role: null, instructions: "x", look: null, missing: ["name"], notes: "" }), { instructions: "x" });
});

test("ORB-197-lib 대화 응답 읽기·진행 글 — 모양이 깨지면 null, 진행은 '질문 n/20'", () => {
  const s = { id: "clr-1", purpose: "agent", projectId: null, agentId: null, brain: "b", status: "open", asked: 3, maxAsk: 20, busy: null, chat: [], draft: null, missing: ["name"], slotLabels: { name: "이름" } };
  assert.equal(c.readSession({ session: s })?.id, "clr-1");
  assert.equal(c.readSession(s)?.id, "clr-1");
  assert.equal(c.readSession({ session: { ...s, status: "weird" } }), null);
  assert.equal(c.readSession({ session: { ...s, chat: "x" } }), null);
  assert.equal(c.readSession(null), null);
  assert.equal(c.progressText(s), "질문 3/20");
  assert.equal(c.missingText(c.readSession(s)!), "이름");
});

test("ORB-197-lib 되묻기 두뇌는 서버 clarifyKind 와 같은 종류(claude-code·codex(ORB-219)·fake), 칸 글은 종류·로그인·모델", () => {
  const list = { brains: [brain({ name: "cc" }), brain({ name: "cx", kind: "codex" }), brain({ name: "api", kind: "orbit" }), brain({ name: "old", kind: "hermes", unsupported: true }), brain({ name: "oldcx", kind: "codex", unsupported: true })] };
  assert.deepEqual(c.clarifyBrains(list).map((b) => b.name), ["cc", "cx"]);
  assert.deepEqual(c.clarifyBrains({ nope: 1 }), []);
  assert.equal(c.clarifyBrainText(brain({ name: "cc", model: "opus" }), () => "Claude Code", () => "이 PC 로그인"), "cc · Claude Code · 이 PC 로그인 · 모델 opus");
  assert.match(c.clarifyBrainText(brain({ name: "cc" }), () => "k", () => "l"), /기본 모델/);
});

test("ORB-197-lib 지침 저장 오류 — CONFLICT 만 '새로 읽기', 같은 409 인 HOLD 는 서버 글 그대로", () => {
  const conflict = Object.assign(new Error("판이 바뀌었다"), { code: "CONFLICT", status: 409 });
  const hold = Object.assign(new Error("보류: 이유"), { code: "HOLD", status: 409 });
  assert.equal(c.instructionsErrorText(conflict), c.CONFLICT_TEXT);
  assert.equal(c.isConflict(conflict), true);
  assert.equal(c.instructionsErrorText(hold), "보류: 이유");
  assert.equal(c.isConflict(hold), false);
  assert.equal(c.remainingChars("a".repeat(10)), 7990);
  assert.equal(c.remainingChars("a\r\nb"), 7997);
  assert.equal(c.remainingChars("a".repeat(8001)), -1);
});

test("ORB-197-lib run 종류 글 — refs.clarify 가 있는 manual run 만 '에이전트 만들기 대화'", () => {
  const kinds = { manual: "직접", delegate: "위임" };
  assert.equal(c.runKindText({ kind: "manual", refs: { clarify: { id: "clr-1" } } }, kinds), "에이전트 만들기 대화");
  assert.equal(c.runKindText({ kind: "manual", refs: {} }, kinds), "직접");
  assert.equal(c.runKindText({ kind: "manual", refs: { clarify: "x" } }, kinds), "직접");
  assert.equal(c.runKindText({ kind: "delegate", refs: { clarify: { id: "c" } } }, kinds), "위임");
  assert.equal(c.runKindText({ kind: "odd" }, kinds), "odd");
});

test("ORB-197-lib 턴 결과 알림 — 막힘·실패만 경고, 질문·초안은 조용히", () => {
  assert.equal(c.turnNotice("asked"), null);
  assert.equal(c.turnNotice("drafted"), null);
  assert.equal(c.turnNotice("held")?.tone, "warn");
  assert.equal(c.turnNotice("failed")?.tone, "bad");
  assert.equal(c.turnNotice("fallback-ask")?.tone, "info");
});

test("ORB-197-R1 openQuestionIndex — 뒤에 요약 줄이 있어도 답하지 않은 최근 질문, 사람이 답했거나 닫혔으면 -1", () => {
  const q = { role: "assistant" as const, text: "q", question: { text: "q", options: [{ label: "a", description: "a" }, { label: "b", description: "b" }], recommended: 0 } };
  const sum = { role: "assistant" as const, text: "요약", summary: true };
  const human = { role: "human" as const, text: "a" };
  assert.equal(c.openQuestionIndex({ status: "open", chat: [q, sum] }), 0);
  assert.equal(c.openQuestionIndex({ status: "open", chat: [q, human, q, sum] }), 2);
  assert.equal(c.openQuestionIndex({ status: "open", chat: [q, human] }), -1);
  assert.equal(c.openQuestionIndex({ status: "open", chat: [q, human, { role: "assistant", text: "대체 질문", fallback: true }] }), -1);
  assert.equal(c.openQuestionIndex({ status: "drafted", chat: [q] }), -1);
  assert.equal(c.openQuestionIndex({ status: "open", chat: [] }), -1);
});

test("ORB-219-lib Codex 로 대화하면 '아무것도 바꾸지 못해요' 한 줄, 다른 두뇌·없음은 줄 없음", () => {
  assert.equal(c.clarifyBrainNote(brain({ kind: "codex" })), "이 대화에서 Codex 는 아무것도 바꾸지 못해요");
  assert.equal(c.clarifyBrainNote(brain({ kind: "claude-code" })), null);
  assert.equal(c.clarifyBrainNote(undefined), null);
});

test("ORB-218-lib 찾기 결과 줄 — Claude Code·Codex 둘 다, 로그인 안 됨·못 찾음·모름은 줄, 쓸 수 있으면(ready) 줄 없음", () => {
  const d = (kind: "claude-code" | "codex", found: boolean, status?: "logged-in" | "logged-out" | "unknown") => ({ kind, found, login: status ? { status, authMethod: null } : null });
  assert.deepEqual(c.detectLines(null), []);
  assert.deepEqual(c.detectLines([d("claude-code", true, "logged-in"), d("codex", true, "logged-in")]), []);
  assert.deepEqual(c.detectLines([d("claude-code", true, "logged-out"), d("codex", false)]), [
    "Claude Code 는 찾았지만 로그인이 확인되지 않았어요 — 터미널에서 claude 로 로그인해 주세요.",
    "이 PC 에서 Codex 를 찾지 못했어요.",
  ]);
  assert.deepEqual(c.detectLines([d("codex", true, "unknown")]), [
    "이 PC 에서 Claude Code 를 찾지 못했어요.",
    "Codex 는 찾았지만 로그인이 확인되지 않았어요 — 터미널에서 codex 로 로그인해 주세요.",
  ]);
  assert.equal(/보장하지 못해요|도구를 끈/.test(c.NO_TOOL_GUARANTEE), false, "어려운 말이 남았다");
  assert.match(c.NO_TOOL_GUARANTEE, /양식으로 바로 만들 수 있어요/);
});

test("ORB-219-lib Codex 만 연결돼 있어도 되묻기 두뇌가 있다(첫 세팅 4번이 설명해서 만들기로 열림) — orbit 만·지원 안 하는 codex 만이면 없다", () => {
  assert.deepEqual(c.clarifyBrains({ brains: [brain({ name: "cx", kind: "codex" })] }).map((b) => b.name), ["cx"]);
  assert.deepEqual(c.clarifyBrains({ brains: [brain({ name: "api", kind: "orbit" })] }), []);
  assert.deepEqual(c.clarifyBrains({ brains: [brain({ name: "oldcx", kind: "codex", unsupported: true })] }), []);
});
