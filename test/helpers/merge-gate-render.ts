import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import * as mergeGate from "../../ui/src/lib/merge-gate.ts";
import * as checkHelp from "../../ui/src/lib/check-help.ts";
import * as formWhy from "../../ui/src/lib/form-why.ts";
import * as decision from "../../ui/src/lib/decision.ts";

const source = readFileSync(new URL("../../ui/src/components/merge-gate.tsx", import.meta.url), "utf8");

/** 머지 게이트 칸을 진짜 소스로 그린다(React 없이 - jsx 를 객체로). useState 는 순서대로 미리 준 값. */
export function renderPanel(gate: mergeGate.MergeGate | undefined, states: unknown[], post: (path: string, body: unknown) => Promise<unknown>, refreshing = false,
  { error = null, settling = false, fixes, openCardReady }: { error?: Error | null; settling?: boolean; fixes?: Record<string, unknown>; openCardReady?: boolean } = {}) {
  const module = { exports: {} as Record<string, any> };
  const sets: unknown[][] = Array.from({ length: 8 }, () => []);
  let i = 0;
  const reloads: number[] = [];
  const names = new Proxy({}, { get: (_t, k) => (k === "__esModule" ? false : String(k)) });
  runInNewContext(transformSync(source, { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
    module, exports: module.exports, Fragment: "Fragment",
    jsx: (type: unknown, props: Record<string, any> | null, ...children: unknown[]) => ({ type, props: props ?? {}, children }),
    require(name: string) {
      if (name === "react") return { useState: (v: unknown) => { const k = i++; return [k < states.length && states[k] !== undefined ? states[k] : v, (x: unknown) => sets[k]?.push(x)]; } };
      if (name === "@/lib/merge-gate") return mergeGate;
      if (name === "@/lib/check-help") return checkHelp; // 묶음 B2: ORB-253 의 풀 길·검토함 이유
      if (name === "@/lib/form-why") return formWhy; // ORB-316: 지적 처리 이유 줄
      if (name === "@/lib/decision") return { ...decision, canDecideProject: () => true };
      if (name === "@/lib/api") return { enc: encodeURIComponent, get: async () => ({}), post };
      if (name === "@/lib/format") return { short: (v: string | null) => String(v ?? "").slice(0, 10) };
      if (name === "@/lib/labels") return { STATE: {} };
      if (name === "@/lib/store") return { bumpChange() {}, sessionStore: {}, useStore: () => ({ person: { role: "owner" } }), withMergeRequest: (_repo: string, _seen: unknown, act: () => unknown) => act() };
      if (name === "@/hooks/use-api") return { useApi: () => ({ data: null, error: null, reload() {} }) };
      return names;
    },
  });
  const tree = module.exports.MergeGatePanel({ base: "/api/x", settling, fixes, openCardReady, gate: { data: gate, error, refreshing, reload: () => reloads.push(1) }, setTarget() {} });
  return { tree, sets, reloads };
}
