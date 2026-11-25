// 화면 알림(토스트)이 아래 버튼을 가리지 않는다(#41, UAT: 오른쪽 아래 380px 상자가 루틴의 "켜기"를 4초쯤 덮어 클릭이 헛돎).
// 소스 모양으로 고정한다(빌드·브라우저 없이): 상자 본문은 클릭이 통과(pointer-events-none)하고 클릭을 받는 것은 닫기 버튼 하나뿐,
// 흐리게 하기(opacity)는 들어오는 움직임(toast-in - fill-mode both 라 끝난 뒤에도 불투명도를 붙잡음)과 다른 요소에, 알림 영역은 role=status·aria-live.
// 막혀야 하는 것(reject:): 옛 모양(상자 전체가 pointer-events-auto), 닫기 표시 없는 클릭 받는 요소, toast-in 과 같은 요소의 opacity, 접근성 속성 빠짐.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const SRC = readFileSync(new URL("../../ui/src/components/toaster.tsx", import.meta.url), "utf8").replaceAll("\r\n", "\n");

/** 큰따옴표 글자 조각(클래스 이름들)을 모두 꺼낸다. */
const literals = (src: string): string[] => [...src.matchAll(/"([^"\n]*)"/g)].map((m) => m[1] ?? "");

function toasterProblems(src: string): string[] {
  const out: string[] = [];
  if (!/role="status"/.test(src)) out.push("role=status 없음");
  if (!/aria-live="(?:polite|assertive)"/.test(src)) out.push("aria-live 없음");
  // 클릭을 받는 요소는 닫기 버튼(<button … data-toast-close …>)뿐이어야 한다.
  for (const m of src.matchAll(/pointer-events-auto/g)) {
    const at = m.index ?? 0;
    const open = src.lastIndexOf("<", at);
    const tag = /^<([A-Za-z]+)/.exec(src.slice(open))?.[1];
    if (tag !== "button" || !src.slice(open, at).includes("data-toast-close")) out.push(`닫기 버튼이 아닌 요소가 클릭을 받음(<${tag ?? "?"}>)`);
  }
  const box = literals(src).filter((l) => l.includes("bg-popover"));
  if (box.length === 0) out.push("알림 상자를 못 찾음");
  for (const l of box) if (!l.includes("pointer-events-none")) out.push("알림 상자 본문이 클릭을 막음(pointer-events-none 없음)");
  for (const l of literals(src).filter((x) => /\btoast-in\b/.test(x))) {
    if (/\bopacity-/.test(l)) out.push("toast-in 과 같은 요소에 opacity - 움직임이 끝난 뒤에도 불투명도를 붙잡아 흐려지지 않음");
    if (!l.includes("pointer-events-none")) out.push("toast-in 바깥 상자가 클릭을 막음");
  }
  return out;
}

test("토스트: 본문은 클릭이 통과하고 닫기 버튼만 클릭을 받는다 · 흐리게 하기는 안쪽 상자 · role=status·aria-live", () => {
  assert.deepEqual(toasterProblems(SRC), []);
  // 클릭을 받는 요소는 닫기 버튼과, 있을 때만 그리는 알림 버튼(409 의 「새로 읽기」, ORB-256) 둘뿐 - 둘 다 data-toast-close 버튼(toasterProblems 가 본다)
  assert.equal((SRC.match(/pointer-events-auto/g) ?? []).length, 2, "클릭을 받는 요소는 닫기 버튼과 알림 버튼뿐");
  assert.match(SRC, /\{t\.action && \(\n\s+<button\n\s+type="button"\n\s+data-toast-close=""/, "알림 버튼은 알림에 action 이 있을 때만");
  assert.match(SRC, /aria-label="알림 닫기"/);
  assert.match(SRC, /addEventListener\("pointermove"/, "포인터가 상자 위에 오면 흐리게 해 아래 버튼이 보인다");
  assert.match(SRC, /removeEventListener\("pointermove"/, "알림이 없어지면 듣기를 멈춘다");
  assert.match(SRC, /motion-reduce:transition-none/, "움직임 줄이기 설정을 따른다");
});

test("reject: 옛 모양·닫기 표시 없는 버튼·toast-in 의 opacity·접근성 빠짐을 넣은 토스트 사본", () => {
  const swap = (from: string | RegExp, to: string): string => {
    const next = SRC.replace(from, to);
    assert.notEqual(next, SRC, `사본을 만들지 못함: ${String(from)}`);
    return next;
  };
  const broken: [string, string][] = [
    ["옛 모양: 상자 전체가 클릭을 받음", swap('"pointer-events-none flex items-start', '"pointer-events-auto flex items-start')],
    ["바깥 상자가 클릭을 받음", swap('"toast-in pointer-events-none', '"toast-in pointer-events-auto')],
    ["닫기 표시 없는 버튼이 클릭을 받음", swap(/\s*data-toast-close=""/, "")],
    ["toast-in 과 같은 요소에 opacity", swap('"toast-in pointer-events-none w-full max-w-sm"', '"toast-in pointer-events-none w-full max-w-sm opacity-20"')],
    ["role=status 빠짐", swap('role="status" ', "")],
    ["aria-live 빠짐", swap('aria-live="polite" ', "")],
  ];
  for (const [name, src] of broken) assert.notDeepEqual(toasterProblems(src), [], name);
});
