import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { transformSync } from "esbuild";
import * as labels from "../../ui/src/lib/labels.ts";
import * as runText from "../../ui/src/lib/run-text.ts";
import * as plain from "../../ui/src/lib/plain.ts";

type Node = { type: any; props: Record<string, any>; children: unknown[] };
const ready = (data: unknown) => ({ data, loading: false, error: null, refreshing: false, reload() {} });
function render(feed: Record<string, unknown>, notes: Record<string, unknown> = ready({ notifications: [] })) {
  const module = { exports: {} as Record<string, any> };
  const dir = { ready: true, agents: [], projects: [{ id: "p", mode: "si", repos: [] }], work: [], runs: [], attention: { items: [], summary: { projects: 1, agents: 0, running: 0 } }, agentOf() {}, leadOf() {} };
  const loose = new Proxy({}, { get: (_, k) => k === "__esModule" ? false : String(k) });
  const mocks: Record<string, unknown> = {
    react: { useMemo: (fn: () => unknown) => fn(), useState: (v: unknown) => [v, () => {}] },
    "@/hooks/use-directory": { useDir: () => dir },
    "@/hooks/use-permit": { usePermit: () => ({ estop: {}, why: () => null, whyCreate: () => null, canCreate: () => true }) },
    "@/hooks/use-route": { useQueryState: () => ["run", () => {}] },
    "@/hooks/use-api": { useApi: (p: string) => p.startsWith("/api/runs?") ? feed : p.startsWith("/api/notifications") ? notes : ready({ channels: [] }) },
    "@/lib/store": { useStore: () => null },
    "@/lib/setup": { showFirstSetup: () => false },
    "@/lib/empty": { quietLead: () => "소식이 없어요" },
    "@/lib/note-page": { NOTE_PAGE: 50, notesQuery: () => "/api/notifications", canLoadMoreNotes: () => false },
    "@/lib/feed-motion": { feedMotion: () => [], repeatsAuthor: () => false },
    "@/lib/format": { greeting: () => "안녕하세요" },
    "@/lib/labels": labels, "@/lib/run-text": runText, "@/lib/plain": plain,
    cn: { cn: () => "" },
  };
  runInNewContext(transformSync(readFileSync(new URL("../../ui/src/pages/home.tsx", import.meta.url), "utf8"), { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code,
    { module, exports: module.exports, Fragment: "Fragment", jsx: (type: unknown, props: Node["props"], ...children: unknown[]) => ({ type, props: props ?? {}, children }), require: (name: string) => mocks[name] ?? loose });
  const nodes: Node[] = [];
  const walk = (v: any): void => {
    if (Array.isArray(v)) { v.forEach(walk); return; }
    if (!v || typeof v !== "object" || !("children" in v)) return;
    nodes.push(v); v.children.forEach(walk);
  };
  walk(module.exports.HomePage());
  return nodes;
}

test("ORB-347 feed state shows loading while the run request is pending", () => {
  const nodes = render({ ...ready(undefined), loading: true });
  assert.ok(nodes.some(n => n.props["aria-busy"] === true));
  assert.equal(nodes.some(n => n.type === "EmptyState"), false);
});

test("ORB-347 feed state shows a retry for failed runs without claiming an empty feed", () => {
  let retries = 0;
  const nodes = render({ ...ready(undefined), error: new Error("읽기 실패"), reload: () => { retries++; } });
  const error = nodes.find(n => n.type === "Button" && n.props["aria-label"] === "실행 기록 다시 시도");
  assert.ok(error);
  error.props.onClick();
  assert.equal(retries, 1);
  assert.equal(nodes.some(n => n.type === "EmptyState"), false);
});

test("ORB-347 feed state handles notification failures and stale run failures explicitly", () => {
  const notes = render(ready({ runs: [] }), { ...ready({ notifications: [] }), error: new Error("알림 실패") });
  assert.ok(notes.some(n => n.type === "Button" && n.props["aria-label"] === "알림 다시 시도"));
  const stale = render({ ...ready({ runs: [] }), error: new Error("갱신 실패") });
  assert.ok(stale.some(n => n.type === "Button" && n.props["aria-label"] === "실행 기록 다시 시도"));
});

test("ORB-347 feed state is empty only after successful empty responses", () => {
  const nodes = render(ready({ runs: [] }));
  assert.ok(nodes.some(n => n.type === "EmptyState" && n.props.title === "이 칸은 비어 있어요"));
  assert.equal(nodes.some(n => n.type === "ErrorState" || n.props["aria-busy"] === true), false);
});

test("ORB-347 feed state keeps loaded rows while refreshing and waits for pending notifications", () => {
  const row = { id: "loaded", kind: "manual", agentId: null, projectId: null, refs: {}, status: "succeeded", summary: "완료", error: null, startedAt: "2026-11-18T00:00:00Z", endedAt: "2026-11-18T00:00:00Z" };
  const nodes = render({ ...ready({ runs: [row] }), refreshing: true });
  assert.ok(nodes.some(n => n.type?.name === "FeedCard" && n.props.item.key === "r-loaded"));
  assert.equal(nodes.some(n => n.props["aria-busy"] === true || n.type === "EmptyState"), false);
  const pending = render(ready({ runs: [] }), { ...ready(undefined), loading: true });
  assert.ok(pending.some(n => n.props["aria-busy"] === true));
});

test("partial feed error keeps received cards and retries only the failed request", () => {
  const row = { id: "kept", kind: "manual", agentId: null, projectId: null, refs: {}, status: "succeeded", summary: "완료", error: null, startedAt: "2026-11-18T00:00:00Z", endedAt: "2026-11-18T00:00:00Z" };
  let runsRetried = 0; let notesRetried = 0;
  const nodes = render({ ...ready({ runs: [row] }), reload: () => { runsRetried++; } }, { ...ready(undefined), error: new Error("알림 실패"), reload: () => { notesRetried++; } });
  assert.equal(nodes.filter(n => n.type?.name === "FeedCard").length, 1);
  assert.equal(nodes.some(n => n.type === "ErrorState"), false);
  const retry = nodes.find(n => n.type === "Button" && n.props["aria-label"] === "알림 다시 시도");
  assert.ok(retry); retry.props.onClick();
  assert.equal(notesRetried, 1);
  assert.equal(runsRetried, 0);
});
