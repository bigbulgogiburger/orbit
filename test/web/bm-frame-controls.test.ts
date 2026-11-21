import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { transformSync } from "esbuild";

const req = createRequire(new URL("../../ui/package.json", import.meta.url));
const React = req("react");
const { renderToStaticMarkup } = req("react-dom/server");
const read = (name: string) => readFileSync(new URL(`../../ui/src/components/ui/${name}.tsx`, import.meta.url), "utf8");
function load(name: string) {
  const module = { exports: {} as Record<string, any> };
  runInNewContext(transformSync(read(name), { loader: "tsx", format: "cjs", jsx: "automatic" }).code, {
    module, exports: module.exports,
    require(n: string) {
      if (n === "@/lib/store") return { useStore: () => null, sessionChangeStore: {} };
      if (n === "@/lib/session-change") return { SESSION_CHANGED_REASON: "로그인이 바뀌었어요" };
      return req(n);
    },
  });
  return module.exports;
}
const html = (Component: any, props: Record<string, unknown> = {}) => renderToStaticMarkup(React.createElement(Component, props));

test("ORB-362 controls: every existing button variant and size remains usable", () => {
  const { Button } = load("button");
  for (const variant of ["default", "outline", "secondary", "ghost", "destructive", "link"]) {
    const out = html(Button, { variant, children: "실행" });
    assert.match(out, /rounded-md/);
    assert.match(out, /focus-visible:ring-2/);
    assert.match(out, /focus-visible:ring-offset-2/);
    assert.doesNotMatch(out, /translate-y|ring-ring\/50/);
  }
  for (const [size, height] of [["default", "h-8"], ["xs", "h-7"], ["sm", "h-7"], ["lg", "h-9"], ["icon", "size-8"], ["icon-xs", "size-7"], ["icon-sm", "size-7"], ["icon-lg", "size-9"]] as const) assert.ok(html(Button, { size, "aria-label": "열기" }).includes(height), size);
  assert.match(html(Button, { variant: "destructive" }), /bg-bad-soft text-bad/);
});

test("ORB-362 controls: inputs retain native attributes and a visible two pixel focus ring", () => {
  for (const [file, name] of [["input", "Input"], ["native-select", "NativeSelect"], ["textarea", "Textarea"]]) {
    const out = html(load(file!)[name!], { id: "field", "aria-label": "이름", "aria-describedby": "help", disabled: true });
    assert.match(out, /id="field"/);
    assert.match(out, /aria-label="이름"/);
    assert.match(out, /aria-describedby="help"/);
    assert.match(out, /rounded-md/);
    assert.match(out, /border-input bg-card/);
    assert.match(out, /focus-visible:ring-2/);
    assert.match(out, /disabled[^" ]*:opacity-50/);
    assert.doesNotMatch(out, /rounded-full|rounded-4xl|ring-ring\/50/);
  }
  // 체크 상자: 보이는 상자는 18px(입력 칸 높이로 그리면 빈 입력 칸처럼 보인다), 누르는 자리는 가짜 요소로 32px 를 지킨다(18 + 7 + 7)
  assert.match(read("checkbox"), /size-\[18px\][^"\n]*rounded-\[4px\] border border-input bg-card after:absolute after:-inset-2[ "]/);
  // 18px 상자의 테두리(1px) 안쪽은 16px 이고 가상 요소는 그 안쪽을 기준으로 넓어진다: 16 + 8 × 2 = 32px(-7px 는 30px 였다)
  assert.doesNotMatch(read("checkbox"), /after:-inset-\[7px\]|after:-inset-1\b|after:-inset-1\.5/);
  assert.match(read("checkbox"), /"peer relative flex /, "가짜 요소의 기준(relative)이 없다");
  for (const f of ["input", "native-select", "textarea", "checkbox"]) assert.doesNotMatch(read(f), /aria-invalid:ring-|dark:aria-invalid:border-destructive\/50|field-label:ring-0/, f);
});

test("ORB-362 controls: both tab variants use the selected underline", () => {
  const { Tabs, TabsList, TabsTrigger } = load("tabs");
  for (const variant of ["default", "line"]) {
    const out = renderToStaticMarkup(React.createElement(Tabs, { defaultValue: "one" }, React.createElement(TabsList, { variant }, React.createElement(TabsTrigger, { value: "one" }, "하나"))));
    assert.match(out, /role="tablist"/);
    assert.match(out, /aria-selected="true"/);
    assert.match(out, /after:bg-primary/);
    assert.match(out, /data-active:after:opacity-100/);
    assert.doesNotMatch(out, /rounded-4xl|data-active:bg-background/);
  }
});

test("ORB-362 controls: popovers share the frame radius, shadow and unblurred overlay", () => {
  for (const f of ["dialog", "alert-dialog", "sheet", "dropdown-menu"]) {
    assert.match(read(f), /rounded-xl/);
    assert.match(read(f), /shadow-\(--shadow-pop\)/);
    assert.doesNotMatch(read(f), /backdrop-blur|bg-black|bg-\[#/);
  }
  for (const f of ["dialog", "alert-dialog", "sheet"]) assert.match(read(f), /bg-\(--overlay\)/);
  assert.match(read("alert-dialog"), /data-\[variant=destructive\]:bg-destructive/);
});

test("ORB-362 controls: no old shapes or tiny text in primitive files", () => {
  for (const name of readdirSync(new URL("../../ui/src/components/ui/", import.meta.url)).filter(n => n.endsWith(".tsx"))) {
    assert.doesNotMatch(read(name.slice(0, -4)), /rounded-(?:2xl|3xl|4xl)|text-\[(?:9|10|10\.5|11|11\.5)px\]|font-(?:bold|extrabold|black)|backdrop-blur/, name);
  }
});

test("ORB-362 controls: command input and menu items keep visible keyboard focus", () => {
  // 찾기 창 입력의 초점 고리는 바깥 칸 하나가 그린다(안쪽 입력에도 그리면 테두리가 두 겹) - 키보드 초점이 보인다는 뜻은 그대로
  assert.match(read("command"), /has-\[\[data-slot=command-input\]:focus-visible\]:border-ring has-\[\[data-slot=command-input\]:focus-visible\]:ring-2 has-\[\[data-slot=command-input\]:focus-visible\]:ring-ring/);
  assert.match(read("command"), /data-slot="command-input"/, "바깥 칸의 고리가 기대는 표지가 없다");
  assert.doesNotMatch(read("dropdown-menu"), /outline-hidden select-none/);
  assert.match(read("dropdown-menu"), /focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset select-none/);
});
