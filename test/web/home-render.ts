import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import * as labels from "../../ui/src/lib/labels.ts";
import * as runText from "../../ui/src/lib/run-text.ts";
import * as plain from "../../ui/src/lib/plain.ts";
import * as empty from "../../ui/src/lib/empty.ts";
import * as route from "../../ui/src/lib/route.ts";
import * as setup from "../../ui/src/lib/setup.ts";
import * as format from "../../ui/src/lib/format.ts";
import * as decision from "../../ui/src/lib/decision.ts";
import * as feedMotion from "../../ui/src/lib/feed-motion.ts";
import * as notePage from "../../ui/src/lib/note-page.ts";
import * as brains from "../../ui/src/lib/brains.ts";

export type Node = { type: any; props: Record<string, any>; children: unknown[] };
export const src = (p: string) => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
export const ready = (data: unknown) => ({ data, loading: false, error: null, refreshing: false, reload() {} });
export const loose = new Proxy({}, { get: (_, k) => (k === "__esModule" ? false : String(k)) });

export type DirOver = Record<string, unknown>;
function dirOf(o: DirOver = {}) {
  const projects = (o.projects as { id: string; name: string }[] | undefined) ?? [{ id: "p", name: "shop-api", mode: "si", repos: [{}], archived: false }];
  const agents = (o.agents as unknown[] | undefined) ?? [{ id: "a1", name: "shop-lead", role: "lead", projectId: "p", status: "active", holds: [] }];
  return {
    ready: true, people: [], agents, projects, myRoles: {}, runs: [], approvals: [], work: [], workLoaded: true, monitoringWork: [],
    attention: { items: [], counts: {}, summary: { projects: 1, agents: 1, running: 0 } },
    attentionError: null, reloadAttention() {}, monitoringError: null, reloadMonitoring() {},
    agentOf: (id: string) => (agents as { id: string }[]).find((a) => a.id === id),
    projectOf: (id: string) => projects.find((p) => p.id === id),
    leadOf: () => undefined, actor: () => ({ name: "Orbit", kind: "system" }), moodOf: () => "idle",
    ...o,
  };
}

export function home(o: { dir?: DirOver; feed?: string; runs?: unknown[]; notes?: unknown[]; reads?: string[]; brainResult?: unknown; responses?: Record<string, unknown> } = {}) {
  const module = { exports: {} as Record<string, any> };
  const dir = dirOf(o.dir);
  const mocks: Record<string, unknown> = {
    react: { useMemo: (fn: () => unknown) => fn(), useState: (v: unknown) => [v, () => {}] },
    "@/hooks/use-directory": { useDir: () => dir, MOOD_TEXT: { idle: "쉬는 중" } },
    "@/hooks/use-permit": { usePermit: () => ({ estop: {}, why: () => null, whyCreate: () => null, canCreate: () => true }) },
    "@/hooks/use-route": { useQueryState: () => [o.feed ?? "all", () => {}] },
    "@/hooks/use-api": { useApi: (p: string | null) => {
      if (p !== null) o.reads?.push(p);
      if (p === "/api/brains") return o.brainResult ?? ready({ brains: [] });
      if (p !== null && Object.hasOwn(o.responses ?? {}, p)) return ready(o.responses?.[p]);
      if (p?.startsWith("/api/runs?")) return ready({ runs: o.runs ?? [] });
      if (p?.startsWith("/api/notifications")) return ready({ notifications: o.notes ?? [] });
      return ready({ channels: [] });
    } },
    "@/lib/store": { useStore: () => null, bumpChange() {}, openCreate() {} },
    "@/lib/labels": labels, "@/lib/run-text": runText, "@/lib/plain": plain, "@/lib/empty": empty, "@/lib/route": route, "@/lib/setup": setup,
    "@/lib/format": format, "@/lib/decision": decision, "@/lib/feed-motion": feedMotion, "@/lib/note-page": notePage,
    cn: { cn: (...v: unknown[]) => v.filter(Boolean).join(" ") },
  };
  runInNewContext(transformSync(src("pages/home.tsx"), { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
    module, exports: module.exports, Fragment: "Fragment",
    jsx: (type: unknown, props: Node["props"] | null, ...children: unknown[]) => ({ type, props: props ?? {}, children }),
    require: (name: string) => mocks[name] ?? loose,
  });
  const nodes: Node[] = [];
  const walk = (v: any): void => {
    if (Array.isArray(v)) { v.forEach(walk); return; }
    if (!v || typeof v !== "object" || !("children" in v)) return;
    if (typeof v.type === "function") { walk(v.type({ ...v.props, children: v.children })); return; }
    nodes.push(v);
    v.children.forEach(walk);
    for (const k of ["description", "title", "meta", "badges", "action", "empty", "label", "icon"]) if (v.props[k] && typeof v.props[k] === "object") walk(v.props[k]);
  };
  walk(module.exports.HomePage());
  return nodes;
}
export const textOf = (v: any): string => {
  if (v === null || v === undefined || typeof v === "boolean") return "";
  if (Array.isArray(v)) return v.map(textOf).join("");
  if (typeof v === "object" && "children" in v) return typeof v.type === "function" ? textOf(v.type({ ...v.props, children: v.children })) : v.children.map(textOf).join("");
  return String(v);
};
export const allText = (nodes: Node[]) => nodes.map((n) => n.children.filter((c) => typeof c === "string" || typeof c === "number").join("")).join(" ");
export const subtitle = (nodes: Node[]) => textOf(nodes.find((n) => n.type === "PageHeader")!.props.description);

export const att = (kind: string, href: string, title: string) => ({
  kind, href, title, why: "왜 지금인지", projectId: "p", at: "2026-11-19T00:00:00Z", mark: "",
  workOrigin: kind === "blocked" && href.startsWith("#/work/") ? "ordinary" : undefined,
});

