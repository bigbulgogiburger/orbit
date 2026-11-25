// ORB-256 - 같은 것을 두 탭(또는 두 사람)이 볼 때: 지침 칸이 되돌아가지 않고 「새로 읽기」로 풀림, 409 알림에 「새로 읽기」,
// 다른 곳에서 먼저 답한 승인 카드 알림, 고르던 배포 대상이 꺼지면 한 줄.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import * as clarify from "../../ui/src/lib/clarify.ts";
import * as concurrent from "../../ui/src/lib/concurrent.ts";

const ui = (p: string) => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
type Node = { type: unknown; props: Record<string, any>; children: unknown[] };
const nodes = (v: unknown): Node[] => (Array.isArray(v) ? v.flatMap(nodes) : v && typeof v === "object" && "children" in v ? [v as Node, ...(v as Node).children.flatMap(nodes)] : []);
const text = (v: unknown): string => (Array.isArray(v) ? v.map(text).join("") : v && typeof v === "object" && "children" in v ? text((v as Node).children) : typeof v === "string" ? v : "");

/** 진짜 InstructionsEditor 를 작은 React 대역(상태 칸)으로 여러 번 그린다 - 다른 탭의 저장은 agent 값을 바꿔 다시 그리는 것으로. */
function editorHarness() {
  const slots: unknown[] = [];
  let i = 0;
  const react = {
    useState(v: unknown) { const k = i++; if (!(k in slots)) slots[k] = v; return [slots[k], (x: unknown) => { slots[k] = typeof x === "function" ? (x as (y: unknown) => unknown)(slots[k]) : x; }]; },
    useRef: (v: unknown) => ({ current: v }), useEffect() {}, useMemo: (f: () => unknown) => f(), useCallback: (f: unknown) => f, useId: () => "id",
  };
  const module = { exports: {} as Record<string, any> };
  const names = new Proxy({}, { get: (_t, k) => (k === "__esModule" ? false : String(k)) });
  runInNewContext(transformSync(`${ui("pages/org.tsx")}\nexport { InstructionsEditor };`, { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
    module, exports: module.exports, Fragment: "Fragment",
    jsx: (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]) => ({ type, props: props ?? {}, children }),
    require(n: string) {
      if (n === "react") return react;
      if (n === "cn") return { cn: (...v: unknown[]) => v.filter(Boolean).join(" ") };
      if (n === "@/lib/clarify") return clarify;
      if (n === "@/lib/concurrent") return concurrent;
      return names;
    },
  });
  let refreshed = 0;
  const render = (instructions: string) => {
    i = 0;
    // 상태 갱신이 그리기 중에 일어나면(서버 값 맞추기) React 처럼 한 번 더 그린다
    let tree = module.exports.InstructionsEditor({ agent: { id: "a", version: 1, instructions }, refresh: () => { refreshed++; } });
    i = 0;
    tree = module.exports.InstructionsEditor({ agent: { id: "a", version: 1, instructions }, refresh: () => { refreshed++; } });
    return tree;
  };
  const area = (t: unknown) => nodes(t).find((n) => n.type === "Textarea")!;
  const save = (t: unknown) => nodes(t).find((n) => n.type === "ActionButton" && text(n) === "지침 저장")!;
  const reload = (t: unknown) => nodes(t).find((n) => n.type === "Button" && text(n) === concurrent.RELOAD_LABEL);
  return { render, area, save, reload, refreshed: () => refreshed };
}

test("ORB-256 두 탭 지침 ① 탭2 가 안 고친 채 탭1 이 저장 - 탭2 는 조용히 새 글을 받고, 그 위에 친 글이 되돌아가지 않는다", () => {
  const h = editorHarness();
  let t = h.render("처음 지침");
  assert.equal(h.area(t).props.value, "처음 지침");
  assert.equal(h.save(t).props.disabled, true, "고친 것 없는데 저장이 켜져 있다");
  t = h.render("탭1 이 고친 지침"); // 다른 탭이 저장 → SSE 로 다시 읽음
  assert.equal(h.area(t).props.value, "탭1 이 고친 지침");
  assert.equal(h.reload(t), undefined, "안 고쳤는데 충돌 띠를 띄웠다");
  h.area(t).props.onChange({ target: { value: "탭1 이 고친 지침 더함" } });
  t = h.render("탭1 이 고친 지침");
  assert.equal(h.area(t).props.value, "탭1 이 고친 지침 더함", "입력이 되돌아갔다");
  assert.equal(h.save(t).props.disabled, false, "고쳤는데 저장이 꺼져 있다");
});

