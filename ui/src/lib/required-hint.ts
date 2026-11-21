// 필수 칸이 비었을 때 브라우저 기본 풍선 대신 앱 안내(ORB-265) — 화면 전체에 한 번 건다.
// 제출 때 브라우저가 보내는 invalid 이벤트를 가로채 풍선을 막고(preventDefault), 틀린 칸에 빨간 테두리(aria-invalid)와
// 무엇을 채울지 한 줄 알림을 보인다. 제출은 브라우저가 이미 막는다(검사 규칙은 그대로) — 보이는 모양만 바꾼다.
import { fieldName, invalidWhy } from "./form-why";
import { toast } from "./store";

type Control = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
const MARK = "data-required-hint";
let installed = false;

/** label 글 — 그 안의 칸(select 의 선택지 글 등)과 표지(aria-hidden 별표 · 공용 Field 의 '필수' data-required-mark)는 빼고(ORB-293 S66). */
function named(x: Control): string {
  const l = x.labels?.[0];
  if (!l) return fieldName(x);
  const c = l.cloneNode(true) as Element;
  c.querySelectorAll("select,input,textarea,button,[aria-hidden=\"true\"],[data-required-mark]").forEach((n) => n.remove());
  return fieldName({ getAttribute: (n) => x.getAttribute(n), labels: [{ textContent: c.textContent }] });
}

export function installRequiredHint(): void {
  if (installed) return;
  installed = true;
  const shown = new WeakSet<HTMLFormElement>();
  document.addEventListener(
    "invalid",
    (e) => {
      e.preventDefault();
      const el = e.target as Control;
      el.setAttribute("aria-invalid", "true");
      el.setAttribute(MARK, "");
      const form = el.form;
      if (form === null || shown.has(form)) return;
      // 한 번 제출에 칸마다 invalid 가 온다 — 그 폼의 틀린 칸을 모아 알림은 한 번만, 첫 칸에 초점.
      // 칸마다 오는 invalid 사이에 마이크로태스크가 돌아 같은 알림이 두 장 떴다(ORB-293 S66) — 이번 제출이 끝난 뒤(다음 태스크)에 푼다.
      shown.add(form);
      setTimeout(() => shown.delete(form), 0);
      const bad = Array.from(form.elements).filter((x): x is Control => "validity" in x && !(x as Control).validity.valid);
      const why = invalidWhy(bad.map((x) => ({ name: named(x), empty: x.validity.valueMissing })));
      if (why) toast(why, "warn");
      bad[0]?.focus();
    },
    true,
  );
  document.addEventListener(
    "input",
    (e) => {
      const el = e.target as Element | null;
      if (el?.hasAttribute?.(MARK)) {
        el.removeAttribute(MARK);
        el.removeAttribute("aria-invalid");
      }
    },
    true,
  );
}
