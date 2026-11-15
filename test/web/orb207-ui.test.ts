// ORB-207 화면 — 일감 위임 기록의 쓰기 거부 띠. 화면 lib 가 서버의 두 값(writeDenied·permissionRequestId)으로만 띠·링크를 정한다.
// 다시 나면 빨개지는 것: 쓰기가 거부된 위임이 "바뀐 파일이 없어요"로만 보이는 것, 열린 요청이 있는데 길이 없는 것.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import * as setup from "../../ui/src/lib/setup.ts";
import * as plainLib from "../../ui/src/lib/plain.ts";
import * as formatLib from "../../ui/src/lib/format.ts"; // 순수 함수 — 보류 사유의 예산 창 끝 시각(ORB-291 localizeDayStarts)
import * as runTextLib from "../../ui/src/lib/run-text.ts"; // 맡기기 요약의 검사 이름표(ORB-315 candidateText)

const uiDir = fileURLToPath(new URL("../../ui/src/", import.meta.url));
const ui = (p: string) => readFileSync(join(uiDir, p), "utf8").replaceAll("\r\n", "\n");

test("ORB-207-ui writeDeniedNote — 거부 + 열린 요청이면 그 승인 요청으로 가는 길", () => {
  assert.deepEqual(setup.writeDeniedNote({ writeDenied: true, permissionRequestId: "apr-1" }), { text: "쓰기가 거부됐어요 — 이 두뇌 연결은 읽기 전용이에요.", href: "#/approvals/apr-1", hint: null });
});

test("ORB-207-ui writeDeniedNote — 거부만 있고 요청이 없거나 닫혔으면 두뇌 화면 안내 한 줄", () => {
  for (const id of [null, undefined, ""]) {
    assert.deepEqual(setup.writeDeniedNote({ writeDenied: true, permissionRequestId: id }), { text: setup.WRITE_DENIED_TEXT, href: null, hint: "권한을 넓히려면 두뇌 화면에서 고쳐 주세요" });
  }
});

test("ORB-207-ui writeDeniedNote — 거부가 없으면(옛 응답·false·모양 아님) 띠 없음, 요청 id 가 있어도", () => {
  assert.equal(setup.writeDeniedNote({ writeDenied: false, permissionRequestId: "apr-1" }), null);
  assert.equal(setup.writeDeniedNote({}), null);
  assert.equal(setup.writeDeniedNote({ writeDenied: "true" }), null);
});

test("ORB-207-ui 요청 id 는 주소에 넣을 때 인코딩한다", () => {
  assert.equal(setup.writeDeniedNote({ writeDenied: true, permissionRequestId: "a/b?c" })?.href, "#/approvals/a%2Fb%3Fc");
});

type Node = { type: unknown; props: Record<string, any>; children: unknown[] };
function delegateRow(r: Record<string, unknown>): Node[] {
  const module = { exports: {} as Record<string, any> };
  const loose = new Proxy({}, { get: (_t, k) => (k === "__esModule" ? false : String(k)) });
  const react = { useState: (init: unknown) => [init, () => {}] };
  runInNewContext(transformSync(ui("pages/work.tsx") + "\nexport { DelegateRunRow };", { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
    module, exports: module.exports, Error, Promise, Fragment: "Fragment",
    jsx: (type: unknown, props: Node["props"] | null, ...children: unknown[]) => ({ type, props: props ?? {}, children }),
    require: (name: string) => (name === "react" ? react : name === "@/lib/plain" ? plainLib : name === "@/lib/format" ? formatLib : name === "@/lib/run-text" ? runTextLib : name === "cn" ? { cn: (...v: unknown[]) => v.filter(Boolean).join(" ") } : name === "@/lib/setup" ? setup : name === "@/lib/api" ? { enc: encodeURIComponent, post: async () => ({}) } : name === "@/lib/store" ? { bumpChange() {}, openCreate() {} } : loose),
  });
  const tree = module.exports.DelegateRunRow({ r: { id: "run-1", status: "held", outcome: "no-change", error: null, summary: "두뇌가 아무것도 바꾸지 않았어요", startedAt: "", refs: {}, agentId: null, brain: "ro", ...r }, w: { id: "w", projectId: "p" }, reload() {} });
  const out: Node[] = [];
  const walk = (n: unknown) => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (typeof n !== "object" || n === null || !("children" in n)) return;
    const v = n as Node;
    if (typeof v.type === "function") return walk((v.type as (p: unknown) => unknown)({ ...v.props, children: v.children }));
    out.push(v);
    v.children.forEach(walk);
  };
  walk(tree);
  return out;
}
const textOf = (n: unknown): string => (Array.isArray(n) ? n.map(textOf).join("") : typeof n === "object" && n !== null && "children" in n ? textOf((n as Node).children) : n === null || n === undefined || typeof n === "boolean" ? "" : String(n));

test("ORB-207-ui 위임 줄 — 거부 + 열린 요청: 경고 띠와 '권한 넓히기 요청 보기'(#/approvals/<id>)", () => {
  const tree = delegateRow({ writeDenied: true, permissionRequestId: "apr-9" });
  assert.match(textOf(tree), /쓰기가 거부됐어요 — 이 두뇌 연결은 읽기 전용이에요\./);
  const link = tree.find((n) => n.type === "a" && n.props.href === "#/approvals/apr-9");
  assert.ok(link, "요청으로 가는 길이 없다");
  assert.equal(textOf(link), "권한 넓히기 요청 보기");
});

test("ORB-207-ui 위임 줄 — 거부만: 두뇌 화면 안내, 요청 링크 없음 / 거부 없는 no-change 는 지금 그대로", () => {
  const only = delegateRow({ writeDenied: true, permissionRequestId: null });
  assert.match(textOf(only), /권한을 넓히려면 두뇌 화면에서 고쳐 주세요/);
  assert.equal(only.some((n) => n.type === "a" && String(n.props.href).startsWith("#/approvals/")), false);
  const plain = delegateRow({ writeDenied: false, permissionRequestId: null });
  assert.match(textOf(plain), /바뀐 파일이 없어요/);
  assert.doesNotMatch(textOf(plain), /쓰기가 거부됐어요|권한을 넓히려면/);
});

test("ORB-207-ui 담당이 없을 때 대화창 '맡기기' 길도 알려 준다", () => {
  assert.match(ui("pages/work.tsx"), /맡을 담당 에이전트가 없어요 — 프로젝트 담당을 먼저 정하세요\. 에이전트 대화창에서 일을 말하고 '맡기기'를 눌러도 돼요\./);
});