test("ORB-256 두 탭 지침 ② 탭2 가 고치는 중에 탭1 이 저장 - 덮지 않고 띠 + 「새로 읽기」, 누르면 새 글로 풀리고 저장은 꺼진다", () => {
  const h = editorHarness();
  let t = h.render("처음 지침");
  h.area(t).props.onChange({ target: { value: "탭2 가 쓰는 중" } });
  t = h.render("처음 지침");
  t = h.render("탭1 두 번째 저장");
  assert.equal(h.area(t).props.value, "탭2 가 쓰는 중", "쓰던 글을 남의 글로 덮었다");
  const btn = h.reload(t);
  assert.ok(btn, "「새로 읽기」 버튼이 없다");
  assert.ok(text(nodes(t).find((n) => n.type === "Notice")).includes(concurrent.CONFLICT_NOTICE), "무엇을 누르면 어떻게 되는지 안내가 없다");
  assert.equal(h.save(t).props.disabled, true, "충돌 중인데 저장이 켜져 있다(남의 글을 덮어쓴다)");
  btn!.props.onClick();
  assert.equal(h.refreshed(), 1, "새로 읽기가 서버 값을 다시 읽지 않는다");
  t = h.render("탭1 두 번째 저장");
  assert.equal(h.area(t).props.value, "탭1 두 번째 저장");
  assert.equal(h.reload(t), undefined, "새로 읽은 뒤에도 띠가 남았다");
  assert.equal(h.save(t).props.disabled, true, "새로 읽은 뒤(바뀐 것 없음) 저장이 켜져 있다");
  // 풀린 뒤 다시 고칠 수 있다
  h.area(t).props.onChange({ target: { value: "이제 내 글" } });
  t = h.render("탭1 두 번째 저장");
  assert.equal(h.area(t).props.value, "이제 내 글");
});

test("ORB-256 버전 충돌 409 알림에는 「새로 읽기」 - 모든 실행 버튼 공통, 누르면 화면의 읽기를 다시(ORB-292: HOLD 409 는 새로 읽기 아님)", () => {
  assert.equal(concurrent.isConflictError({ status: 409, code: "HOLD" }), true);
  assert.equal(concurrent.isConflictError({ status: 400, code: "CONFLICT" }), true);
  assert.equal(concurrent.isConflictError({ status: 403, code: "FORBIDDEN" }), false);
  assert.equal(concurrent.isConflictError(new Error("x")), false);
  assert.equal(concurrent.isConflictError(null), false);
  // ORB-292: 「새로 읽기」는 다른 곳에서 먼저 바뀐 거절만 - 판정 보류(HOLD)는 다시 읽어도 그대로다
  assert.equal(concurrent.isStaleConflict({ status: 409, code: "CONFLICT", raw: "다른 곳에서 먼저 고쳤어요 - 새로 읽고 다시 하세요", detail: { version: 3 } }), true);
  assert.equal(concurrent.isStaleConflict({ status: 409, code: "HOLD", raw: "BUDGET_UNSET: 예산 미설정이에요", hint: "BUDGET_UNSET" }), false);
  const common = ui("components/common.tsx");
  assert.match(common, /failToast\(e\);/);
  assert.match(ui("lib/store.ts"), /next\.kind === "reload" \? \{ label: RELOAD_LABEL, run: bumpChange \}/);
  // 알림이 버튼을 그린다(있을 때만)
  const store = ui("lib/store.ts");
  assert.match(store, /export function toast\(text: string, tone: Tone = "info", action\?: ToastAction\)/);
  assert.match(ui("components/toaster.tsx"), /t\.action\?\.run\(\);\n\s+dismissToast\(t\.id\);/);
  // 지침 저장처럼 오류 글을 바꿔 다시 던지는 곳도 코드를 남긴다
  assert.doesNotMatch(clarify.CONFLICT_TEXT, /새로 읽기/, "알림 글과 버튼이 '새로 읽기'를 두 번 말한다");
  assert.match(ui("pages/org.tsx"), /throw Object\.assign\(new Error\(instructionsErrorText\(e\)\), \{ code: \(e as \{ code\?: unknown \} \| null\)\?\.code \}\);/);
});

