import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import { chipValue, knownActivity } from "./home-render.ts";
import * as checkHelp from "../../ui/src/lib/check-help.ts";
import * as act from "../../ui/src/lib/one-act-card.ts";
import * as decision from "../../ui/src/lib/decision.ts";
import * as empty from "../../ui/src/lib/empty.ts";
import * as feedMotion from "../../ui/src/lib/feed-motion.ts";
import * as format from "../../ui/src/lib/format.ts";
import * as formWhy from "../../ui/src/lib/form-why.ts";
import * as labels from "../../ui/src/lib/labels.ts";
import * as merge from "../../ui/src/lib/merge-gate.ts";
import * as notePage from "../../ui/src/lib/note-page.ts";
import * as plain from "../../ui/src/lib/plain.ts";
import * as cardText from "../../ui/src/lib/card-text.ts";
import * as workTitle from "../../ui/src/lib/work-title.ts";
import * as route from "../../ui/src/lib/route.ts";
import * as runText from "../../ui/src/lib/run-text.ts";
import * as setup from "../../ui/src/lib/setup.ts";
import { permitMock } from "../helpers/permit-mock.ts";

const mergeStore = createRequire(import.meta.url)("../../ui/src/lib/store.ts") as {
  mergeRequests: { get: () => ReadonlyMap<string, merge.SeenGate> };
  withMergeRequest: (repo: string, seen: merge.SeenGate, act: () => Promise<unknown>) => Promise<unknown>;
};

type Node = { type: unknown; props: Record<string, any>; children: unknown[] };
const jsx = (type: unknown, props: Node["props"] | null, ...children: unknown[]): Node => ({ type, props: props ?? {}, children });
const parts = new Proxy({}, { get: (_, key) => key === "__esModule" ? false : String(key) });
const noop = () => {};
const loaded = (data: unknown) => ({ data, error: null, loading: false, reload: noop });
const appliedEvidence: NonNullable<merge.MergeGate["evidence"]> = {
  check: { state: "PASS", label: "", receiptId: null }, ai: { state: "NO_FINDINGS", label: "", reviewId: null, reason: null },
  openFindings: [], humanReviews: [], decision: { cardId: "card", answer: "approve", effective: true },
};
const project = { id: "p/1", name: "프로젝트", repos: [], mode: "sm", execLocation: "local", archived: false };
const lead = { id: "lead", name: "담당자", projectId: project.id, role: "lead", status: "active", holds: [] };

function nodes(tree: unknown): Node[] {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (!tree || typeof tree !== "object" || !("children" in tree)) return [];
  const node = tree as Node;
  return typeof node.type === "function"
    ? nodes(node.type({ ...node.props, children: node.children }))
    : [node, ...nodes(node.children)];
}

function text(tree: unknown): string {
  if (Array.isArray(tree)) return tree.map(text).join("");
  if (tree && typeof tree === "object" && "children" in tree) return text(tree.children);
  return typeof tree === "string" ? tree : "";
}

