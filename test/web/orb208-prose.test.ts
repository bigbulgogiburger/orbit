import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
const ui = (p: string) => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
type VNode = { type: any; props: Record<string, any>; children: any[] };
const loose = new Proxy({}, { get: (_, k) => k === "__esModule" ? false : String(k) });
function load(file: string, mocks: Record<string, unknown> = {}, extra = "") {
  const module = { exports: {} as Record<string, any> };
  const state: any[] = []; let index = 0;
  const react = { useState(v: any) { const k = index++; if (!(k in state)) state[k] = typeof v === "function" ? v() : v; return [state[k], (x: any) => state[k] = typeof x === "function" ? x(state[k]) : x]; }, useEffect() {}, useRef: (v: unknown) => ({ current: v }), useCallback: (v: unknown) => v };
  runInNewContext(transformSync(ui(file) + extra, { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
    module, exports: module.exports, Promise, Error, URLSearchParams, Fragment: "Fragment", jsx: (type: unknown, props: any, ...children: any[]) => ({ type, props: props ?? {}, children }),
    require: (n: string) => n in mocks ? mocks[n] : n === "react" ? react : n === "cn" ? { cn: (...xs: any[]) => xs.filter(Boolean).join(" ") } : loose,
  });
  return { exports: module.exports, render(name: string, props: any) { index = 0; return module.exports[name](props); } };
}
function nodes(n: any): VNode[] {
  if (Array.isArray(n)) return n.flatMap(nodes);
  if (n === null || typeof n !== "object" || !("children" in n)) return [];
  if (typeof n.type === "function") return nodes(n.type({ ...n.props, children: n.children }));
  return [n, ...n.children.flatMap(nodes)];
}
function text(n: any): string {
  if (n === null || n === undefined || typeof n === "boolean") return "";
  if (Array.isArray(n)) return n.map(text).join("");
  return typeof n === "object" ? text(n.children) : String(n);
}
import { parseMarkdown } from "../../ui/src/lib/markdown.ts";
const render = (text: string) => nodes(load("components/markdown.tsx", { "@/lib/markdown": { parseMarkdown } }).render("Markdown", { text }));
test("빈 본문은 빈 블록", () => assert.deepEqual(parseMarkdown(""), []));
test("여섯 단계 머리글은 해당 요소로", () => { for (let n = 1; n <= 6; n++) assert.ok(render(`${"#".repeat(n)} 목표`).some(x => x.type === `h${n}` && text(x) === "목표")); });
test("문단 줄바꿈을 보존", () => assert.ok(render("첫 줄\n둘째 줄").some(x => x.type === "p" && text(x) === "첫 줄\n둘째 줄")));
for (const mark of ["-", "*", "+"]) test(`목록 ${mark}는 li로`, () => assert.equal(render(`${mark} 첫째\n${mark} 둘째`).filter(x => x.type === "li").length, 2));
test("번호 목록은 시작 번호 보존", () => assert.equal(render("3. 셋\n4. 넷").find(x => x.type === "ol")?.props.start, 3));
test("두 칸 중첩은 부모 li 안 목록", () => { const r = render("- 에이전트\n  - 가\n  - 나\n- 범위"); assert.equal(r.filter(x => x.type === "ul").length, 2); assert.equal(r.filter(x => x.type === "li").length, 4); });
test("HTML은 요소가 아닌 문자", () => { const r = render("<script>alert(1)</script>"); assert.equal(r.some(x => x.type === "script"), false); assert.ok(r.some(x => x.type === "p" && text(x).includes("<script>"))); });
test("링크·이미지는 바깥 요청 없이 문자", () => { const r = render("[링크](https://example.invalid) ![그림](https://example.invalid/a)"); assert.equal(r.some(x => x.type === "a" || x.type === "img"), false); assert.ok(text(r).includes("https://example.invalid")); });
test("두 대상만 Markdown, 대화의 Prose는 유지", () => { for (const p of ["pages/approvals.tsx", "pages/work.tsx"]) assert.match(ui(p), /<Markdown text=\{(?:a|w)\.body\}/); assert.match(ui("components/clarify-chat.tsx"), /<Prose/); assert.doesNotMatch(ui("components/markdown.tsx"), /dangerouslySetInnerHTML|innerHTML|<style/); });
