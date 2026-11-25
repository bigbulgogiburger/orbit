// ORB-267 — 키보드·⌘K: 보이는 이름 그대로 찾아진다(실제 cmdk 필터), 창을 Esc 로 닫으면 초점이 연 버튼으로, 두뇌 창 선택지 이름에 장식 기호가 없다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { createOpenerFor, focusBack, openerFrom, openerOf } from "../../ui/src/lib/focus-return.ts";

const ui = (p: string) => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const cmdk = async (): Promise<{ defaultFilter: (value: string, search: string) => number }> => import(pathToFileURL(createRequire(new URL("../../ui/package.json", import.meta.url)).resolve("cmdk")).href);

test("ORB-267 ⌘K: 목록에 보이는 이름을 그대로 쳐도 찾아진다 - 모든 고정 항목(실제 cmdk 필터)", async () => {
  const { defaultFilter } = await cmdk();
  const src = ui("components/command-palette.tsx");
  const items = [...src.matchAll(/<CommandItem\s+value="([^"]+)"[^\n]*>\n\s*<\w+ \/> ([^\n<{]+)/g)].map((m) => ({ value: m[1]!, label: m[2]!.trim() }));
  assert.ok(items.length >= 10, `시험 전제: 고정 항목 ${items.length}개`);
  for (const { value, label } of items) assert.ok(defaultFilter(value, label) > 0, `'${label}' 로 찾아지지 않는다(value: ${value})`);
  for (const label of ["어두운 테마", "밝은 테마", "시스템 테마"]) assert.ok(items.some((i) => defaultFilter(i.value, label) > 0), label);
  // 동의어도 그대로
  assert.ok(items.some((i) => defaultFilter(i.value, "어둡게") > 0) && items.some((i) => defaultFilter(i.value, "dark") > 0));
  // 이동 항목은 보이는 이름(label)을 그대로 검색값에 넣는다
  assert.match(src, /<CommandItem key=\{it\.key\} value=\{`이동 \$\{it\.label\} \$\{it\.key\}`\}/);
  // 360px 에서 오른쪽 짧은 표지가 꺾이지 않는다
  assert.match(ui("components/ui/command.tsx"), /"ml-auto shrink-0 text-xs tracking-widest whitespace-nowrap/);
});

type FakeEl = { name: string; inMenu?: boolean; inDialog?: boolean; hidden?: boolean; isConnected: boolean; focused?: boolean; closest(sel: string): unknown; focus(): void };
// 초점 받는 쪽 문서 — 숨겨진 요소는 focus() 를 불러도 초점이 옮겨지지 않는다(브라우저와 같게)
const focusDoc = { activeElement: null as unknown };
const el = (name: string, o: Partial<FakeEl> = {}): FakeEl => {
  const e: FakeEl = { name, isConnected: true, ...o, closest(sel: string) { return (sel.includes("menu") && e.inMenu) || (sel.includes("dialog") && e.inDialog) ? {} : null; }, focus() { if (!e.hidden) { e.focused = true; focusDoc.activeElement = e; } } };
  return e;
};

test("ORB-267 연 버튼 메모리: 보통 버튼은 그것, 메뉴 항목이면 그 메뉴의 트리거, ⌘K 안에서 연 창이면 ⌘K 를 연 곳 - 닫힐 때 아직 있으면 그리로", () => {
  const body = { b: 1 };
  const trigger = el("새로 만들기");
  const doc = (active: unknown) => ({ activeElement: active, body, querySelector: (sel: string) => (sel === '[aria-haspopup="menu"][aria-expanded="true"]' ? trigger : null) });
  const btn = el("저장소 붙이기 버튼");
  assert.equal(openerOf(doc(btn)), btn);
  assert.equal(openerOf(doc(el("메뉴 항목 이슈", { inMenu: true }))), trigger, "메뉴 항목에서 연 창의 돌아갈 곳이 트리거가 아니다");
  assert.equal(openerOf(doc(body)), null);
  assert.equal(openerOf(doc(null)), null);
  const paletteOpener = el("찾기 버튼");
  assert.equal(openerFrom(doc(el("cmdk 입력", { inDialog: true })), paletteOpener), paletteOpener, "⌘K 안에서 연 만들기 창이 ⌘K 입력으로 돌아가려 한다");
  assert.equal(openerFrom(doc(btn), paletteOpener), btn);
  // 만들기 창 안에서 다른 만들기 창으로 바꾸면(에이전트 → 「API 키로 두뇌 만들기」) 처음 연 곳을 그대로 — 옛 ⌘K 자리로 덮지 않는다
  const inAgent = doc(el("API 키로 모델 만들기", { inDialog: true }));
  assert.equal(createOpenerFor(inAgent, { createOpen: true, current: btn, palette: paletteOpener }), btn, "만들기 창을 바꾸며 처음 연 버튼을 잃었다");
  assert.equal(createOpenerFor(inAgent, { createOpen: true, current: btn, palette: null }), btn);
  assert.equal(createOpenerFor(doc(btn), { createOpen: false, current: null, palette: paletteOpener }), btn);
  assert.equal(createOpenerFor(doc(el("cmdk 입력", { inDialog: true })), { createOpen: false, current: btn, palette: paletteOpener }), paletteOpener);
  // 돌려놓기: 있으면 초점, 없으면(지워짐) 창 기본 동작에 맡긴다
  const live = el("살아 있음");
  assert.equal(focusBack(live, focusDoc), true);
  assert.equal(live.focused, true);
  assert.equal(focusBack(el("사라짐", { isConnected: false }), focusDoc), false);
  // 화면에는 있지만 숨겨진 버튼(좁은 화면의 넓은 화면용 찾기 버튼) — 초점이 안 옮겨졌으니 false, 창 기본 동작에 맡긴다
  assert.equal(focusBack(el("숨은 찾기 버튼", { hidden: true }), focusDoc), false, "숨은 요소로 초점을 못 옮겼는데 성공이라 한다");
  assert.equal(focusBack(null, focusDoc), false);
});

test("ORB-267 연결: 만들기 창·⌘K 는 여는 순간 연 곳을 기억하고 닫힐 때 그리로(onCloseAutoFocus)", () => {
  const store = ui("lib/store.ts");
  assert.match(store, /if \(hasDom\(\)\) createOpener = createOpenerFor\(document, \{ createOpen: createStore_\.get\(\) !== null, current: createOpener, palette: paletteOpener \}\);\n\s+createStore_\.set\(\{ kind, preset \}\);/);
  assert.match(store, /if \(open && !paletteStore\.get\(\) && hasDom\(\)\) paletteOpener = openerOf\(document\);/);
  assert.match(ui("components/create-dialogs.tsx"), /onCloseAutoFocus=\{\(e\) => \{ if \(focusBack\(createReturnTo\(\), document\)\) e\.preventDefault\(\); \}\}/);
  const palette = ui("components/command-palette.tsx");
  assert.match(palette, /onCloseAutoFocus=\{\(e\) => \{ if \(focusBack\(paletteReturnTo\(\), document\)\) e\.preventDefault\(\); \}\}/);
  assert.match(palette, /setPalette\(!paletteStore\.get\(\)\);/, "⌘K 키가 연 곳을 기억하지 않는다");
  assert.doesNotMatch(ui("components/topbar.tsx"), /paletteStore\.set\(true\)/, "위 막대 찾기 버튼이 연 곳을 기억하지 않는다");
  assert.match(ui("components/ui/command.tsx"), /onCloseAutoFocus=\{onCloseAutoFocus\}/);
});

test("ORB-267 모델 창 선택지: 접근성 이름은 제목만(◉/○·설명이 섞이지 않게), 설명은 aria-describedby", () => {
  const s = ui("components/brain-dialog.tsx");
  const card = s.slice(s.indexOf("function ChoiceCard("), s.indexOf("function BrainFormBody("));
  assert.match(card, /<input type="radio"[^>]*aria-labelledby=\{`\$\{id\}-t`\} aria-describedby=\{description \? `\$\{id\}-d` : undefined\} \/>/);
  assert.match(card, /<span aria-hidden="true">\{checked \? "◉" : "○"\}<\/span>\n\s+<span id=\{`\$\{id\}-t`\} className="min-w-0 break-words">\{title\}<\/span>/, "이름이 가리키는 칸에 장식 기호가 들어간다");
  assert.match(card, /\{description && <span id=\{`\$\{id\}-d`\}/);
});
