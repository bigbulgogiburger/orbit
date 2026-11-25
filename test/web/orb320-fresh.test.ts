import { fieldParts } from "../helpers/field-parts.ts";
// ORB-320 — 빈 서버(fresh)의 두뇌·에이전트 만들기 흐름 결함. 1번(Major): 두뇌 화면이 서버가 보관한 마지막 연결 확인을 읽지 않아 '아직 안 함'.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import * as clarifyLib from "../../ui/src/lib/clarify.ts";
import { join } from "node:path";
import { AGENT_NEED_BRAIN, PROBE_STATE, authChip, brainKindText, brainPickText, keyRejectText, savedProbe } from "../../ui/src/lib/brains.ts";
import { brainStep, statusFor } from "../../ui/src/lib/setup.ts";
import { STUCK_WHY, agentFormWhy } from "../../ui/src/lib/clarify.ts";
import { runLine } from "../../ui/src/lib/run-text.ts";
import { titledByWhy } from "../../ui/src/lib/plain.ts";
import { WORK_NEED_PROJECT } from "../../ui/src/lib/empty.ts";
import type { Brain } from "../../ui/src/lib/types.ts";
import { CLARIFY_TURN_DONE, heldRunError } from "../../src/clarify/engine.ts";

const ROOT = join(import.meta.dirname, "..", "..");
const ui = (p: string): string => readFileSync(join(ROOT, "ui", "src", p), "utf8");
const src = (p: string): string => readFileSync(join(ROOT, "src", p), "utf8");
const brain = (o: Partial<Brain> = {}): Brain => ({ name: "codex", kind: "codex", label: "codex", model: null, permission: "workspace-write", timeoutSec: 600, auth: { mode: "cli-login" }, ...o });

