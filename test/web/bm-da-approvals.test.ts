import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import * as cardText from "../../ui/src/lib/card-text.ts";
import { APPROVAL_KIND, ANSWER } from "../../ui/src/lib/labels.ts";

const source = () => readFileSync(new URL("../../ui/src/pages/approvals.tsx", import.meta.url), "utf8");
type Node = { type: unknown; props: Record<string, any>; children: unknown[] };
const nodes = (v: unknown): Node[] => Array.isArray(v) ? v.flatMap(nodes) : v && typeof v === "object" && "children" in v ? [v as Node, ...(v as Node).children.flatMap(nodes)] : [];
const text = (v: unknown): string => Array.isArray(v) ? v.map(text).join("") : v && typeof v === "object" && "children" in v ? text((v as Node).children) : typeof v === "string" || typeof v === "number" ? String(v) : "";

function list(mergeCount: number, approvals: Record<string, unknown>[]) {
  const module = { exports: {} as Record<string, any> };
  const names = new Proxy({}, { get: (_t, k) => String(k) });
  const dir = { attention: { items: Array.from({ length: mergeCount }, () => ({ kind: "decide", href: "#/projects/p/repos/r" })) }, projectOf: () => ({ name: "프로젝트" }), leadOf: () => null };
  const jsx = (type: any, props: any, ...children: unknown[]): unknown => typeof type === "function" ? type({ ...props, children }) : { type, props: props ?? {}, children };
  runInNewContext(transformSync(source(), { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
    module, exports: module.exports, jsx, Fragment: "Fragment",
    require(n: string) {
      if (n === "@/hooks/use-directory") return { useDir: () => dir };
      if (n === "@/hooks/use-api") return { useApi: (url: string) => ({ data: { approvals: url.includes("status=open") ? approvals : [] }, error: null }) };
      if (n === "@/lib/api") return { enc: encodeURIComponent };
      if (n === "@/lib/card-text") return cardText;
      if (n === "@/lib/labels") return { APPROVAL_KIND, ANSWER };
      return names;
    },
  });
  return module.exports.ApprovalsPage();
}

test("DA-1 적용 대기 묶음이 결정 대기보다 먼저이고 줄 전체가 상세 링크다", () => {
  const base = { kind: "deploy", createdAt: "2026-11-19", projectId: "p", payload: {} };
  const tree = list(2, [{ ...base, id: "open", title: "결정", status: "open" }, { ...base, id: "answered", title: "적용", status: "answered" }]);
  const groups = nodes(tree).filter(n => n.type === "ListGroup");
  assert.deepEqual(groups.slice(0, 2).map(n => n.props.title), ["접수됨 · 적용 대기", "결정 대기"]);
  assert.deepEqual(nodes(tree).filter(n => n.type === "ListRow").map(n => n.props.href), ["#/approvals/answered", "#/approvals/open"]);
  assert.match(text(tree), /merge 결정 2건은 저장소 화면에서 답해요/);
});

test("DA-1 merge 0건은 숨기고 큰 빈 상태는 하나, 접수와 적용 설명은 남긴다", () => {
  const tree = list(0, []);
  assert.doesNotMatch(text(tree), /merge 결정/);
  assert.equal(nodes(tree).filter(n => n.type === "EmptyState" && !n.props.compact).length, 1);
  assert.match(text(nodes(tree).find(n => n.type === "Notice")), /답하면 접수만 돼요\. 「적용」을 눌러야 효력이 생겨요\./);
});

test("DA-2 본문 해시는 표시 토큰만 나누고 저장된 글과 줄 순서를 보존한다", () => {
  const value = `첫 줄\n제안 해시: sha256:${"a".repeat(64)}\n고정 커밋: ${"b".repeat(40)}\n끝`;
  const parts = (cardText as any).bodyHashParts(value);
  assert.equal(parts.map((p: any) => p.text).join(""), value);
  assert.deepEqual(parts.filter((p: any) => p.id).map((p: any) => p.text), [`sha256:${"a".repeat(64)}`, "b".repeat(40)]);
  assert.equal((cardText as any).bodyHashParts("a".repeat(65)).some((p: any) => p.id), false);
});

test("DA-2 본문이 답 구역보다 먼저, 답은 고정 곁칸의 같은 급 줄이고 적용 뒤에만 NextUp", () => {
  const s = source();
  assert.ok(s.indexOf('<CardBody a={a}') < s.indexOf('aria-label="답하기"'));
  assert.match(s, /lg:sticky lg:top-4/);
  assert.match(s, /answerOptions\(a.options, a.recommend, \(o\) => \(\s*<ActionButton\s+variant="outline"/);
  assert.doesNotMatch(s, /danger=\{o.answer === "reject"\}/);
  // 긴 답 이름은 자르지 않고 줄을 바꾼다 - 모양은 두 카드가 함께 쓰는 한 곳에
  assert.match(s, /className=\{ANSWER_BUTTON\}/);
  assert.match(readFileSync(new URL("../../ui/src/components/card-answers.tsx", import.meta.url), "utf8"), /ANSWER_BUTTON = "h-auto[^"\n]*whitespace-normal/);
  assert.match(s, /a.status === "applied" && <NextUp/);
  assert.doesNotMatch(s, /bg-brand|rounded-2xl|rounded-full/);
});

test("DA-4·TEXT-4 접수 경로: 메신저로 받은 답은 '메신저(알림 채널)', 표에 없는 값만 '확인 못 함' + 줄 끝 원값", () => {
  const label = (cardText as any).channelLabel;
  assert.equal(label("web"), "웹 화면");
  assert.equal(label("cli"), "터미널");
  assert.equal(label("messenger"), "메신저(알림 채널)");
  for (const raw of ["fax", null, undefined, "toString"]) assert.equal(label(raw), null);
  const s = source();
  assert.match(s, /\["접수 경로", channelLabel\(a\.channel\) \?\? <span[^>]*>확인 못 함<CodeHint code=\{a\.channel\} \/><\/span>\]/);
  assert.doesNotMatch(s, /a\.channel === "cli" \? "터미널" : "확인 못 함"/);
});
