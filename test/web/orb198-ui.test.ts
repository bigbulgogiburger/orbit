import { fieldParts } from "../helpers/field-parts.ts";
// ORB-198 화면 - 에이전트 대화창·일감 초안 카드·맡기기·결과 표시. 진짜 소스를 esbuild 로 바꿔 vm 에서 그린다(React 없음) + 소스 글자 검사.
// 막혀야 하는 것: [맡기기] 전에 요청을 보내는 것, 담당·자동 시작 같은 칸을 보내는 것, 초안 값을 사람이 고친 값 대신 보내는 것, 모델 글을 HTML 로 그리는 것.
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
const code = (p: string) => ui(p).replace(/^\s*\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");

type VNode = { type: unknown; props: Record<string, any>; children: unknown[] };
/** 컴포넌트 하나를 그린다 - useState 는 다시 그려도 값이 남는다(호출 순서 고정). */
function mount(file: string, name: string, props: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  const module = { exports: {} as Record<string, any> };
  const state: unknown[] = [];
  let i = 0;
  const react = { useId: () => "chat-answer", useState: (init: unknown) => { const k = i++; if (!(k in state)) state[k] = init; return [state[k], (v: unknown) => { state[k] = v; }]; } };
  const loose = new Proxy({}, { get: (_t, k) => (k === "__esModule" ? false : String(k)) });
  const src = transformSync(ui(file), { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code;
  runInNewContext(src, {
    module, exports: module.exports, Promise, Error, Fragment: "Fragment",
    jsx: (type: unknown, p: VNode["props"] | null, ...children: unknown[]) => ({ type, props: p ?? {}, children }),
    require: (n: string) => (n === "react" ? react : n === "cn" ? { cn: (...v: unknown[]) => v.filter(Boolean).join(" ") } : n === "@/components/common" ? fieldParts : n === "@/lib/clarify" ? clarify : n in extra ? extra[n] : n === "@/lib/store" ? { toast() {} } : loose),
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
    walk(module.exports[name](props));
    return out;
  };
  return render;
}
const textOf = (n: unknown): string => (Array.isArray(n) ? n.map(textOf).join("") : typeof n === "object" && n !== null && "children" in n ? textOf((n as VNode).children) : n === null || n === undefined || typeof n === "boolean" ? "" : String(n));

const DRAFT = { title: "설치 안내 쓰기", body: "## 목표\nREADME 에 설치 방법\n\n## 확인 필요\n- 완료 기준", kind: "task", priority: "P3", openQuestions: [], missing: ["done"], notes: "<b>모델 글</b>" };

test("ORB-198-ui 초안 카드 - 서버 초안으로 채우고, 고친 값만 [위임]로 보낸다(네 칸), 누르기 전에는 아무것도 보내지 않는다", async () => {
  const sent: unknown[] = [];
  const render = mount("components/work-draft-card.tsx", "WorkDraftCard", { draft: DRAFT, chat: [], slotLabels: { done: "완료 기준" }, onCommit: async (b: unknown) => void sent.push(b) });
  let tree = render();
  const field = (label: string) => tree.find((n) => n.props["aria-label"] === label)!;
  assert.equal(field("제목").props.value, DRAFT.title);
  assert.equal(field("본문").props.value, DRAFT.body);
  assert.match(textOf(tree), /확인 필요: 완료 기준/);
  field("제목").props.onChange({ target: { value: "사람이 고친 제목" } });
  tree = render();
  field("우선순위").props.onChange({ target: { value: "P1" } });
  tree = render();
  assert.equal(sent.length, 0, "[위임] 전에 보냈다");
  const btn = tree.find((n) => n.props["data-testid"] === "work-commit")!;
  await btn.props.onClick();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(sent, [{ title: "사람이 고친 제목", body: DRAFT.body, kind: "task", priority: "P1" }]);
  // 모델 글은 글자 그대로(Prose) - HTML 로 넣지 않는다
  const card = code("components/work-draft-card.tsx");
  assert.equal(/\bpost\b|\bapi\(|fetch\(|innerHTML|dangerouslySetInnerHTML/.test(card), false, "초안 카드가 직접 요청을 보내거나 HTML 을 넣는다");
  assert.match(card, /const notes = draftNotesToShow\(draft\.notes, chat\);[\s\S]*<Prose text=\{notes\}/); // ORB-302: 대화에 이미 보인 말은 빼고, 남은 글은 그대로 Prose
});

test("ORB-198-ui commitBody 는 네 칸만 - 담당·자동 시작 같은 칸이 섞여 와도 빠진다", () => {
  const out = clarify.commitBody({ ...{ title: "t", body: "b", kind: "task", priority: "P2" }, ...({ assigneeAgentId: "x", autoStart: true } as object) } as clarify.WorkCommitBody);
  assert.deepEqual(Object.keys(out).sort(), ["body", "kind", "priority", "title"]);
});

test("ORB-198-ui 대화창 읽기 전용 - 입력·보기 버튼·[지금 초안 만들기]가 없고, 진행은 '질문 n/20 · 모델 턴 n/40'", () => {
  const session = { id: "c", purpose: "work", projectId: "p", agentId: "a", brain: "b", status: "open", asked: 2, maxAsk: 20, turns: 4, maxTurns: 40, busy: null, chat: [{ role: "assistant", text: "질문", question: { text: "질문", options: [{ label: "가", description: "" }, { label: "나", description: "" }], recommended: 0 } }], draft: null, missing: [], slotLabels: {} };
  const ro = mount("components/clarify-chat.tsx", "ClarifyChat", { session, readOnly: true, onSend: async () => {}, onDraftNow: async () => {} })();
  assert.equal(ro.some((n) => n.type === "form"), false, "읽기 전용에 입력이 있다");
  assert.equal(ro.some((n) => n.type === "Button"), false, "읽기 전용에 버튼이 있다");
  assert.match(textOf(ro), /질문 2\/20/);
  assert.match(textOf(ro), /모델 턴 4\/40/);
  const rw = mount("components/clarify-chat.tsx", "ClarifyChat", { session, onSend: async () => {}, onDraftNow: async () => {} })();
  assert.ok(rw.some((n) => n.type === "Button" && /지금 초안 만들기/.test(textOf(n))), "[지금 초안 만들기]가 없다");
});

test("ORB-375 공용 대화는 서버의 활성 단계와 접수 시각만 표시한다", () => {
  const receivedAt = new Date().toISOString();
  const base = { id: "c", purpose: "work", status: "open", asked: 0, maxAsk: 20, busy: "turn", chat: [], missing: [] };
  const view = (s: unknown) => mount("components/clarify-chat.tsx", "ClarifyChat", { session: s, onSend: async () => {} })();
  const live = view({ ...base, turnProgress: { stage: "model", receivedAt } });
  assert.match(textOf(live), /모델의 답을 기다리고 있어요/);
  assert.ok(live.some((n) => n.type === "When" && n.props.iso === receivedAt));
  // #537-6: 서버가 대화를 잡았는데 단계가 아직 안 실린 틈은 '받는 중' - 모름(확인하지 못했어요)은 표에 없는 단계와 읽기 실패만
  assert.match(textOf(view(base)), /서버가 대화 요청을 받는 중이에요/);
  assert.doesNotMatch(textOf(view(base)), /확인하지 못했어요/);
  assert.match(textOf(view({ ...base, turnProgress: { stage: "future", receivedAt } })), /현재 단계를 확인하지 못했어요/);
  assert.doesNotMatch(textOf(view({ ...base, busy: null, turnProgress: { stage: "model", receivedAt } })), /모델의 답을 기다리고 있어요/);
});

test("R16- 되묻기 대화 답 직후의 틈은 보내는 중 · 받는 중이고, '확인하지 못했어요'는 읽기 실패 · 표에 없는 단계만", async () => {
  const receivedAt = new Date().toISOString();
  // 순수 함수 - 세 갈래
  assert.equal(clarify.turnStage({ busy: null }).text, clarify.SENDING_TURN_STAGE);
  assert.equal(clarify.turnStage({ busy: "turn" }).text, clarify.RECEIVING_TURN_STAGE);
  assert.equal(clarify.turnStage({ busy: "turn", turnProgress: { stage: "model", receivedAt } }, { readFailed: true }).text, clarify.UNKNOWN_TURN_STAGE);
  assert.equal(clarify.turnStage({ busy: "turn", turnProgress: { stage: "model", receivedAt } }, { readFailed: true }).receivedAt, null);
  assert.equal(clarify.turnStage({ busy: "turn", turnProgress: { stage: "future", receivedAt } }).text, clarify.UNKNOWN_TURN_STAGE);
  for (const t of [clarify.SENDING_TURN_STAGE, clarify.RECEIVING_TURN_STAGE]) assert.doesNotMatch(t, /확인하지 못했어요|모름/);
  // 대화창 - 사람이 보내고 아직 다시 읽기 전(로컬 전송 중): 서버 세션은 busy 없음
  const session = { id: "c", purpose: "work", status: "open", asked: 1, maxAsk: 20, busy: null, chat: [], missing: [] };
  let release: () => void = () => {};
  const render = mount("components/clarify-chat.tsx", "ClarifyChat", { session, onSend: () => new Promise<void>((r) => { release = () => r(); }) });
  render().find((n) => n.props["aria-label"] === "답")!.props.onChange({ target: { value: "네" } });
  void render().find((n) => n.type === "form")!.props.onSubmit({ preventDefault() {} });
  await new Promise((r) => setTimeout(r, 0));
  const sending = textOf(render());
  assert.match(sending, /대화 요청을 보내는 중이에요/);
  assert.doesNotMatch(sending, /확인하지 못했어요/);
  release();
  // 다시 읽기가 실패했으면(work-chat 이 알림) 그때만 모름
  const failed = mount("components/clarify-chat.tsx", "ClarifyChat", { session: { ...session, busy: "turn", turnProgress: { stage: "model", receivedAt } }, progressReadFailed: true, onSend: async () => {} })();
  assert.match(textOf(failed), /현재 단계를 확인하지 못했어요/);
  assert.doesNotMatch(textOf(failed), /모델의 답을 기다리고 있어요/);
  // work-chat 은 진행을 지우는 대신 읽기 실패를 알린다
  assert.match(code("components/work-chat.tsx"), /<ClarifyChat session=\{current\} progressReadFailed=\{Boolean\(list\.error\)\}/);
});

test("ORB-198-ui 화면 판정 함수 - 코드 읽기 안내·열린 대화·위임 결과·run 종류 글·답 턴 알림", () => {
  assert.deepEqual(clarify.readNotice({ purpose: "work", repo: { read: false, reason: "저장소가 여럿이에요" } }), { text: "코드를 읽지 않고 진행해요(저장소가 여럿이에요)", tone: "warn" });
  assert.equal(clarify.readNotice({ purpose: "work", repo: { read: true, reason: null } })?.tone, "info");
  assert.equal(clarify.readNotice({ purpose: "agent", repo: null }), null);
  const s = (status: string) => ({ status }) as clarify.ClarifySession;
  assert.equal(clarify.openWorkSession([s("saved"), s("drafted"), s("closed")])?.status, "drafted");
  assert.equal(clarify.openWorkSession([s("saved")]), null);
  assert.equal(clarify.commitText({ workItemId: "w", delegate: { runId: "r", status: "running", hold: null } }).tone, "ok");
  assert.match(clarify.commitText({ workItemId: "w", delegate: { runId: null, status: "not-started", hold: "ESTOP" } }).text, /이슈는 만들었고 위임은 보류됐어요: ESTOP/);
  assert.equal(clarify.runKindText({ kind: "manual", refs: { clarify: { purpose: "work" } } }, {}), "이슈 대화");
  assert.equal(clarify.runKindText({ kind: "manual", refs: { clarify: { purpose: "agent" } } }, {}), "에이전트 만들기 대화");
  assert.equal(clarify.turnNotice("answered"), null);
  assert.equal(clarify.workDraftOf({ name: "x", instructions: "y" }), null, "에이전트 초안을 이슈 초안으로 읽었다");
  assert.equal(clarify.turnsFull({ turns: 40, maxTurns: 40 }), true);
  assert.equal(clarify.noChatBrain("이 에이전트와 대화할 수 있는 모델이 없어요 - …"), true);
});

test("ORB-198-ui 에이전트 대화창 소스 - 요청은 /api/clarify(시작·턴·초안·닫기·위임)뿐, 결과는 기존 /api/work/:id/runs 읽기, 모델 없음엔 '이슈를 직접 만들어 위임'", () => {
  const c = code("components/work-chat.tsx");
  const posts = [...c.matchAll(/post(?:<[^>]+>)?\(\s*`?"?([^`",)]+)/g)].map((m) => m[1]);
  assert.ok(posts.length >= 5, posts.join(" "));
  for (const p of posts) assert.match(p!, /^\/api\/clarify/, `대화창이 /api/clarify 밖으로 보낸다: ${p}`);
  assert.match(c, /\/commit`, body\)/, "위임은 카드가 준 본문 그대로");
  assert.match(c, /useApi<RunsView>\(`\/api\/work\/\$\{enc\(workItemId\)\}\/runs`\)/);
  assert.match(c, /CREATE_WORK_INSTEAD/);
  assert.match(c, /resultId = result\?\.workItemId \?\? \(current === null \? \(past\.find\(\(s\) => s\.status === "saved" && s\.workItemId\)/, "새로 고친 뒤에도 가장 최근에 위임한 이슈의 실행 상태를 그려야 한다");
  assert.match(c, /openCreate\("work"\)/);
  assert.match(c, /readOnly=\{!can\}/);
  assert.equal(/innerHTML|dangerouslySetInnerHTML/.test(c), false);
  assert.match(ui("pages/org.tsx"), /<AgentWorkChat key=\{a\.id\} agentId=\{a\.id\} list=\{chatList\} \/>/);
  const work = ui("pages/work.tsx");
  assert.match(work, /이 이슈를 만든 대화/);
  assert.match(work, /<ClarifyChat session=\{s\} readOnly /);
});

// ── #234 감사(S135) - 코드를 못 읽는 일감 대화에는 읽게 하는 다음 길 ──
test("ORB-234 코드를 읽지 않는 이유마다 고칠 곳 링크 - 서버 이유 글과 맞춘다", () => {
  const s = (reason: string | null, read = false, projectId: string | null = "p 1") => ({ purpose: "work", repo: { read, reason }, projectId }) as const;
  assert.deepEqual(clarify.readNextStep(s("이 모델은 Claude Code 가 아니에요"), "a/1"), { text: "코드를 읽게 하려면 이 에이전트의 모델을 Claude Code 로 바꾼 뒤 새 대화를 시작해 주세요(이 대화는 시작할 때의 모델을 계속 써요)", href: "#/agents/a%2F1", focus: "agent-brain" }); // ORB-318 S135: 같은 화면이면 두뇌 고르기 칸으로
  assert.equal(clarify.readNextStep(s("이 모델의 읽기 전용 확인이 지금 판으로 통과(proved)하지 않았어요"), "a")?.href, "#/brains");
  assert.equal(clarify.readNextStep(s("프로젝트에 승인된 저장소가 없어요"), "a")?.href, "#/projects/p%201");
  assert.equal(clarify.readNextStep(s("프로젝트에 저장소가 여럿이에요"), "a")?.href, "#/projects/p%201");
  assert.match(clarify.readNextStep(s("기본 브랜치(master)의 커밋을 찾지 못했어요"), "a")!.text, /감시 branch/);
  for (const x of [s(null, true), s("프로젝트가 없는 대화예요", false, null), s("저장소 사본을 만들지 못했어요"), s("프로젝트에 저장소가 여럿이에요", false, null)]) assert.equal(clarify.readNextStep(x, "a"), null, JSON.stringify(x));
  assert.equal(clarify.readNextStep({ purpose: "agent", repo: null, projectId: null }, "a"), null);
  // 서버 이유 글이 바뀌면 다음 길이 조용히 사라진다 - 서버 원문(readPlan 의 none("…"))과 맞는지 본다.
  const engine = readFileSync(new URL("../../src/clarify/engine.ts", import.meta.url), "utf8");
  for (const head of ["이 모델은 Claude Code 가 아니에요", "이 모델의 읽기 전용 확인", "프로젝트에 승인된 저장소가 없어요", "프로젝트에 저장소가 여럿이에요", "기본 브랜치("]) assert.ok(engine.includes(`"${head}`) || engine.includes(`\`${head}`), head);
  const chat = readFileSync(new URL("../../ui/src/components/work-chat.tsx", import.meta.url), "utf8");
  assert.match(chat, /const next = current \? readNextStep\(current, agentId\) : null;/);
  assert.match(chat, /\{next && <> - <a href=\{next\.href\}/);
});