function screen(file: string, component: string, mocks: Record<string, unknown>) {
  const state: unknown[] = [];
  const refs: { current: unknown }[] = [];
  const dependencies: unknown[][] = [];
  const effects: (() => void)[] = [];
  let stateCursor = 0, refCursor = 0, effectCursor = 0;
  const react = {
    useState(initial: unknown) {
      const i = stateCursor++;
      if (!(i in state)) state[i] = initial;
      return [state[i], (next: unknown) => { state[i] = typeof next === "function" ? next(state[i]) : next; }];
    },
    useRef(initial: unknown) {
      const i = refCursor++;
      return refs[i] ?? (refs[i] = { current: initial });
    },
    useEffect(effect: () => void, deps: unknown[]) {
      const i = effectCursor++;
      if (!dependencies[i] || deps.some((value, j) => !Object.is(value, dependencies[i]?.[j]))) {
        dependencies[i] = deps;
        effects.push(effect);
      }
    },
    useMemo: (fn: () => unknown) => fn(),
  };
  const modules: Record<string, unknown> = {
    react, "@/lib/api": { enc: encodeURIComponent }, "@/lib/labels": labels, "@/lib/empty": empty,
    "@/lib/plain": plain, "@/lib/card-text": cardText, "@/lib/work-title": workTitle, "@/lib/format": format, "@/lib/merge-gate": merge, "@/lib/check-help": checkHelp,
    "@/lib/decision": decision, "@/lib/one-act-card": act, "@/lib/form-why": formWhy, "@/lib/note-page": notePage,
    "@/lib/route": route, "@/lib/setup": setup, "@/lib/feed-motion": feedMotion, "@/lib/run-text": runText,
    cn: { cn: (...values: unknown[]) => values.filter(Boolean).join(" ") },
    ...mocks,
  };
  const load = (path: string) => {
    const source = readFileSync(new URL(`../../ui/src/${path}`, import.meta.url), "utf8");
    const module = { exports: {} as Record<string, (props: object) => Node> };
    runInNewContext(transformSync(source, { loader: "tsx", format: "cjs", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
      module, exports: module.exports, jsx, Fragment: "Fragment", require: (name: string) => modules[name] ?? parts,
    });
    return module.exports;
  };
  if (file === "pages/projects.tsx") modules["@/pages/home"] = load("pages/home.tsx");
  const exports = load(file);
  return {
    render(props = {}) { stateCursor = refCursor = effectCursor = 0; return nodes(exports[component]!(props)); },
    flushEffects() { for (const effect of effects.splice(0)) effect(); },
  };
}

test("RV5: 프로젝트 상세의 저장소 붙이기는 머리와 설정 중 정확히 한 곳에 있다", () => {
  for (const [name, attention, agents, approvals, inStrip, allowed] of [
    ["담당이 쉬는 중", { items: [] }, [lead], [], true, true],
    ["담당이 멈춤", { items: [] }, [{ ...lead, holds: ["estop"] }], [], false, true],
    ["담당 없음", { items: [] }, [], [], false, true],
    ["대기열 읽는 중", undefined, [lead], [], false, true],
    ["결정 대기", { items: [{ projectId: project.id, kind: "decide", href: "#/approvals/1", title: "결정 카드", why: "검토해 주세요" }] }, [lead], [], false, true],
    ["승인 대기", { items: [] }, [lead], [{ id: "1", status: "open" }], false, true],
    ["관리 권한 없음", { items: [] }, [{ ...lead, holds: ["estop"] }], [], false, false],
  ] as const) {
    const creates: unknown[][] = [];
    const view = screen("pages/projects.tsx", "ProjectPage", {
      "@/hooks/use-api": { useApi: (path: string | null) => loaded(path === null ? undefined : path.startsWith("/api/deploy/") ? { targets: [] } : { project, agents, approvals, work: [], runs: [], members: [] }) },
      "@/hooks/use-directory": { useDir: () => ({ attention, people: [], projectOf: () => project, leadOf: () => undefined }) },
      "@/hooks/use-permit": { usePermit: () => ({ why: () => allowed ? null : "권한이 없어요" }) },
      "@/lib/store": { openCreate: (kind: string, options: { projectId: string }) => creates.push([kind, { ...options }]) },
      "@/pages/org": { holdText: () => "모두 멈춤" },
    }).render({ id: project.id });
    const strip = view.find((n) => n.type === "StatusStrip");
    const settings = view.find((n) => n.type === "Section" && n.props.title === "저장소");
    const attach = (n: Node | undefined) => nodes(n?.props.action).filter((a) => a.type === "Button" && text(a).includes("저장소 붙이기"));
    const fromStrip = attach(strip), fromSettings = attach(settings);
    assert.deepEqual([fromStrip.length, fromSettings.length], inStrip ? [1, 0] : [0, 1], name);
    const button = [...fromStrip, ...fromSettings][0]!;
    assert.equal(button.props.disabled, !allowed, name);
    if (allowed) {
      button.props.onClick();
      assert.deepEqual(creates, [["repo", { projectId: project.id }]], name);
    }
  }
});

test("RV3-m1: 프로젝트 목록 줄은 저장소 개수와 담당 상태를 함께 보여요", () => {
  const view = screen("pages/projects.tsx", "ProjectsPage", {
    "@/hooks/use-api": { useApi: () => loaded({ projects: [{ ...project, repos: [{}, {}] }] }) },
    "@/hooks/use-directory": { useDir: () => ({ leadOf: () => lead, moodOf: () => "sleeping", agents: [lead], ready: true }), MOOD_TEXT: { sleeping: "멈춰 있어요" } },
    "@/hooks/use-permit": { usePermit: () => ({ canCreate: () => false, whyCreate: () => null }) },
  }).render();
  const row = view.find((n) => n.type === "ListRow");
  assert.match(row?.props.meta, /저장소 2개.*담당 담당자 · 멈춰 있어요/);
});

test("RV3-B2·OD1·RV6: merge 거절은 머리와 칸에 함께 전달되고, 「판정 다시 읽기」의 해제는 새 응답이 온 뒤에요", async () => {
  const sha = "a".repeat(40);
  const events: (merge.GateRefusal | "reload" | null)[] = [];
  const gate: { data: merge.MergeGate; reload: () => void } = {
    data: {
      verdict: "PASS", blockers: [], reasons: [], explain: [], notes: [], recentMerges: [],
      branches: ["refs/heads/main"], targetRef: "refs/heads/main", gateHash: "gate-1",
      targetOid: sha, head: sha, base: sha, headTree: sha, resultTree: sha, changeId: "change", projectId: "p",
      policy: null, requiredScopes: [], evidence: appliedEvidence, checkedOut: null,
    },
    reload: () => events.push("reload"),
  };
  const error = Object.assign(new Error("GATE_CHANGED: 판정이 바뀌었어요"), { status: 409, code: "GATE_CHANGED" });
  const { render } = screen("components/merge-gate.tsx", "MergeGatePanel", {
    "@/lib/api": { post: async () => { throw error; } },
    "@/lib/store": { bumpChange: noop, withMergeRequest: mergeStore.withMergeRequest },
  });
  const props = { base: "/api/repos/r", gate, setTarget: noop, onRefusal: (r: merge.GateRefusal | null) => events.push(r === null ? null : { ...r }) };
  const mergeAction = (view: Node[]) => view.find((n) => n.type === "ActionButton" && n.props.busyLabel === "merge 중…")!;
  const action = mergeAction(render(props));
  assert.equal(action.props.disabled, false);
  await assert.rejects(action.props.onAct(action.props.freeze()), { status: 409, code: "GATE_CHANGED" });
  const refused = { hash: gate.data.gateHash, text: merge.refusalText(error.message) };
  assert.deepEqual(events, [refused, "reload"]);
  const held = render(props);
  assert.equal(merge.shownGate(gate.data, refused)?.verdict, "HOLD");
  assert.equal(mergeAction(held).props.disabled, true);
  const seen = gate.data;
  held.find((n) => n.type === "Button" && text(n) === "판정 다시 읽기")!.props.onClick();
  assert.deepEqual(events, [refused, "reload", { ...refused, until: seen }, "reload"]);
  // 새 응답 전: 칸과 머리(같은 거절 값) 모두 보류 그대로
  assert.equal(mergeAction(render(props)).props.disabled, true);
  assert.equal(merge.shownGate(gate.data, { ...refused, until: seen })?.verdict, "HOLD");
  // 새 응답이 오면(같은 해시라도) 둘 다 풀린다
  gate.data = { ...gate.data };
  assert.equal(mergeAction(render(props)).props.disabled, false);
  assert.equal(merge.shownGate(gate.data, { ...refused, until: seen })?.verdict, "PASS");
  gate.data = { ...gate.data, gateHash: "gate-2" };
  assert.equal(mergeAction(render(props)).props.disabled, false);
});

test("RV7: 칸이 다시 만들어져도(카드 읽기 오류 뒤 복구) 저장소 화면이 쥔 거절을 받아 같은 보류를 지킨다", () => {
  const sha = "b".repeat(40);
  const data: merge.MergeGate = {
    verdict: "PASS", blockers: [], reasons: [], explain: [], notes: [], recentMerges: [],
    branches: ["refs/heads/main"], targetRef: "refs/heads/main", gateHash: "gate-1",
    targetOid: sha, head: sha, base: sha, headTree: sha, resultTree: sha, changeId: "change", projectId: "p",
    policy: null, requiredScopes: [], evidence: appliedEvidence, checkedOut: null,
  };
  const gate = { data, reload: noop };
  // 새로 만든 칸 = 제 상태가 빈 칸
  const fresh = () => screen("components/merge-gate.tsx", "MergeGatePanel", { "@/lib/api": { post: async () => ({}) }, "@/lib/store": { bumpChange: noop } }).render;
  const mergeAction = (view: Node[]) => view.find((n) => n.type === "ActionButton" && n.props.busyLabel === "merge 중…")!;
  const base = { base: "/api/repos/r", gate, setTarget: noop, onRefusal: noop };
  const held: merge.GateRefusal = { hash: "gate-1", text: "판정이 바뀌었어요", until: data };
  // 부모 거절을 받지 않은 새 칸은 옛 통과를 다시 켠다 - 그래서 부모가 쥔다
  assert.equal(mergeAction(fresh()(base)).props.disabled, false);
  // 부모가 쥔 거절을 받은 새 칸: 다시 읽기 응답 전(같은 응답 객체)이면 보류
  assert.equal(mergeAction(fresh()({ ...base, refusal: held })).props.disabled, true);
  assert.equal(mergeAction(fresh()({ ...base, refusal: { hash: "gate-1", text: "판정이 바뀌었어요" } })).props.disabled, true);
  // 새 응답이 오면 풀린다
  gate.data = { ...data };
  assert.equal(mergeAction(fresh()({ ...base, refusal: held })).props.disabled, false);
});

test("FX 1: 방금 merge한 뒤에는 기다리고 같은 해시의 새 PASS가 오면 다시 merge할 수 있다", () => {
  const head = "a".repeat(40), base = "b".repeat(40), newOid = "c".repeat(40);
  const data: merge.MergeGate = {
    verdict: "PASS", blockers: [], reasons: [], explain: [], notes: [], recentMerges: [],
    branches: ["refs/heads/main"], targetRef: "refs/heads/main", gateHash: "same-verdict",
    targetOid: base, head, base, headTree: head, resultTree: head, changeId: "change", projectId: "p",
    policy: null, requiredScopes: [], evidence: appliedEvidence, checkedOut: null,
  };
  const gate = { data, error: null, refreshing: false, reload: noop };
  const { render } = screen("components/merge-gate.tsx", "MergeGatePanel", {
    "@/lib/store": { bumpChange: noop, useStore: () => null },
    "@/hooks/use-api": { useApi: () => loaded(undefined) },
  });
  const props = { base: "/api/repos/r", gate, setTarget: noop, settling: false };
  const action = (view: Node[]) => view.find((n) => n.type === "ActionButton" && n.props.busyLabel === "merge 중…")!;
  assert.equal(action(render(props)).props.disabled, false);
  action(render(props)).props.after({ targetRef: data.targetRef, gateHash: data.gateHash, oldOid: base, newOid, head, base });
  props.settling = true;
  assert.equal(action(render(props)).props.disabled, true, "방금 성공했으나 다시 읽기 전");

  props.settling = false;
  for (const afterMergedRead of [false, true]) {
    if (afterMergedRead) {
      gate.data = { ...data, verdict: "HOLD", gateHash: "after-merge", blockers: [{ code: "ALREADY_MERGED", message: "이미 합쳤어요" }],
        mergedRecord: { targetRef: data.targetRef, newOid, at: new Date().toISOString() } };
      assert.equal(action(render(props)).props.disabled, true);
    }
    gate.data = { ...data };
    const fresh = render(props);
    assert.equal(action(fresh).props.disabled, false, "같은 해시라도 새 PASS는 지금 판정이다");
    assert.doesNotMatch(text(fresh.find((n) => n.type === "section")), /합쳤어요|이 판정으로 merge를 마쳤어요/);
    assert.equal(fresh.some((n) => n.props.id === "repo-push"), false, "지난 성공으로 push를 열지 않는다");
  }
  gate.data = { ...data, evidence: { ...appliedEvidence, decision: { cardId: "card", answer: null, effective: false, pending: "approve" } } };
  assert.equal(action(render(props)).props.disabled, true, "접수만 된 승인으로는 PASS를 실행하지 않는다");
});

function home(dir: object) {
  return screen("pages/home.tsx", "HomePage", {
    "@/hooks/use-directory": {
      useDir: () => ({
        ready: true, agents: [lead], projects: [project], work: [], people: [], approvals: [], runs: [],
        projectOf: () => project, leadOf: () => lead, moodOf: () => "idle", actor: () => ({ kind: "system" }), ...dir,
      }),
      MOOD_TEXT: { idle: "쉬는 중" },
    },
    "@/hooks/use-permit": { usePermit: () => ({ why: () => null, whyCreate: () => null }) },
    "@/hooks/use-api": { useApi: () => loaded({ channels: [], runs: [], notifications: [] }) },
    "@/hooks/use-route": { useQueryState: () => ["all", noop] },
    "@/hooks/use-activity": { useActivity: () => knownActivity },
    "@/lib/store": { useStore: () => null },
  }).render();
}

test("FX 2: 다른 branch의 진행 표시는 숨기고 같은 저장소의 두 번째 merge는 막는다", async () => {
  const head = "a".repeat(40), base = "b".repeat(40);
  const main = "refs/heads/main", other = "refs/heads/other";
  const data: merge.MergeGate = {
    verdict: "PASS", blockers: [], reasons: [], explain: [], notes: [], recentMerges: [],
    branches: [main, other], targetRef: main, gateHash: "main-verdict",
    targetOid: base, head, base, headTree: head, resultTree: head, changeId: "change", projectId: project.id,
    policy: null, requiredScopes: [], evidence: appliedEvidence, checkedOut: null,
  };
  const q1 = loaded(data), q2 = loaded({ ...data, gateHash: "other-verdict", targetRef: other });
  const card = {
    available: true, latest: 1, versions: [{ version: 1, state: "APPLIED", applied: true, answer: "approve", fresh: true, identityVerified: true }],
    view: { head, base, tree: head, checks: { state: "PASS", reasons: [] }, ai: { state: "NO_FINDINGS", findings: [] }, checkedScope: [],
      policy: { source: "base", fingerprint: "policy" }, gaps: [], options: [], recommend: { answer: "approve", reason: "" } },
  };
  let complete!: (r: merge.MergeResult) => void;
  const pending = new Promise<merge.MergeResult>((resolve) => { complete = resolve; });
  const requests: unknown[] = [];
  const busyError = Object.assign(new Error(`MERGE_IN_PROGRESS: ${merge.MERGE_IN_PROGRESS_TEXT}`), { status: 409, code: "CONFLICT" });
  const api = { enc: encodeURIComponent, post: (_path: string, body: unknown) => {
    requests.push(body);
    return requests.length === 1 ? pending : Promise.reject(busyError);
  } };
  const sessionStore = {};
  const store = { ...mergeStore, sessionStore, bumpChange: noop, useStore: (s: typeof mergeStore.mergeRequests | typeof sessionStore) =>
    s === mergeStore.mergeRequests ? mergeStore.mergeRequests.get() : { person: { id: "owner", role: "owner" } } };
  const page = screen("pages/repo.tsx", "RepoPage", {
    "@/lib/api": api, "@/lib/store": store, "@/components/provenance": { externalOf: () => null },
    "@/lib/card-text": { reasonText: (v: string) => v },
    "@/hooks/use-directory": { useDir: () => ({ leadOf: () => null }) },
    "@/hooks/use-api": { useApi: (path: string | null) => path === null ? loaded(undefined) : path.includes("/merge-gate") ? path.includes("target=") ? q2 : q1
      : loaded(path.includes("/card") ? card : path.includes("/provenance") ? undefined : { project, members: [] }) },
  });
  const panel = screen("components/merge-gate.tsx", "MergeGatePanel", { "@/lib/api": api, "@/lib/store": store });
  const pageProps = { id: project.id, root: "repo", range: {} };
  const currentPage = () => page.render(pageProps);
  const gatePanel = () => currentPage().find((n) => n.type === "MergeGatePanel")!;
  const status = () => currentPage().find((n) => n.type === "StatusStrip")!;
  const button = () => panel.render(gatePanel().props).find((n) => n.type === "ActionButton" && n.props.confirmLabel === "merge")!;
  assert.equal(text(status().props.action), "merge 하기");
  const a = button();
  const running = a.props.onAct(a.props.freeze());
  try {
    assert.match(text(status()), /대상 branch에 변경을 합치고 있어요/);
    assert.equal(button().props.progressing, true);
    // #410: 내가 누른 merge 가 도는 동안에는 '이미 진행 중'(다른 요청을 기다리라는 말)이 아니라 내 merge 를 하고 있다고 말한다
    const mine = text(panel.render(gatePanel().props).find((n) => n.props["data-testid"] === "merge-off"));
    assert.equal(mine, merge.MERGING_TEXT);
    assert.doesNotMatch(mine, /이미/);
    q1.data = { ...data, gateHash: "main-new-verdict" };
    assert.doesNotMatch(text(status()), /대상 branch에 변경을 합치고 있어요/);
    assert.equal(button().props.progressing, false);
    // 같은 branch 라도 판정이 바뀌면 그 요청은 이 판정의 것이 아니다 - 기다리라는 말(RVK-8)
    assert.equal(text(panel.render(gatePanel().props).find((n) => n.props["data-testid"] === "merge-off")), merge.MERGE_IN_PROGRESS_TEXT);
    gatePanel().props.setTarget(other);
    assert.doesNotMatch(text(status()), /대상 branch에 변경을 합치고 있어요/);
    assert.equal(text(status().props.action), "merge 게이트 보기");
    const b = button();
    assert.equal(b.props.disabled, true);
    assert.match(text(panel.render(gatePanel().props).find((n) => n.props["data-testid"] === "merge-off")), /이미.*merge|merge.*진행 중/);
    await assert.rejects(b.props.onAct(b.props.freeze()), /merge/);
    assert.deepEqual(requests, [{ head, base, target: main, seenGateHash: data.gateHash }]);
  } finally {
    complete({ head, base, targetRef: main, gateHash: data.gateHash, oldOid: base, newOid: head, syncedWorktree: null, mergedTree: head });
    await running;
  }
  assert.equal(button().props.disabled, false);
  assert.equal(text(status().props.action), "merge 하기");
  const retry = button();
  await assert.rejects(retry.props.onAct(retry.props.freeze()), { status: 409, message: merge.MERGE_IN_PROGRESS_TEXT });
  assert.equal(button().props.disabled, false, "다른 요청이 처리 중이라는 거절은 현재 판정을 무효로 보지 않는다");
  assert.equal(mergeStore.mergeRequests.get().size, 0, "서버가 거절한 뒤에도 요청을 놓는다");
});

test("OD4·RV3-B5: 오래된 대기열이면 결정 숫자와 적용 대기 보조 글을 함께 숨겨요", () => {
  const attention = { items: [{ kind: "apply", projectId: project.id, href: "#/approvals/a", title: "카드", why: "답 접수" }], summary: { running: 0 } };
  const view = (attentionStale: boolean) => home({ attention, attentionStale });
  const chip = (nodes: Node[]) => nodes.find(n => n.props["data-feed"] === "decide")!;
  const hint = (view: Node[]) => nodes(view.find(n => n.type === "ListGroup" && n.props.title === "결정")?.props.action).find(n => n.type === "StateBadge" && n.props.k === "answered")?.props.text;
  assert.equal(chipValue(chip(view(false))), 1);
  assert.equal(hint(view(false)), "적용 대기 1");
  assert.equal(chipValue(chip(view(true))), null);
  assert.equal(hint(view(true)), undefined);
});

test("RV3-M3: 모니터링 세부 목록을 기다리거나 못 읽어도 아는 수와 모두 보기 길이 남아요", () => {
  for (const [count, monitoringError] of [[4, null], [0, null], [4, new Error("읽기 실패")], [undefined, new Error("읽기 실패")]] as const) {
    let retries = 0;
    const workCounts = count === undefined ? undefined : { open: 4, blocked: 0, monitoring: count };
    const view = home({ workCounts, monitoringError, reloadMonitoring: () => { retries++; } });
    const group = view.find((n) => n.type === "ListGroup" && n.props.title === "모니터링이 만든 이슈");
    assert.ok(group);
    assert.equal(group.props.count, count);
    assert.equal(group.props.action.props.href, "#/work?monitoring=1");
    assert.equal(text(group.props.action), "모두 보기");
    if (monitoringError) {
      nodes(group.props.empty).find((n) => n.type === "button")!.props.onClick();
      assert.equal(retries, 1);
    } else {
      assert.ok(nodes(group.props.empty).some((n) => n.type === "ListSkeleton"));
    }
  }
});

test("RV5: 명령 찾기의 배포 항목에는 활성 상태이고 결정 권한이 있는 프로젝트만 있어요", () => {
  const active = Array.from({ length: 6 }, (_, i) => ({ ...project, id: `active/${i}` }));
  const archived = { ...project, id: "archived", archived: true };
  const viewer = { ...project, id: "viewer" };
  const projects = [...active, archived, viewer];
  const go: string[] = [];
  const store = { useStore: () => ({ person: { id: "person", role: "approver" } }), setPalette: noop };
  const view = (myRoles: Record<string, string>) => screen("components/command-palette.tsx", "CommandPalette", {
    "@/components/app-sidebar": { NAV: [] }, "@/lib/store": store,
    "@/hooks/use-directory": { useDir: () => ({ projects, myRoles, agents: [], approvals: [], work: [] }) },
    "@/hooks/use-permit": permitMock(store, { useDir: () => ({ projects, myRoles }) }),
    "@/hooks/use-route": { go: (href: string) => go.push(href) },
  }).render().find((n) => n.type === "CommandGroup" && n.props.heading === "배포");
  const group = view({ ...Object.fromEntries([...active, archived].map((p) => [p.id, "approver"])), [viewer.id]: "viewer" });
  assert.ok(group);
  const options = nodes(group.children).filter((n) => n.type === "CommandItem");
  assert.deepEqual(options.map((n) => n.props.key), active.map((p) => `deploy-${p.id}`));
  options[0]!.props.onSelect();
  assert.deepEqual(go, ["#/projects/active%2F0?deploy=1"]);
  assert.equal(view({ [viewer.id]: "viewer" }), undefined);
});

test("RV5: 같은 이름으로 가려진 변경 두 줄은 각각 열리고 패치를 요청하지 않아요", async () => {
  const file = { path: "hidden.txt", kind: "modified", binary: false, hidden: true, added: 1, deleted: 0 };
  const calls: string[] = [];
  const { render, flushEffects } = screen("components/repo-changes.tsx", "RepoChanges", {
    "@/lib/api": { get: async (url: string) => { calls.push(url); return { files: [file, file], totals: { files: 2, added: 2, deleted: 0 } }; } },
  });
  const props = { base: "/api/repos/r", head: "a".repeat(40), from: "b".repeat(40) };
  render(props);
  flushEffects();
  await new Promise<void>((resolve) => setImmediate(resolve));
  const rows = () => render(props).filter((n) => n.type === "button" && "aria-expanded" in n.props);
  const open = () => rows().map((n) => n.props["aria-expanded"]);
  assert.deepEqual(open(), [false, false]);
  rows()[0]!.props.onClick();
  assert.deepEqual(open(), [true, false]);
  rows()[1]!.props.onClick();
  assert.deepEqual(open(), [true, true]);
  rows()[0]!.props.onClick();
  assert.deepEqual(open(), [false, true]);
  const keys = render(props).filter((n) => n.type === "div" && n.props.key !== undefined).map((n) => n.props.key);
  assert.equal(new Set(keys).size, 2);
  assert.deepEqual(calls, [`/api/repos/r/changes?base=${props.from}&head=${props.head}`]);
});
