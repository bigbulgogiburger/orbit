import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { transformSync } from "esbuild";
import * as plain from "../../ui/src/lib/plain.ts";

type Node = { type: unknown; props: Record<string, any>; children: unknown[] };
const nodes = (n: unknown): Node[] => Array.isArray(n) ? n.flatMap(nodes) : n && typeof n === "object" && "children" in n ? [n as Node, ...nodes((n as Node).children)] : [];
const text = (n: unknown): string => Array.isArray(n) ? n.map(text).join("") : n && typeof n === "object" && "children" in n ? text((n as Node).children) : typeof n === "string" || typeof n === "number" ? String(n) : "";
const fixture = (large = false) => ({ files: [{ path: "a\u202e.js", added: 1, deleted: large ? 100 : 1, kind: "modified", binary: false, ...(large ? {} : { patch: { text: "+safe\n-old", binary: false, truncated: false } }) }], totals: { files: 1, added: 1, deleted: large ? 100 : 1 }, truncated: false });

function screen(get: (path: string) => Promise<unknown>) {
  const slots: any[] = [], effects: (() => unknown)[] = [];
  let cursor = 0;
  const slot = (value: unknown) => { const at = cursor++; if (!(at in slots)) slots[at] = value; return at; };
  const module = { exports: {} as Record<string, any> };
  const source = readFileSync(new URL("../../ui/src/components/repo-changes.tsx", import.meta.url), "utf8");
  runInNewContext(transformSync(source, { loader: "tsx", format: "cjs", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
    module, exports: module.exports, Fragment: "Fragment",
    jsx: (type: unknown, props: any, ...children: unknown[]) => ({ type, props: props ?? {}, children }),
    require(name: string) {
      if (name === "react") return {
        useRef: (value: unknown) => slots[slot({ current: value })],
        useState: (value: unknown) => { const at = slot(value); return [slots[at], (next: unknown) => slots[at] = typeof next === "function" ? next(slots[at]) : next]; },
        useEffect: (effect: () => unknown, deps: unknown[]) => { const at = slot(undefined); if (!slots[at] || deps.some((v, i) => slots[at][i] !== v)) { slots[at] = deps; effects.push(effect); } },
      };
      if (name === "@/lib/plain") return plain;
      if (name === "@/lib/api") return { get, enc: encodeURIComponent };
      return new Proxy({}, { get: (_t, key) => key === "__esModule" ? false : String(key) });
    },
  });
  const props = { base: "/api/repo", head: "b".repeat(40), from: "a".repeat(40) };
  return { render: () => { cursor = 0; return module.exports.RepoChanges(props); }, effects: () => { for (const f of effects.splice(0)) f(); } };
}
const settle = () => new Promise(resolve => setImmediate(resolve));

test("DR: small patch starts expanded and same range redraw never rereads", async () => {
  const calls: string[] = [];
  const s = screen(async path => { calls.push(path); return fixture(); });
  const first = s.render();
  assert.ok(nodes(first).some(n => n.type === "ListSkeleton"));
  assert.ok(!text(first).includes("바뀐 파일이 없어요"));
  s.effects(); await settle();
  const tree = s.render(); s.effects();
  const row = nodes(tree).find(n => n.type === "button");
  assert.equal(row?.props["aria-expanded"], true);
  assert.match(text(tree), /<U\+202E>/);
  for (let i = 0; i < 4; i++) { s.render(); s.effects(); }
  assert.equal(calls.length, 1);
});

test("DR: large range starts folded, manual open reads only that literal file; failure has retry", async () => {
  const calls: string[] = [];
  const s = screen(async path => { calls.push(path); if (path.includes("/patch")) throw new Error("fixture"); return fixture(true); });
  s.render(); s.effects(); await settle();
  const tree = s.render(); s.effects();
  const row = nodes(tree).find(n => n.type === "button");
  assert.equal(row?.props["aria-expanded"], false);
  assert.equal(calls.length, 1);
  row!.props.onClick(); await settle();
  const failed = s.render();
  assert.match(text(failed), /내용을 읽지 못했어요/);
  assert.ok(calls[1]?.endsWith(`path=${encodeURIComponent("a\u202e.js")}`));
  const retry = nodes(failed).find(n => n.type === "Button" && text(n) === "다시 읽기");
  assert.ok(retry); retry.props.onClick(); await settle();
  assert.equal(calls.length, 3);
});

test("DR: summary failure never becomes empty success and explicit retry rereads", async () => {
  let count = 0;
  const s = screen(async () => { if (++count === 1) throw new Error("fixture"); return fixture(); });
  s.render(); s.effects(); await settle();
  const failed = s.render();
  assert.match(text(failed), /바뀐 파일을 읽지 못했어요/);
  nodes(failed).find(n => n.type === "Button" && text(n) === "다시 읽기")!.props.onClick();
  s.render(); s.effects(); await settle();
  assert.equal(count, 2);
  assert.ok(nodes(s.render()).some(n => n.type === "button" && n.props["aria-expanded"] === true));
});
