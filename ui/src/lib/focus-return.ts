// 창을 닫으면 초점을 연 버튼으로(ORB-267) - 만들기 창·⌘K 명령창. 확인창은 ActionButton 이 따로 한다.
// 메뉴 항목에서 연 창은 닫힐 때 그 항목이 이미 없다 - 그 메뉴를 연 버튼(트리거)을 기억한다.

type El = { closest(sel: string): unknown; focus(o?: { preventScroll?: boolean }): void; isConnected: boolean };
type Doc = { activeElement: unknown; body: unknown; querySelector(sel: string): unknown };

/** 지금 초점이 있는 요소 - 메뉴 안이면 열린 메뉴의 트리거. 없거나 body 면 null. */
export function openerOf(doc: Doc): El | null {
  const el = doc.activeElement as El | null;
  if (el === null || el === undefined || el === doc.body || typeof el.closest !== "function") return null;
  if (el.closest('[role="menu"]')) return (doc.querySelector('[aria-haspopup="menu"][aria-expanded="true"]') as El | null) ?? null;
  return el;
}

/** 다른 창(⌘K) 안에서 연 창이면 그 창을 연 요소로 - 닫힐 때 그 창은 이미 없다. */
export function openerFrom(doc: Doc, outer: El | null): El | null {
  const el = openerOf(doc);
  if (el !== null && el.closest("[role='dialog']")) return outer;
  return el;
}

/** 만들기 창을 열 때 기억할 곳 - 열린 만들기 창 안에서 다른 만들기 창으로 바꾸면(에이전트 → 두뇌) 처음 연 곳을 그대로 둔다. */
export function createOpenerFor(doc: Doc, s: { createOpen: boolean; current: El | null; palette: El | null }): El | null {
  return s.createOpen ? s.current : openerFrom(doc, s.palette);
}

/** 그리로 초점을 돌려 실제로 옮겨졌으면 true. 지워졌거나 숨겨져 초점을 못 받으면 false(창의 기본 동작에 맡긴다). */
export function focusBack(el: El | null, doc: Pick<Doc, "activeElement">): boolean {
  if (el === null || !el.isConnected) return false;
  el.focus({ preventScroll: true });
  return doc.activeElement === el;
}
