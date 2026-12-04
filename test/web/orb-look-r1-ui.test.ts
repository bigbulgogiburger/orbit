import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { transformSync } from "esbuild";
import * as brainsLib from "../../ui/src/lib/brains.ts";

const req = createRequire(new URL("../../ui/package.json", import.meta.url));
const React = req("react");
const { renderToStaticMarkup } = req("react-dom/server");
const source = readFileSync(new URL("../../ui/src/pages/org.tsx", import.meta.url), "utf8");
// 실제 편집기의 렌더링을 사용한다. 목록 훅·외부 컴포넌트만 대역으로 둔다.
const start = source.indexOf("function OrbLookEditor(");
assert.ok(start > 0);
const { code } = transformSync(`
import { useState, useRef, useEffect } from 'react';
import { NEED_TOOL_BLOCK_BRAIN, canChatWithoutTools, pickableBrains, readBrains } from '@/lib/brains';
const useDir = () => ({ moodOf: () => 'idle' });
const brains = [
  {name:'codex',kind:'codex',label:'Codex'},
  {name:'custom-codex',kind:'codex',label:'Named Codex'},
  {name:'hermes',kind:'hermes',label:'Hermes'},
  {name:'orbit',kind:'orbit',label:'Orbit'},
  {name:'claude-code',kind:'claude-code',label:'Claude'},
  {name:'fake',kind:'fake',label:'Fake'}
];
const useApi = () => ({data:{brains}});
const Section = ({children}) => <section>{children}</section>;
const Button = ({children,variant,size,...props}) => <button {...props}>{children}</button>;
const Mascot = () => <svg />;
const Why = ({ why, id }) => (why ? <p id={id}>{why}</p> : null);
const FormActions = ({children}) => <div>{children}</div>; // ORB-316: 오브 칸 버튼 줄도 공통 FormActions
const LOOK_EXAMPLES = [];
// 공용 꺾쇠 고르기(components/ui/native-select, ORB-525) - 안쪽은 그대로 select · option 이다. 모양은 이 시험이 보는 것이 아니다
const NativeSelect = ({className,...props}) => <select {...props} />;
const NativeSelectOption = (props) => <option {...props} />;
const enc = encodeURIComponent;
const api = () => {}, post = () => {}, del = () => {}, parseOrbLook = () => null;
export ${source.slice(start)}
`, { loader: "tsx", format: "cjs", jsx: "automatic" });
const module = { exports: {} as Record<string, unknown> };
runInNewContext(code, { module, exports: module.exports, require: (name: string) => (name === "@/lib/brains" ? brainsLib : req(name)) });
const render = (brain: string) => renderToStaticMarkup(React.createElement(module.exports.OrbLookEditor, {
  agent: { id: "fake-agent", brain, look: null }, canManage: true, retired: false, refresh: () => {},
}));
const optionsOf = (html: string) => new Map([...html.matchAll(/<option([^>]*)>([^<]*)<\/option>/g)].map(m => [
  /value="([^"]*)"/.exec(m[1]!)![1]!, { disabled: /\bdisabled=""/.test(m[1]!), text: m[2]! },
]));

test("r1 UI(ORB-234): 지원하지 않는 Hermes 선택은 이유와 함께 비활성화, 기본 모델에도 같은 이유", () => {
  const options = optionsOf(render("hermes"));
  for (const name of ["", "hermes"]) {
    assert.equal(options.get(name)!.disabled, true, name);
    assert.match(options.get(name)!.text, /쓸 수 없는 종류/);
  }
  assert.equal(optionsOf(render("codex")).get("hermes")!.disabled, true);
});

test("r1 UI(ORB-234): Claude·Codex·사용자 Codex·API(orbit)·시험용 모델과 그 기본 선택은 활성화", () => {
  for (const current of ["claude-code", "fake", "codex", "custom-codex", "orbit"]) {
    const options = optionsOf(render(current));
    for (const name of ["", "claude-code", "fake", "codex", "custom-codex", "orbit"]) {
      assert.equal(options.get(name)!.disabled, false, `${current}: ${name}`);
      assert.doesNotMatch(options.get(name)!.text, /쓸 수 없는 종류|도구 차단 미확인/);
    }
  }
});