test("ORB-256 다른 곳에서 먼저 답한 승인 카드 - 열려 있던 같은 판이 남의 답으로 닫히면 알림, 내 답·만료·새 판은 조용히", () => {
  const open = { id: "a", version: 1, status: "open" };
  const c = concurrent;
  const seq = (steps: ((s: concurrent.AnswerWatch) => { state: concurrent.AnswerWatch; notify: boolean })[]) => {
    let s = c.WATCH0;
    const out: boolean[] = [];
    for (const f of steps) { const r = f(s); s = r.state; out.push(r.notify); }
    return out;
  };
  const mark = (m: concurrent.ApprovalMark) => (s: concurrent.AnswerWatch) => c.watchMark(s, m);
  const sent = (s: concurrent.AnswerWatch) => ({ state: c.watchSent(s, open), notify: false });
  const done = (ok: boolean) => (s: concurrent.AnswerWatch) => c.watchDone(s, ok);
  assert.deepEqual(seq([mark(open), mark({ ...open, status: "answered" })]), [false, true], "남이 답했는데 조용하다");
  assert.deepEqual(seq([mark(open), mark({ ...open, status: "applied" })]), [false, true]);
  assert.deepEqual(seq([mark(open), sent, mark({ ...open, status: "answered" }), done(true)]), [false, false, false, false], "내 답인데 알렸다");
  // Codex r2: 내 답이 먼저 끝나고 그 뒤에 다시 읽어도(after=refresh) 내 답이다 - 적용까지 이어져도 조용
  assert.deepEqual(seq([mark(open), sent, done(true), mark({ ...open, status: "answered" }), mark({ ...open, status: "applied" })]), [false, false, false, false, false], "내 답 뒤 다시 읽기를 남의 답이라 했다");
  // Codex r1: 내 요청이 가는 중에 남이 먼저 답함 → 내 요청 실패 → 그때 알린다(영영 빠지지 않는다)
  assert.deepEqual(seq([mark(open), sent, mark({ ...open, status: "answered" }), done(false)]), [false, false, false, true], "남의 답을 내 요청 실패 뒤에도 알리지 않았다");
  assert.deepEqual(seq([mark(open), sent, done(false)]), [false, false, false], "닫히지 않았는데 알렸다(그냥 실패)");
  // Codex r3: A 카드에 답을 보내고 B 카드로 옮김 → A 요청 성공이 B 를 건드리지 않는다 → 남이 B 에 답하면 알린다
  const b = { id: "b", version: 1, status: "open" };
  assert.deepEqual(seq([mark(open), sent, mark(b), done(true), mark({ ...b, status: "answered" })]), [false, false, false, false, true], "옮겨 간 카드의 남의 답을 놓쳤다");
  // 옮겨 간 카드가 남의 답으로 닫혀도 A 요청 중이라고 붙들지 않는다
  assert.deepEqual(seq([mark(open), sent, mark(b), mark({ ...b, status: "answered" })]), [false, false, false, true]);
  assert.deepEqual(seq([mark(open), mark({ ...open, status: "expired" })]), [false, false], "만료를 답이라 했다");
  assert.deepEqual(seq([mark(open), mark({ ...open, version: 2, status: "answered" })]), [false, false], "새 판");
  assert.deepEqual(seq([mark({ ...open, status: "answered" })]), [false], "처음 읽기");
  assert.deepEqual(seq([mark({ ...open, status: "answered" }), mark({ ...open, status: "applied" })]), [false, false], "이미 답한 카드의 적용");
  const page = ui("pages/approvals.tsx");
  assert.match(page, /const r = watchMark\(watch\.current, mark\);\n\s+watch\.current = r\.state;\n\s+if \(r\.notify\) toast\(ANSWERED_ELSEWHERE, "warn"\);/);
  assert.match(page, /watch\.current = watchSent\(watch\.current, \{ id: a\.id, version: a\.version, status: "open" \}\);/);
  assert.match(page, /const trackReceipt =[\s\S]*watchSent\(watch\.current, \{ id: a\.id, version: a\.version, status: "open" \}\)[\s\S]*watchDone\(watch\.current, ok === true\)[\s\S]*if \(next\.notify\) toast\(ANSWERED_ELSEWHERE, "warn"\)/);
  assert.match(page, /onReceipt=\{trackReceipt\}/);
  assert.match(ui("lib/one-act-card.ts"), /onReceipt\?\.\(true\);[\s\S]*\/answer[\s\S]*finally \{ onReceipt\?\.\(false, ok\); \}/);
});

test("ORB-256 고르던 배포 대상이 다른 곳에서 꺼지면 버튼이 이유 없이 꺼지지 않게 한 줄", () => {
  const all = [{ id: "t1", name: "운영" }, { id: "t2", name: "검증" }];
  assert.equal(concurrent.lostTargetName(all, [{ id: "t2" }], "t1"), "운영");
  assert.equal(concurrent.lostTargetName(all, [{ id: "t1" }, { id: "t2" }], "t1"), null);
  assert.equal(concurrent.lostTargetName(all, [{ id: "t2" }], null), null, "고른 적 없음");
  assert.equal(concurrent.lostTargetName([], [], "t9"), "고르던 대상", "목록에서 사라져도(지워짐) 한 줄");
  // Codex r1: 사람이 직접 고르지 않았어도 미리 골라져 보이던(기본) 대상이 꺼지면 - 다른 대상으로 말없이 바꾸지 않는다
  assert.equal(concurrent.lostTargetName(all, [{ id: "t2" }], null, "t1"), "운영");
  assert.equal(concurrent.lostTargetName(all, [{ id: "t2" }], "t2", "t1"), null, "사람이 다시 고르면 풀린다");
  assert.equal(concurrent.lostTargetName(all, [{ id: "t1" }, { id: "t2" }], null, "t1"), null);
  assert.match(concurrent.lostTargetText("운영"), /'운영'.*다른 대상을 고르거나 설정에서 확인해 주세요/);
  const deploy = ui("components/deploy.tsx");
  assert.match(deploy, /const lost=lostTargetName\(targets,usable,selected,lastShown\);\n const target=lost!==null\?undefined:pickTarget\(usable,selected,defaultId\);/);
  assert.match(deploy, /useEffect\(\(\)=>\{if\(target&&target\.id!==lastShown\)setLastShown\(target\.id\);\},\[target\?\.id,lastShown\]\);/);
  assert.match(deploy, /\{lost!==null&&<p role="status" className="text-xs text-warn" data-testid="lost-target">\{lostTargetText\(lost\)\}<\/p>\}/);
});
