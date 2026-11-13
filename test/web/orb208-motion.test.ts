import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
const ui = (p: string) => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const loose = new Proxy({}, { get: (_, k) => k === "__esModule" ? false : String(k) });
const css = ui("index.css");
const rule = (selector: string) => { const at = css.indexOf(selector); assert.ok(at >= 0, selector); return css.slice(at, css.indexOf("}", at) + 1); };
function lifecycle(hidden: boolean, name = "home") {
 const attrs: Record<string, string> = {}; const listeners = new Map<string, () => void>(); const clean: (() => void)[] = [];
 const doc = { hidden, title: "", documentElement: { dataset: attrs }, addEventListener: (n: string, f: () => void) => listeners.set(n, f), removeEventListener: (n: string) => listeners.delete(n), getElementById: () => null };
 const source = ui("app.tsx"); const module = { exports: {} as Record<string, any> };
 runInNewContext(transformSync(source, { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, { module, exports: module.exports, document: doc, window: { scrollTo() {}, addEventListener: doc.addEventListener, removeEventListener: doc.removeEventListener }, location: { hash: "#/" }, Fragment: "Fragment", jsx: (type: unknown, props: any, ...children: any[]) => ({ type, props, children }), require(n: string) { if (n === "react") return { useEffect: (f: () => void | (() => void)) => { const c = f(); if (c) clean.push(c); } }; if (n === "@/hooks/use-route") return { useRoute: () => ({ name, path: "/", query: new URLSearchParams() }) }; if (n === "@/lib/store") return { useStore: () => null, restoreAgentChat() {}, chatReturnStore: { get: () => null } }; return loose; } });
 module.exports.App(); return { attrs, listeners, doc, cleanup: () => clean.forEach(f => f()) };
}
test("홈 장식 네 가지와 장식 점은 무한 움직임 없음", () => { for (const c of ["orbit-track", "orbit-upright", "orbit-core", "twinkle", "live-ping"]) assert.match(rule(`html[data-page="home"] .${c}`), /animation: none !important/); });
test("홈의 쉬는·자는·은퇴 표정은 멈춤", () => { for (const mood of ["idle", "sleeping", "retired"]) assert.match(rule(`html[data-page="home"] .mascot[data-mood="${mood}"] *`), /animation: none !important/); });
test("작업 중 표정 규칙과 상태 설명은 남음", () => { assert.match(css, /data-mood="working"/); assert.match(ui("components/mascot.tsx"), /MOOD|mood/); assert.doesNotMatch(css, /html\[data-page="home"\] \.mascot\[data-mood="working"\]/); });
test("처음부터 숨긴 탭도 속성 반영", () => { const h = lifecycle(true); assert.equal(h.attrs.pageHidden, "true"); assert.equal(h.attrs.page, "home"); h.cleanup(); });
test("탭 전환과 청취기 정리", () => { const h = lifecycle(false); h.doc.hidden = true; h.listeners.get("visibilitychange")!(); assert.equal(h.attrs.pageHidden, "true"); h.doc.hidden = false; h.listeners.get("visibilitychange")!(); assert.equal(h.attrs.pageHidden, "false"); h.cleanup(); assert.equal(h.listeners.size, 0); assert.equal(h.attrs.pageHidden, undefined); });
test("숨김은 의사 요소도 정지, 움직임 줄이기도 유지", () => { assert.match(css, /html\[data-page-hidden="true"\] \*::before/); assert.match(css, /html\[data-page-hidden="true"\] \*::after/); assert.match(css, /animation-play-state: paused !important/); assert.match(css, /@media \(prefers-reduced-motion: reduce\)/); });
