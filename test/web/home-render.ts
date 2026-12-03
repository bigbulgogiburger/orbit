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
import * as cardText from "../../ui/src/lib/card-text.ts";
import * as workTitle from "../../ui/src/lib/work-title.ts";
import type { ActivityRun } from "../../ui/src/lib/activity.ts";
import { activityRender } from "../helpers/activity-render.ts";

export type Node = { type: any; props: Record<string, any>; children: unknown[] };
export const src = (p: string) => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
export const ready = (data: unknown) => ({ data, loading: false, error: null, refreshing: false, reload() {} });
export const knownActivity = { ...ready({ runs: [] }), runs: [], connected: true };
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

type HomeOptions = { dir?: DirOver; feed?: string; runs?: unknown[]; notes?: unknown[]; reads?: string[]; brainResult?: unknown; responses?: Record<string, unknown>; viewer?: boolean; setFeed?: (feed: string) => void; activity?: { runs: ActivityRun[]; connected: boolean; error?: Error; loading?: boolean; disconnected?: boolean; data?: unknown }; source?: string };

function homeMocks(o: HomeOptions, now = Date.now()): Record<string, unknown> {
  const dir = dirOf(o.dir);
  return {
    "@/hooks/use-directory": { useDir: () => dir, MOOD_TEXT: { idle: "쉬는 중" } },
    "@/hooks/use-permit": { usePermit: () => ({ estop: {}, why: () => o.viewer ? "보기만 할 수 있어요" : null, whyCreate: () => o.viewer ? "보기만 할 수 있어요" : null, canCreate: () => !o.viewer }) },
    "@/hooks/use-route": { useQueryState: () => [o.feed ?? "all", o.setFeed ?? (() => {})] },
    "@/hooks/use-activity": { useActivity: () => ({ ...knownActivity, ...o.activity }) },
    "@/components/live-band": { LiveBand: "LiveBand" },
    "@/hooks/use-api": { useNow: () => now, useApi: (p: string | null) => {
      if (p !== null) o.reads?.push(p);
      if (p === "/api/brains") return o.brainResult ?? ready({ brains: [] });
      if (p !== null && Object.hasOwn(o.responses ?? {}, p)) return ready(o.responses?.[p]);
      if (p?.startsWith("/api/runs?")) return ready({ runs: o.runs ?? [] });
      if (p?.startsWith("/api/notifications")) return ready({ notifications: o.notes ?? [] });
      return ready({ channels: [] });
    } },
    "@/lib/store": { useStore: () => null, bumpChange() {}, openCreate() {} },
  };
}

export function homeHtml(now: number, o: HomeOptions) {
  return activityRender(now, { components: ["../pages/home", "ui/tooltip"], wrapper: "TooltipProvider",
    mocks: { ...homeMocks(o, now), "@/components/live-band": { LiveBand: () => null } } })("HomePage", {});
}

export function home(o: HomeOptions = {}) {
  const module = { exports: {} as Record<string, any> };
  const mocks: Record<string, unknown> = {
    ...homeMocks(o),
    // ORB-514 R31: 「모두 읽음」은 연속 누름을 useRef 로 한 번만 보낸다
    react: { useMemo: (fn: () => unknown) => fn(), useState: (v: unknown) => [v, () => {}], useRef: (v: unknown) => ({ current: v }) },
    "@/lib/labels": labels, "@/lib/run-text": runText, "@/lib/plain": plain, "@/lib/empty": empty, "@/lib/route": route, "@/lib/setup": setup,
    "@/lib/format": format, "@/lib/decision": decision, "@/lib/feed-motion": feedMotion, "@/lib/note-page": notePage,
    // ORB-509 R9: 홈 모니터링 이슈 제목과 피드 카드 제목은 표시 함수를 거친다
    "@/lib/card-text": cardText, "@/lib/work-title": workTitle,
    cn: { cn: (...v: unknown[]) => v.filter(Boolean).join(" ") },
  };
  runInNewContext(transformSync(o.source ?? src("pages/home.tsx"), { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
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
export const allText = (nodes: Node[]) => nodes.map((n) => {
  if (n.type === "PageHeader" && typeof n.props.description === "string") return n.props.description;
  return n.children.filter((c) => typeof c === "string" || typeof c === "number").join("");
}).join(" ");
export const subtitle = (nodes: Node[]) => textOf(nodes.find((n) => n.type === "PageHeader")!.props.description);
export const headline = (nodes: Node[]) => textOf(nodes.find((n) => n.type === "PageHeader")!.props.title);
export const chips = (nodes: Node[]) => nodes.filter(n => n.props["aria-pressed"] !== undefined);
export const chipValue = (chip: Node) => {
  const counter = chip.children.at(-1) as Node;
  return counter.props["aria-label"] === "읽는 중" ? undefined : counter.props["aria-label"] === "확인 못 함" ? null : Number(textOf(counter));
};
export const queueLinks = (nodes: Node[]) => nodes.filter(n => n.type === "a" && n.props["data-queue-action"] !== undefined);
export const decisionLinks = (nodes: Node[]) => queueLinks(nodes).filter(n => ["decide", "apply"].includes(n.props["data-queue-action"]));
export const decisionRows = (nodes: Node[]) => nodes.filter(n => n.props.className === "d-row" && ["decide", "apply"].includes(n.props["data-queue-kind"]));
export const queueTotal = (nodes: Node[]) => textOf(nodes.find(n => /^기다리는 일 \d+건$/.test(n.props["aria-label"] ?? "")) ?? null);
export const liveHtml = (now: number, band: Node) => activityRender(now)("LiveBand", band.props);

export const att = (kind: string, href: string, title: string) => ({
  kind, href, title, why: "왜 지금인지", projectId: "p", at: "2026-11-19T00:00:00Z", mark: "",
  workOrigin: kind === "blocked" && href.startsWith("#/work/") ? "ordinary" : undefined,
});
