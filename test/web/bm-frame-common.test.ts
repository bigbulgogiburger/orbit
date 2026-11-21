import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { transformSync } from "esbuild";
import * as labels from "../../ui/src/lib/labels.ts";

const req = createRequire(new URL("../../ui/package.json", import.meta.url));
const React = req("react");
const { renderToStaticMarkup } = req("react-dom/server");
const source = readFileSync(new URL("../../ui/src/components/common.tsx", import.meta.url), "utf8");
const module = { exports: {} as Record<string, any> };
const Mascot = ({ size, mood }: any) => React.createElement("svg", { "data-mascot": mood, width: size, height: size });
const Button = ({ children, ...props }: any) => React.createElement("button", props, children);
runInNewContext(transformSync(source, { loader: "tsx", format: "cjs", jsx: "automatic" }).code, {
  module, exports: module.exports,
  require(name: string) {
    if (name === "@/lib/labels") return labels;
    if (name === "@/components/mascot") return { Mascot };
    if (name === "@/components/ui/button") return { Button };
    if (name === "@/lib/store") return { useStore: () => null };
    if (name.startsWith("@/")) return new Proxy({}, { get: () => ({ children }: any) => React.createElement("span", null, children) });
    return req(name);
  },
});
const html = (name: string, props: Record<string, unknown>) => renderToStaticMarkup(React.createElement(module.exports[name], props));

test("ORB-362 common: compact empty state is an inline message without an orb", () => {
  const out = html("EmptyState", { compact: true, title: "아직 없어요", hint: "이슈를 만들어 주세요", action: React.createElement("a", { href: "#/work" }, "이슈 만들기") });
  assert.doesNotMatch(out, /<svg|blur-|flex-col/);
  assert.match(out, /text-\[13px\]/);
  assert.match(out, /아직 없어요.*이슈를 만들어 주세요.*이슈 만들기/);
});

test("ORB-362 common: full empty state keeps one still 48px orb and a next action", () => {
  const out = html("EmptyState", { title: "아직 없어요", hint: "이슈를 만들어 주세요", action: React.createElement("a", { href: "#/work" }, "이슈 만들기") });
  assert.equal((out.match(/<svg/g) ?? []).length, 1);
  assert.match(out, /width="48" height="48"/);
  assert.match(out, /text-sm font-medium/);
  assert.doesNotMatch(out, /blur-|shadow-/);
});

test("ORB-362 common: header uses a 20px heading and a readable bounded subtitle", () => {
  const out = html("PageHeader", { crumbs: [{ label: "홈", href: "#/" }], title: "승인 카드", description: "답하고 적용할 카드를 확인해요", actions: React.createElement("button", null, "새로 만들기") });
  assert.match(out, /<h1 class="text-xl font-semibold tracking-\[-0.01em\]/);
  assert.match(out, /max-w-\[72ch\] text-sm/);
  // 머리는 아래 여백을 갖지 않는다 - 본문과의 사이는 화면 틀의 구역 간격 하나(머리 여백과 겹쳐 48px 로 벌어졌다)
  assert.doesNotMatch(out.match(/<header[^>]*>/)![0], /\bp[by]-\d/);
  assert.equal((out.match(/<h1/g) ?? []).length, 1);
  assert.match(out, /<a href="#\/" class="inline-flex min-h-6 min-w-6/);
});

test("ORB-362 common: the expand text button has a minimum 24px target", () => {
  const out = html("LongText", { text: "긴 근거 문장 ".repeat(40) });
  assert.match(out, /<button[^>]*min-h-6/);
  assert.match(out, /전체 보기/);
});

test("ORB-362 common: status stays symbolic and uses 20px badges and readable code", () => {
  const out = html("StateBadge", { k: "HOLD" });
  assert.match(out, /h-5.*rounded-sm.*text-xs font-medium/);
  assert.match(out, /aria-hidden="true"/);
  assert.match(out, /보류/);
  assert.match(html("CodeHint", { code: "HOLD" }), /font-mono text-xs text-subtle-foreground/);
  assert.match(html("IdChip", { id: "abc123" }), /font-mono text-xs.*text-subtle-foreground/);
});