test("ORB-320 1 [Major] 모델 카드가 서버가 보관한 마지막 연결 확인을 읽는다 - 홈 첫 세팅과 같은 판정·같은 말", () => {
  const b = brain({ lastProbe: { status: "pass", at: "2026-11-16T05:00:00.000Z" } });
  assert.deepEqual(savedProbe(b), { status: "pass", at: "2026-11-16T05:00:00.000Z" });
  assert.equal(statusFor(b, {}), "pass", "홈 첫 세팅 판정과 다르다");
  assert.equal(brainStep({ brains: [b] }, false, {}).state, "done", "홈 첫 세팅이 연결됨이 아니다");
  assert.equal(PROBE_STATE.pass.text, "연결됨");
  // 설정이 바뀌어 서버가 null 을 주거나 모양이 이상하면 모름 — '연결됨'을 지어내지 않는다(fail-closed)
  for (const lastProbe of [null, undefined, { status: "ok", at: "x" }, "pass"] as unknown[]) assert.equal(savedProbe(brain({ lastProbe } as Partial<Brain>)), null, String(lastProbe));
  const page = ui("pages/brains.tsx");
  assert.match(page, /const saved = probe \? null : savedProbe\(b\);/);
  // ORB-329 20: 확인 안 한 두뇌는 홈 첫 세팅과 같은 말('연결 확인 필요')
  assert.match(page, /savedState \? <Tone tone=\{savedState\.tone\}>[^]*?: <Tone tone="muted">\{PROBE_NOT_YET\}<\/Tone>/, "보관 결과가 있어도 '연결 확인 필요'");
  assert.match(page, /data-testid="brain-saved-probe"/);
  assert.match(page, /onAct=\{\(\) => post<unknown>\(`\/api\/brains\/\$\{enc\(b\.name\)\}\/probe`/);
  // 홈 첫 세팅도 같은 표에서 말을 꺼낸다
  assert.match(ui("components/first-setup.tsx"), /PROBE_STATE\[st\]\.text/);
  assert.match(ui("lib/setup.ts"), /return savedProbe\(b\)\?\.status;/);
});

test("ORB-320 2 모델 고르기 이름표 - '이름 · 종류 · 로그인 · 모델' 한 꼴, 'codex - codex' 없음(양식 두 곳)", () => {
  assert.equal(brainPickText(brain()), `codex · ${brainKindText(brain())} · ${authChip(brain()).text} · 기본 모델`);
  const t = brainPickText(brain({ model: "gpt-x" }));
  assert.doesNotMatch(t, / - /);
  assert.equal(t.split("codex").length - 1, 1, "이름을 두 번 썼다");
  assert.match(t, /· 모델 gpt-x$/);
  for (const f of ["components/create-dialogs.tsx", "pages/org.tsx"]) {
    assert.doesNotMatch(ui(f), /`\$\{b\.name\} - \$\{b\.label\}`/, f);
    if (f === "pages/org.tsx") {
      assert.match(ui(f), /brains\.map\(\(b\) => \[b\.name, b\.label && b\.label !== b\.name \? `\$\{b\.name\} · \$\{b\.label\}` : b\.name\]\)/); // 선택지는 짧게, 그래도 이름(name)은 늘 보인다(고른 뒤 전체 꼴은 아래 한 줄)
      assert.match(ui(f), /brainPickText\(brains\.find/);
    } else assert.match(ui(f), /brainPickText\(b\)/, f);
  }
});

test("ORB-320 3 은퇴한 에이전트 - 깨우기 간격·새 오브·하트비트 안내 대신 '은퇴해서 더 일하지 않아요', 은퇴 뒤 알림", () => {
  const org = ui("pages/org.tsx");
  assert.match(org, /export const RETIRED_NOTE = "은퇴해서 더 일하지 않아요/);
  assert.match(org, /ok=\{retiredToast\(a\.name\)/, "은퇴 뒤 알림이 없다"); // ORB-329 4: 알림은 띠와 다른 말(한 일만)
  assert.match(org, /a\.status === "retired" \? RETIRED_NOTE/);
  assert.match(org, /\["깨우는 간격", a\.status === "retired" \? "깨우지 않아요\(은퇴\)" :/);
  assert.match(org, /a\.status === "retired" && runs\.length === 0 \? <p[^>]*>\{RETIRED_RUNS_EMPTY\}<\/p> : <AgentRunRows/, "빈 실행 칸이 하트비트를 권한다");
  // 꾸밀 수 없으면 새 오브 칸·미리 보기 안내가 없다
  assert.match(org, /\{canManage && <div className="flex min-w-0 flex-col items-center justify-center gap-2 rounded-lg bg-muted\/50 p-3">\{proposal \?/);
  assert.match(org, /: canManage && <p role="status"/);
});

test("ORB-320 4 모델 카드 버튼 줄 - 종류와 상관없이 윗줄 확인, 아랫줄 고치기·지우기", () => {
  const page = ui("pages/brains.tsx");
  const box = page.slice(page.indexOf('data-testid="brain-actions"'), page.indexOf("</article>", page.indexOf('data-testid="brain-actions"')));
  const top = box.indexOf('<div className="flex flex-wrap items-center gap-2">');
  const bottom = box.indexOf('<div className="flex flex-wrap items-center justify-end gap-2">');
  assert.ok(top >= 0 && bottom > top, "두 줄 칸이 없다");
  const above = box.slice(top, bottom);
  const below = box.slice(bottom);
  assert.ok(page.indexOf("/probe`", page.indexOf("function BrainCard")) < page.indexOf("hidden={!expanded}"), "연결 확인은 접힌 상세 밖에서 바로 누를 수 있어야 한다");
  assert.match(above, /읽기 전용 확인/);
  assert.doesNotMatch(above, /고치기|<DeleteBrain/);
  assert.match(below, /고치기/);
  assert.match(below, /<DeleteBrain/);
});

test("ORB-320 5·6 같은 말 한 번·버튼 이름은 「」로 실제 이름 - 키 거절, 폴더 찾기", () => {
  const t = keyRejectText(new Error("시크릿 저장소 잠김"), "sk-secret");
  assert.match(t, /「키 저장」을 누르면 키만 보내요/);
  assert.doesNotMatch(t, /저장을 누르면/);
  assert.match(ui("components/brain-dialog.tsx"), /\{keyProblem === null \? "모델은 이미 저장했어요\. 지금은 키만 다시 넣을 수 있어요 - " : ""\}다른 설정은/);
  const dialogs = ui("components/create-dialogs.tsx");
  assert.match(dialogs, /경로를 모르면 「폴더 찾기」로/);
  assert.doesNotMatch(dialogs, /\[폴더 찾기\]/);
});

test("ORB-320 7·14 실행 줄 - 예산 없음으로 막힌 대화는 이유 한 번(딱딱한 '미설정' 없이), '자료로 받았어요' 대신 무엇을 했는지", () => {
  assert.equal(heldRunError("BUDGET_UNSET"), "되묻기 대화가 예산을 아직 정하지 않아 멈췄어요");
  const held = { kind: "manual", status: "held", outcome: "BUDGET_UNSET", error: "되묻기 대화가 예산 미설정으로 멈췄어요 - 예산을 정하세요", refs: { clarify: { id: "c", purpose: "agent", turn: 0 } } };
  const line = runLine(held);
  assert.equal(line.reason, null, "같은 이유를 두 번 말한다");
  assert.match(line.text, /^예산이 정해지지 않아 시작하지 않았어요/);
  // 대화가 아닌 막힘은 이유 줄을 그대로 둔다
  assert.notEqual(runLine({ kind: "delegate", status: "held", outcome: "admission:ESTOP", summary: "검사 직전 막혔어요", error: "ESTOP: 모두 멈춤 중이에요", refs: {} }).reason, null);
  assert.doesNotMatch(CLARIFY_TURN_DONE, /자료로 받았어요/);
  assert.match(src("clarify/engine.ts"), /summary: CLARIFY_TURN_DONE/);
  assert.doesNotMatch(src("skills/draft-runs.ts"), /자료로 받았어요/);
  // 이미 저장된 옛 요약도 화면에서는 새 문장
  assert.equal(runLine({ kind: "manual", status: "succeeded", summary: "되묻기 대화의 두뇌 답을 자료로 받았어요", refs: { clarify: { id: "c" } } }).text, CLARIFY_TURN_DONE);
  assert.doesNotMatch(runLine({ kind: "manual", status: "succeeded", summary: "만들기 대화의 두뇌 답을 자료로 받았어요", refs: {} }).text, /자료로 받았어요/);
});

test("ORB-320 8 막힌 대화는 보내기·Enter·초안 버튼을 끄고 이유 줄, 「다시 보낼게요」로만 다시 켠다", () => {
  const c = ui("components/clarify-chat.tsx");
  assert.match(c, /const stuck = band && unlockedAt !== session\.chat\.length;/);
  assert.match(c, /if \(!stuck && text\.trim\(\) !== ""\) void send\(text\);/);
  assert.match(c, /!waiting && !stuck && text\.trim\(\) !== ""\);/);
  assert.match(c, /disabled=\{waiting \|\| stuck \|\| text\.trim\(\) === ""\}/);
  assert.match(c, /disabled=\{waiting \|\| stuck\} onClick=\{\(\) => act\(onDraftNow\)\}/);
  assert.match(c, /onClick=\{\(\) => setUnlockedAt\(session\.chat\.length\)\}>\s*다시 보낼게요/);
  assert.match(STUCK_WHY, /「다시 보낼게요」/);
});

test("ORB-320 9 홈 미확인 항목 카드 - 제목이 프로젝트 이름과 같으면 무엇이 미확인 항목인지가 제목", () => {
  assert.deepEqual(titledByWhy("UAT45-rc-proj", "검사 규칙(.orbit/policy.json)이 없어요 - 저장소 화면에서 만드는 법과 예시를 보세요", "UAT45-rc-proj"), { title: "검사 규칙(.orbit/policy.json)이 없어요", body: "저장소 화면에서 만드는 법과 예시를 보세요" });
  assert.deepEqual(titledByWhy("p", "결정해 주세요", "p"), { title: "결정해 주세요", body: "" });
  // 이름이 다르면(저장소 이름이 붙은 제목 등) 그대로
  assert.deepEqual(titledByWhy("p · repo", "미확인 항목 1개 - x", "p"), { title: "p · repo", body: "미확인 항목 1개 - x" });
  assert.deepEqual(titledByWhy("p", "", "p"), { title: "p", body: "" });
  const home = ui("pages/home.tsx");
  assert.match(home, /const line = i\.run \? runLine\(i\.run, estop\?\.now\) : undefined;/);
  assert.match(home, /const title = attentionTitle\(i\);\s+const body = recommendLine\(attentionBody\(i, line\)\);/);
  assert.match(home, /decision \? \{ title, body \} : titledByWhy\(title, body, dir\.projectOf\(i\.projectId\)\?\.name\)/);
});

test("ORB-320 10·11 모델 0개 - 양식 「만들기」의 이유는 진짜 막힌 이유(모델 없음)", () => {
  assert.equal(agentFormWhy({ role: "lead", projectId: "", brain: "" }, true), AGENT_NEED_BRAIN);
  assert.match(AGENT_NEED_BRAIN, /\.$/, "문장 끝 마침표");
  // 두뇌가 있으면 예전 판단 그대로
  assert.match(agentFormWhy({ role: "lead", projectId: "", brain: "codex" }, true)!, /담당은 맡을 프로젝트/);
  assert.equal(agentFormWhy({ role: "builder", projectId: "p1", brain: "codex" }, true), null);
});

test("ORB-320 13 환경변수 모델 표지에 변수 이름 - 「고치기」를 열지 않아도", () => {
  const chip = authChip(brain({ kind: "orbit", auth: { mode: "env", env: "ANTHROPIC_API_KEY" }, options: { keyEnv: "ANTHROPIC_API_KEY" } }));
  assert.equal(chip.sym, "$");
  assert.match(chip.text, /^환경변수 ANTHROPIC_API_KEY$/);
  assert.equal(authChip(brain()).text.includes("환경변수"), false);
  assert.match(ui("pages/brains.tsx"), /<Tone tone=\{auth\.tone\} title=\{auth\.text\}>/);
});

test("ORB-320 15 #/work 빈 칸 - 제목 아래 할 일 설명, 「새 이슈」이 꺼진 이유 한 줄", () => {
  assert.match(WORK_NEED_PROJECT.hint, /저장소를 붙이면 프로젝트가 같이 생기고/);
  const w = ui("pages/work.tsx");
  assert.match(w, /title=\{WORK_NEED_PROJECT\.title\}\s*hint=\{WORK_NEED_PROJECT\.hint\}/);
  assert.match(w, /<Why id="work-new-why" why=\{dir\.projects\.length === 0 \? WORK_NEED_PROJECT\.why : null\} \/>/);
  assert.match(w, /aria-describedby=\{dir\.projects\.length === 0 \? "work-new-why" : undefined\}/);
});

// 진짜 clarify-chat 을 React 없이 그린다 — 상태는 여러 번 그려도 이어진다(누른 버튼이 다음 그림에 반영).
type VNode = { type: unknown; props: Record<string, any>; children: unknown[] };
function chatHarness(session: unknown) {
  const sent: string[] = [];
  const state: unknown[] = [];
  let i = 0;
  const react = { useId: () => "chat-answer", useState: (init: unknown) => { const k = i++; if (!(k in state)) state[k] = init; return [state[k], (v: unknown) => { state[k] = typeof v === "function" ? (v as (x: unknown) => unknown)(state[k]) : v; }]; } };
  const loose = new Proxy({}, { get: (_t, k) => (k === "__esModule" ? false : String(k)) });
  const module = { exports: {} as Record<string, any> };
  runInNewContext(transformSync(ui("components/clarify-chat.tsx"), { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
    module, exports: module.exports, Promise, Error, Fragment: "Fragment",
    jsx: (type: unknown, props: VNode["props"] | null, ...children: unknown[]) => ({ type, props: props ?? {}, children }),
    require: (name: string) => (name === "react" ? react : name === "cn" ? { cn: (...v: unknown[]) => v.filter(Boolean).join(" ") } : name === "@/components/common" ? fieldParts : name === "@/lib/clarify" ? clarifyLib : name === "@/lib/store" ? { toast() {}, rememberChatReturn() { return true; } } : loose),
  });
  const render = (): VNode[] => {
    i = 0;
    const out: VNode[] = [];
    const walk = (n: unknown) => {
      if (Array.isArray(n)) return n.forEach(walk);
      if (typeof n !== "object" || n === null || !("children" in n)) return;
      const v = n as VNode;
      if (typeof v.type === "function") return walk((v.type as (p: unknown) => unknown)({ ...v.props, children: v.children }));
      out.push(v);
      v.children.forEach(walk);
    };
    walk(module.exports.ClarifyChat({ session, onSend: async (t: string) => { sent.push(t); }, onDraftNow: async () => { sent.push("<draft>"); }, draftLabel: "지금 초안 만들기" }));
    return out;
  };
  return { render, sent };
}
const textOf = (n: unknown): string => (Array.isArray(n) ? n.map(textOf).join("") : typeof n === "object" && n !== null && "children" in n ? textOf((n as VNode).children) : n === null || n === undefined || typeof n === "boolean" ? "" : String(n));

test("ORB-320 8 동작 - 막힌 대화에서 남은 질문의 보기·초안·보내기 모두 보내지 않고, 「다시 보낼게요」 뒤에만 보낸다(Codex r1)", async () => {
  const question = { role: "assistant", text: "어떤 역할?", question: { text: "역할", options: [{ label: "리뷰 담당", description: "" }, { label: "구현 담당", description: "" }], recommended: 0 } };
  const held = { role: "assistant", text: "예산을 아직 정하지 않아 멈췄어요 - 예산을 정한 뒤 다시 보내 주세요", held: true, code: "BUDGET_UNSET" };
  const session = { id: "clr-1", purpose: "agent", projectId: null, agentId: null, brain: "b", status: "open", asked: 1, maxAsk: 20, busy: null, chat: [question, held], draft: null, missing: [], slotLabels: {} };
  const h = chatHarness(session);
  let tree = h.render();
  const option = tree.find((n) => typeof n.props.onClick === "function" && textOf(n).includes("리뷰 담당"));
  assert.ok(option, "질문 보기 버튼을 찾지 못했다");
  assert.equal(option.props.disabled, true, "막힌 대화인데 보기 버튼이 켜져 있다");
  option.props.onClick(); // 꺼진 버튼을 억지로 눌러도
  const draft = tree.find((n) => typeof n.props.onClick === "function" && textOf(n).includes("지금 초안 만들기"));
  assert.equal(draft?.props.disabled, true);
  draft!.props.onClick();
  // 글을 넣은 뒤 보내기(양식 제출)와 Enter 도 보내지 않는다
  tree.find((n) => n.props["aria-label"] === "답")!.props.onChange({ target: { value: "그냥 보내 볼게요" } });
  tree = h.render();
  const submit = tree.find((n) => n.props.type === "submit")!;
  assert.equal(submit.props.disabled, true, "막힌 대화인데 보내기가 켜져 있다");
  tree.find((n) => n.type === "form")!.props.onSubmit({ preventDefault() {} });
  let prevented = false;
  tree.find((n) => n.props["aria-label"] === "답")!.props.onKeyDown({ key: "Enter", shiftKey: false, keyCode: 13, repeat: false, nativeEvent: { isComposing: false }, preventDefault() { prevented = true; } });
  assert.equal(prevented, true, "Enter 가 줄바꿈으로 새어 나갔다");
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(h.sent, [], "막힌 대화에서 보냈다");
  assert.ok(textOf(tree).includes(STUCK_WHY), "막힌 이유 줄이 없다");
  // 「다시 보낼게요」를 누르면 그 대화 길이에서만 다시 켜진다
  tree.find((n) => typeof n.props.onClick === "function" && textOf(n).includes("다시 보낼게요"))!.props.onClick();
  tree = h.render();
  const again = tree.find((n) => typeof n.props.onClick === "function" && textOf(n).includes("리뷰 담당"))!;
  assert.equal(again.props.disabled, false);
  again.props.onClick();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(h.sent, ["리뷰 담당"]);
});
