import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { transformSync } from "esbuild";
import { knownActivity } from "./home-render.ts";
import * as labels from "../../ui/src/lib/labels.ts";
import * as runText from "../../ui/src/lib/run-text.ts";
import * as plain from "../../ui/src/lib/plain.ts";
import * as empty from "../../ui/src/lib/empty.ts";
import * as route from "../../ui/src/lib/route.ts";

type Node = { type: any; props: Record<string, any>; children: unknown[] };
const ready = (data: unknown) => ({ data, loading: false, error: null, refreshing: false, reload() {} });
function render(feed: Record<string, unknown>, notes: Record<string, unknown> = ready({ notifications: [] }), recovery?: { items: unknown[]; read: Record<string, unknown> }) {
  const module = { exports: {} as Record<string, any> };
  const dir = { ready: true, agents: [], projects: [{ id: "p", mode: "si", repos: [] }], work: [], runs: [], attention: { items: recovery?.items ?? [], summary: { projects: 1, agents: 0, running: 0 } }, agentOf() {}, leadOf() {}, projectOf() {} };
  const loose = new Proxy({}, { get: (_, k) => k === "__esModule" ? false : String(k) });
  const mocks: Record<string, unknown> = {
    react: { useMemo: (fn: () => unknown) => fn(), useState: (v: unknown) => [v, () => {}] },
    "@/hooks/use-directory": { useDir: () => dir },
    "@/hooks/use-permit": { usePermit: () => ({ estop: {}, why: () => null, whyCreate: () => null, canCreate: () => true }) },
    "@/hooks/use-route": { useQueryState: () => [recovery ? "alert" : "run", () => {}] },
    "@/hooks/use-activity": { useActivity: () => knownActivity },
    "@/hooks/use-api": { useApi: (p: string | null) => p?.startsWith("/api/runs?") ? feed : p?.startsWith("/api/notifications") ? notes : p === "/api/observe/sources" ? recovery?.read : ready({ channels: [] }) },
    "@/lib/store": { useStore: () => null },
    "@/lib/setup": { showFirstSetup: () => false, setupDone: () => false },
    "@/lib/empty": empty, "@/lib/route": route,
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
  // 읽는 중은 줄 모양 자리 표시(ListSkeleton) - "없어요"·빈 묶음이 아니다(ORB-363)
  assert.ok(nodes.some(n => n.type === "ListSkeleton"));
  assert.equal(nodes.some(n => n.type === "EmptyState" || (n.type === "ListGroup" && n.props.empty !== undefined)), false);
});

test("ORB-509 retains a connection failure while its recovery data is loading or cannot be read", () => {
  const items = [{ kind: "alert", why: "연결 확인 실패", title: "직접 실행", projectId: "p", href: "#/runs", at: "2026-12-03T00:00:00Z",
    run: { kind: "manual", status: "failed", outcome: "unreadable", summary: "", error: "host-unconfirmed", refs: { observe: true, operation: "probe", sourceId: "s" } } }];
  const previous = ready({ sources: [{ id: "s", projectId: "p", status: "ok", problem: null, pendingHost: null, lastProbeAt: "2026-12-03T01:00:00Z", lastReadAt: null }] });
  for (const read of [{ ...ready(undefined), loading: true }, { ...previous, error: new Error("읽기 실패") }, { ...previous, refreshing: true }]) {
    const nodes = render(ready({ runs: [] }), ready({ notifications: [] }), { items, read });
    assert.equal(nodes.find(n => n.type === "ListGroup" && n.props.title === "막힘·확인 필요")?.props.count, 1);
  }
});

test("ORB-347 feed state shows a retry for failed runs without claiming an empty feed", () => {
  let retries = 0;
  const nodes = render({ ...ready(undefined), error: new Error("읽기 실패"), reload: () => { retries++; } });
  const error = nodes.find(n => n.type === "Button" && n.props["aria-label"] === "실행 기록 다시 시도");
  assert.ok(error);
  error.props.onClick();
  assert.equal(retries, 1);
  assert.equal(nodes.some(n => n.type === "EmptyState" || (n.type === "ListGroup" && n.props["aria-label"] === "에이전트 소식")), false);
});

test("ORB-347 feed state handles notification failures and stale run failures explicitly", () => {
  const notes = render(ready({ runs: [] }), { ...ready({ notifications: [] }), error: new Error("알림 실패") });
  assert.ok(notes.some(n => n.type === "Button" && n.props["aria-label"] === "알림 다시 시도"));
  const stale = render({ ...ready({ runs: [] }), error: new Error("갱신 실패") });
  assert.ok(stale.some(n => n.type === "Button" && n.props["aria-label"] === "실행 기록 다시 시도"));
});

test("ORB-347 feed state is empty only after successful empty responses", () => {
  const nodes = render(ready({ runs: [] }));
  // 소식 칸의 빈 상태는 그림 없는 한 줄(큰 빈 상태는 화면에 하나, ORB-363) - 읽기를 마친 뒤에만
  assert.ok(nodes.some(n => n.type === "ListGroup" && n.props.empty === "이 칸은 비어 있어요."));
  assert.equal(nodes.some(n => n.type === "ErrorState" || n.type === "ListSkeleton"), false);
});

test("ORB-347 feed state keeps loaded rows while refreshing and waits for pending notifications", () => {
  const row = { id: "loaded", kind: "manual", agentId: null, projectId: null, refs: {}, status: "succeeded", summary: "완료", error: null, startedAt: "2026-11-18T00:00:00Z", endedAt: "2026-11-18T00:00:00Z" };
  const nodes = render({ ...ready({ runs: [row] }), refreshing: true });
  assert.ok(nodes.some(n => n.type?.name === "FeedCard" && n.props.item.key === "r-loaded"));
  assert.equal(nodes.some(n => n.type === "ListSkeleton" || n.type === "EmptyState"), false);
  const pending = render(ready({ runs: [] }), { ...ready(undefined), loading: true });
  assert.ok(pending.some(n => n.type === "ListSkeleton"));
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
