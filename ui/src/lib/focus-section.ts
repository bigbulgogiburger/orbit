// 같은 화면의 칸으로 가는 단추(ORB-292 S30) — React 없는 함수, 시험이 가짜 문서로 직접 부른다.

type El = {
  tagName: string;
  open?: boolean;
  offsetParent?: unknown;
  scrollIntoView(o: { block: "center"; behavior: "smooth" }): void;
  focus(o: { preventScroll: boolean }): void;
  querySelector(sel: string): El | null;
  querySelectorAll(sel: string): ArrayLike<El>;
};

/**
 * 접힌 칸(details)이면 펼치고 그 안의 보이는 첫 입력 칸(없으면 제목)에, 아니면 그 칸 자체에 초점을 옮기고 보이게 굴린다.
 * 접힌 칸 안의 입력 칸은 펼치기 전에는 숨어 있어 초점을 못 받는다(Codex r1) — 펼친 뒤에 고른다. 그 칸이 없으면 아무것도 안 한다.
 */
export function focusSection(id: string, doc: { getElementById(id: string): unknown } = document): void {
  const el = doc.getElementById(id) as El | null;
  if (el === null) return;
  let into: El | null = el;
  if (el.tagName === "DETAILS") {
    el.open = true;
    into = Array.from(el.querySelectorAll("input:not([type=hidden]),select,textarea")).find((x) => x.offsetParent !== null) ?? el.querySelector("summary");
  }
  el.scrollIntoView({ block: "center", behavior: "smooth" });
  (into ?? el).focus({ preventScroll: true });
}
