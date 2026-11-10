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
import { NEED_TOOL_BLOCK_BRAIN, canBlockTools, pickableBrains, readBrains } from '@/lib/brains';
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
const LOOK_EXAMPLES = [];
const enc = encodeURIComponent;
const api = () => {}, post = () => {}, del = () => {}, parseOrbLook = () => null;
export ${source.slice(start)}
`, { loader: "tsx", format: "cjs", jsx: "automatic" });
const module = { exports: {} as Record<string, unknown> };
runInNewContext(code, { module, exports: module.exports, require: (name: string) => (name === "@/lib/brains" ? brainsLib : req(name)) });
const render = (brain: string) => renderToStaticMarkup(React.createElement(module.exports.OrbLookEditor, {
  agent: { id: "fake-agent", brain, look: null }, canManage: true, refresh: () => {},
}));
const optionsOf = (html: string) => new Map([...html.matchAll(/<option([^>]*)>([^<]*)<\/option>/g)].map(m => [
  /value="([^"]*)"/.exec(m[1]!)![1]!, { disabled: /\bdisabled=""/.test(m[1]!), text: m[2]! },
]));

test("r1 UI: Codex·사용자 Codex·Hermes·Orbit 선택은 이유와 함께 비활성화, 기본 두뇌에도 같은 이유", () => {
  for (const current of ["codex", "custom-codex", "hermes", "orbit"]) {
    const options = optionsOf(render(current));
    for (const name of ["", "codex", "custom-codex", "hermes", "orbit"]) {
      assert.equal(options.get(name)!.disabled, true, `${current}: ${name}`);
      assert.match(options.get(name)!.text, /도구 차단 미확인/);
    }
  }
});

test("r1 UI: 도구 차단을 확인할 수 있는 Claude·시험용 두뇌와 그 기본 선택은 활성화", () => {
  for (const current of ["claude-code", "fake"]) {
    const options = optionsOf(render(current));
    for (const name of ["", "claude-code", "fake"]) {
      assert.equal(options.get(name)!.disabled, false);
      assert.doesNotMatch(options.get(name)!.text, /도구 차단 미확인/);
    }
  }
});
