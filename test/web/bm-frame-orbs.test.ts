import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { transformSync } from "esbuild";
import { waitsOn } from "../../ui/src/lib/pickup.ts";

const ui = (p: string) => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8");

test("ORB-382: a shared orb distinguishes decision loading, failure and verified rest", () => {
  const agent = { id: "lead", projectId: "p", role: "lead", status: "active", holds: [] };
  const runs = { agents: [agent], runStates: { lead: { running: false, latestStatus: null } } };
  const module = { exports: {} as Record<string, any> };
  let decision: { data?: unknown; error: Error | null };
  runInNewContext(transformSync(ui("hooks/use-directory.tsx"), { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx" }).code, {
    module, exports: module.exports, jsx: (_type: unknown, props: unknown) => props,
    require(name: string) {
      if (name === "react") return { createContext: () => ({}), useEffect() {}, useRef: () => ({}), useMemo: (f: () => unknown) => f() };
      if (name === "./use-api") return { useApi: (url: string) => url === "/api/attention" ? decision : { error: null, data: url === "/api/agents?all=1" ? runs : undefined } };
      if (name === "@/lib/session-change") return { rolesForMe: () => ({ roles: null, foreign: false }) };
      if (name === "@/lib/store") return { useStore: () => null };
      if (name === "@/lib/pickup") return { waitsOn };
      return {};
    },
  });
  const current = () => module.exports.DirectoryProvider({ children: null }).value.moodOf(agent);
  decision = { data: undefined, error: null };
  assert.equal(current(), "loading");
  decision = { data: undefined, error: new Error("읽지 못함") };
  assert.equal(current(), "unknown");
  decision = { data: { items: [] }, error: null };
  assert.equal(current(), "idle");
  const pending = { items: [{ kind: "decide", by: "agent:lead", projectId: "p" }] };
  decision = { data: pending, error: null };
  assert.equal(current(), "waiting");
  decision = { data: pending, error: new Error("새로 읽지 못함") };
  assert.equal(current(), "unknown");
  runs.runStates.lead.running = true;
  assert.equal(current(), "working");
});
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
  const faces = ["idle", "loading", "unknown"].map((mood) => {
    const orb = module.exports.Mascot({ seed: "same", mood });
    const face = orb.children.find((child: any) => child?.props?.className === "m-body");
    return face.children.findLast((child: any) => child?.type === "path")?.props.d;
  });
  assert.ok(faces.every(Boolean));
  assert.equal(new Set(faces).size, 3);
});
