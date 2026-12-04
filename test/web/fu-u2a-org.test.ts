import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { transformSync } from "esbuild";
import * as labels from "../../ui/src/lib/labels.ts";
import * as clarify from "../../ui/src/lib/clarify.ts";
import * as plain from "../../ui/src/lib/plain.ts";
import * as runText from "../../ui/src/lib/run-text.ts";
import * as format from "../../ui/src/lib/format.ts";
import { candidateRunHref } from "../../ui/src/lib/pickup.ts";
import { needsSourceHint } from "../../ui/src/lib/observe.ts";

type Node = { type: string; props: Record<string, any>; children: unknown[] };
const loose = new Proxy({}, { get: (_, k) => k === "__esModule" ? false : String(k) });

function load(path: string, mocks: Record<string, unknown> = {}, extra = "") {
  const mod = { exports: {} as Record<string, any> };
  const code = readFileSync(new URL(`../../ui/src/${path}`, import.meta.url), "utf8");
  runInNewContext(transformSync(code + extra, { loader: "tsx", jsx: "transform", format: "cjs", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
    module: mod, exports: mod.exports, Fragment: "Fragment",
    jsx: (type: string, props: Node["props"], ...children: unknown[]) => ({ type, props: props ?? {}, children }),
    require: (name: string) => mocks[name] ?? loose,
  });
  return mod.exports;
}

function nodes(v: unknown): Node[] {
  if (Array.isArray(v)) return v.flatMap(nodes);
  if (!v || typeof v !== "object" || !("children" in v)) return [];
  const n = v as Node;
  return [n, ...nodes(n.children)];
}

function text(v: unknown): string {
  if (Array.isArray(v)) return v.map(text).join("");
  if (v && typeof v === "object" && "children" in v) return text(v.children);
  return typeof v === "string" || typeof v === "number" ? String(v) : "";
}

const agent = { id: "a", name: "frontend-dev", status: "active", role: "ops", projectId: "p", holds: [] };
const run = { id: "run-a", kind: "manual", status: "failed", outcome: "rejected", refs: { clarify: { id: "chat-a", purpose: "work" } }, error: "실패 이유", startedAt: new Date().toISOString() };
const line = { role: "assistant", fallback: true, runId: run.id, slot: "title", text: "어떤 제목으로 만들까요?" };
const session = { id: "chat-a", purpose: "work", agentId: agent.id, status: "open", asked: 1, maxAsk: 20, missing: [], busy: null, chat: [line] };
const ready = (data: unknown) => ({ data, error: null, loading: false, reload() {} });
const chatModule = () => load("components/clarify-chat.tsx", {
  react: { useId: () => "answer", useState: (x: unknown) => [x, () => {}] },
  "@/lib/clarify": clarify,
  "@/components/common": new Proxy({ fieldAria: () => ({}) }, { get: (o, k) => Reflect.get(o, k) ?? (k === "__esModule" ? false : String(k)) }),
  cn: { cn: (...v: unknown[]) => v.filter(Boolean).join(" ") },
});

function org({ runs = [run] as unknown[], sessions = [session] as unknown[], dir = {} } = {}) {
  return load("pages/org.tsx", {
    react: { useState: (v: unknown) => [v, () => {}], useEffect() {} },
    "@/hooks/use-directory": { useDir: () => ({ moodOf: () => "error", projectOf: () => ({ name: "shop" }), attention: { items: [] }, ...dir }), MOOD_TEXT: { error: "오류", waiting: "사람을 기다려요" } },
    "@/hooks/use-permit": { usePermit: () => ({ why: () => null, whyCreate: () => null }) },
    "@/hooks/use-activity": { useActivity: () => ({ runs: [], connected: false }) },
    "@/hooks/use-api": { useApi: (p: string | null) => p === "/api/org" ? ready({ roots: [] }) : p?.startsWith("/api/agents/") ? ready({ agent, runs, canManageLook: true }) : p?.startsWith("/api/clarify?") ? ready({ sessions, canChat: true }) : ready(undefined) },
    "@/lib/brains": { brainGone: () => false },
    "@/lib/api": { enc: encodeURIComponent }, "@/lib/confirm": { retireConfirm: () => ({ title: "은퇴할까요?", lines: [], label: "은퇴" }) },
    "@/lib/labels": labels, "@/lib/plain": plain, "@/lib/run-text": runText, "@/lib/format": format,
    "@/lib/clarify": clarify,
    "@/lib/observe": { needsSourceHint },
    "@/components/clarify-chat": chatModule(),
    "@/lib/pickup": { WORK_START_LABELS: labels.WORK_START_LABELS, waitsOn: () => false, candidateRunHref },
    cn: { cn: (...v: unknown[]) => v.filter(Boolean).join(" ") },
  }, "\nexport { NodeCard };");
}

test("ORB-402-16 조직도 머리는 상세의 보고 대상 이름을 쓴다", () => {
  const header = nodes(org().OrgPage({ presetProject: "" })).find((n) => n.type === "PageHeader");
  assert.match(String(header?.props.description), /보고 대상/);
});

test("ORB-402 조직도 행의 동작 이름과 상태 이름이 다르고 좁은 폭의 동작 칸은 링크 옆에 있다", () => {
  const { NodeCard } = org();
  for (const [status, expected] of [["active", "멈추기"], ["paused", "다시 시작"]]) {
    const row = NodeCard({ n: { ...agent, status }, brains: undefined, activityByAgent: new Map(), connected: false });
    assert.match(text(row.props.action), new RegExp(`frontend-dev.*${expected}$`));
    assert.doesNotMatch(text(row.props.action), /멈춤$|활동$/);
    assert.match(row.props.className, /max-sm:grid-cols-\[minmax\(0,1fr\)_auto\]/);
    assert.equal(row.props.href, "#/agents/a");
  }
  assert.equal(NodeCard({ n: { ...agent, status: "retired" }, activityByAgent: new Map(), connected: false }).props.action, undefined);
});

test("ORB-374 마지막 되묻기 실패와 같은 실행의 대체 응답이 확인될 때만 대화 안내를 보인다", () => {
  const status = (over?: Parameters<typeof org>[0]) => nodes(org(over).AgentPage({ id: agent.id })).find((n) => n.type === "StatusStrip")!;
  assert.match(text(status()), /실패.*Orbit.*대신.*답/);
  assert.match(text(status({ sessions: [{ ...session, chat: [{ ...line, slot: undefined }], status: "drafted" }] })), /실패.*Orbit.*초안.*확인/);
  for (const over of [
    { sessions: [] },
    { sessions: [{ ...session, chat: [{ ...line, runId: "run-other" }] }] },
    { runs: [{ ...run, refs: { skillDraft: true } }] },
    { runs: [{ ...run, outcome: "crash" }] },
  ]) assert.match(text(status(over)), /마지막 실행이 실패했어요/);
});

test("ORB-374 대화에서 대신 묻기와 대신 만든 초안의 다음 행동을 구분한다", () => {
  const { ClarifyChat } = chatModule();
  const show = (chat: unknown[], status = "open") => text(ClarifyChat({ session: { ...session, chat, status } }));
  assert.match(show([line]), /Orbit.*대신 물었어요.*답을/);
  assert.match(show([{ ...line, slot: undefined }], "drafted"), /Orbit.*초안.*확인/);
  assert.doesNotMatch(show([{ ...line, runId: undefined, slot: undefined }], "drafted"), /실패/);
});

test("RVB ORB-387 운영 에이전트의 성공한 정기 읽기만 접고 지금 읽기·옛 기록·실패·보류·시험은 바로 표시한다", () => {
  const obs = { ...run, outcome: null, summary: "로그 읽기", brain: null, refs: { observe: true, operation: "read", trigger: "auto" } };
  const reads = [
    { ...obs, id: "run-read-a", status: "succeeded" }, { ...obs, id: "run-read-b", kind: "routine", status: "succeeded" },
    { ...obs, id: "run-human", status: "succeeded", refs: { ...obs.refs, trigger: "human" } },
    { ...obs, id: "run-legacy", status: "succeeded", refs: { observe: true, operation: "read" } },
    { ...obs, id: "run-failed", status: "failed" }, { ...obs, id: "run-held", status: "held" },
    { ...obs, id: "run-probe", status: "succeeded", refs: { observe: true, operation: "probe" } },
    { ...obs, id: "run-other-routine", kind: "routine", status: "succeeded", refs: { routineId: "routine-1" } },
    { ...obs, id: "run-other-kind", kind: "review", status: "succeeded" },
  ];
  const hasRun = (v: unknown, id: string) => nodes(v).some((n) => n.type === "ListRow" && nodes(n.props.title).some((title) => title.props.href === `#/runs?run=${id}`));
  const { AgentRunRows } = org();
  const view = AgentRunRows({ agent, runs: reads });
  const folded = nodes(view).find((n) => n.type === "details")!;
  assert.ok(folded && !folded.props.open);
  assert.match(text(folded), /정기 읽기 2번 성공/);
  for (const id of ["run-read-a", "run-read-b"]) assert.equal(hasRun(folded, id), true);
  for (const id of ["run-human", "run-legacy", "run-failed", "run-held", "run-probe", "run-other-routine", "run-other-kind"]) {
    assert.equal(hasRun(view, id), true);
    assert.equal(hasRun(folded, id), false);
  }
  assert.equal(nodes(AgentRunRows({ agent: { ...agent, role: "lead" }, runs: reads })).some((n) => n.type === "details"), false);
});

test("ORB-402-11 최근 실행은 종류·요약을 분리하고 오른쪽에 시각·복사와 한 가지 다음 길을 둔다", () => {
  const head = "b".repeat(40);
  const base = "a".repeat(40);
  const { AgentRunRows } = org();
  const rows = AgentRunRows({ agent, runs: [
    { ...run, kind: "delegate", status: "succeeded", outcome: "candidate", refs: { repoRoot: "r", commit: head, base }, workItemId: "w-change" },
    { ...run, id: "run-2", workItemId: "w-issue" },
  ] });
  const [candidate, issue] = nodes(rows).filter((n) => n.type === "ListRow");
  assert.ok(candidate && issue);
  for (const row of [candidate, issue]) {
    const title = row.props.title as Node;
    assert.match(title.props.className, /flex-wrap/);
    assert.equal(nodes(title).filter((n) => n.type === "span").length, 2);
    assert.doesNotMatch(text(title), /^.+ · /);
    const time = row.props.time as Node;
    assert.match(time.props.className, /(^| )justify-end( |$)/);
    assert.equal(nodes(time).filter((n) => n.type === "When").length, 1);
    assert.equal(nodes(time).filter((n) => n.type === "IdChip").length, 1);
    assert.equal(nodes(row.props.action).filter((n) => n.type === "a").length, 1);
    assert.equal(nodes(title).filter((n) => n.type === "a").length, 1);
  }
  assert.equal(nodes(candidate.props.action).find((n) => n.type === "a")?.props.href, "#/projects/p/repos/r?head=" + head + "&base=" + base);
  assert.equal(nodes(issue.props.action).find((n) => n.type === "a")?.props.href, "#/work/w-issue");
});
