import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { transformSync } from "esbuild";

const ui = (p: string) => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8");
test("ORB-362 orbs: only progress and the running orb have infinite animation", () => {
  const css = ui("index.css");
  assert.deepEqual([...css.matchAll(/animation:\s*([\w-]+)[^;]*infinite/g)].map(m => m[1]).sort(), ["m-working", "orb-progress", "shimmer"]);
  assert.match(css, /animation: m-working 2s ease-in-out infinite/);
  assert.match(css, /transform: translateY\(-2px\)/);
  assert.doesNotMatch(ui("components/orbit-hero.tsx"), /animationDirection|animationDelay|--orbit-dur|hover:scale|bg-brand/);
  assert.match(ui("components/orbit-hero.tsx"), /href=\{`#\/agents\/\$\{encodeURIComponent\(a\.id\)\}`\}/);
});

test("ORB-362 orbs: a running orb pauses outside the viewport and disconnects on removal", () => {
  const classes = new Set<string>();
  const el = { classList: { toggle: (c: string, on: boolean) => on ? classes.add(c) : classes.delete(c), remove: (c: string) => classes.delete(c) } };
  let callback!: (entries: { isIntersecting: boolean }[]) => void;
  let observed: unknown;
  let disconnected = false;
  const cleanups: (() => void)[] = [];
  class Observer {
    constructor(fn: typeof callback) { callback = fn; }
    observe(node: unknown) { observed = node; }
    disconnect() { disconnected = true; }
  }
  const module = { exports: {} as Record<string, any> };
  runInNewContext(transformSync(ui("components/mascot.tsx"), { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx" }).code, {
    module, exports: module.exports, IntersectionObserver: Observer,
    jsx: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }),
    require(n: string) {
      if (n === "react") return { useId: () => "orb", useRef: () => ({ current: el }), useEffect: (fn: () => void | (() => void)) => { const cleanup = fn(); if (cleanup) cleanups.push(cleanup); } };
      if (n === "cn") return { cn: (...xs: unknown[]) => xs.filter(Boolean).join(" ") };
      if (n === "@/lib/format") return { hash: () => 0, initials: () => "나" };
      return { parseOrbLook: () => null };
    },
  });
  module.exports.Mascot({ seed: "running", mood: "working" });
  assert.equal(observed, el);
  assert.ok(classes.has("mascot-motion-paused"));
  callback([{ isIntersecting: true }]); assert.equal(classes.size, 0);
  callback([{ isIntersecting: false }]); assert.ok(classes.has("mascot-motion-paused"));
  cleanups.forEach(fn => fn());
  assert.equal(disconnected, true);
  assert.equal(classes.size, 0);
});
