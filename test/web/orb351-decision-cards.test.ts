// ORB-351: 실제 화면 소스를 그려 링크·자동 발급·실패 시 복구·낡은 승인 차단을 확인한다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import { cardAnswers, cardText } from "../helpers/card-answers-mock.ts";
import * as act from "../../ui/src/lib/one-act-card.ts";
import { recommendLine } from "../../ui/src/lib/labels.ts";
import * as decision from "../../ui/src/lib/decision.ts";
import * as mergeGate from "../../ui/src/lib/merge-gate.ts";
import * as checkHelp from "../../ui/src/lib/check-help.ts";
import * as setup from "../../ui/src/lib/setup.ts";
import * as format from "../../ui/src/lib/format.ts";
import * as formWhy from "../../ui/src/lib/form-why.ts";
import * as plain from "../../ui/src/lib/plain.ts";
import * as runText from "../../ui/src/lib/run-text.ts";
import { STATE } from "../../ui/src/lib/labels.ts";
import type { CardState, CardVersion } from "../../ui/src/lib/types.ts";

type Node = { type: unknown; props: Record<string, any>; children: unknown[] };
const jsx = (type: unknown, props: Node["props"] | null, ...children: unknown[]): Node => ({ type, props: props ?? {}, children });
const names = new Proxy({}, { get: (_t, k) => k === "__esModule" ? false : String(k) });
const read = (p: string) => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8");
const H = (c: string) => c.repeat(40);
const repoHref = "#/projects/project/repos/root";
const range = { head: H("b"), base: H("a") };
const version: CardVersion = { version: 1, state: "OPEN", answer: null, answeredBy: null, identityVerified: false, applied: false, fresh: true, staleReason: null, expiredReason: null, issuedViewHash: "before-review" };
const card = (): CardState => ({
  available: true, cardId: "card-1", latest: 1, viewHash: "after-review", versions: [{ ...version }],
  view: { question: "합칠까요?", ...range, tree: H("c"), policy: { source: "base", fingerprint: "p" },
    checks: { state: "PASS", label: "통과", receiptId: null, counts: null, reasons: [] }, ai: { state: "NO_FINDINGS", label: "지적 없음", total: 0, requiredOpen: 0, reason: null, findings: [] },
    checkedScope: [], gaps: [], options: [{ answer: "approve", label: "승인", effect: "적용해야 해요" }], recommend: { answer: "approve", reason: "근거가 모였어요" } },
});
const nodes = (n: unknown): Node[] => Array.isArray(n) ? n.flatMap(nodes) : n !== null && typeof n === "object" && "children" in n ? [n as Node, ...nodes((n as Node).children)] : [];
const textOf = (n: unknown): string => Array.isArray(n) ? n.map(textOf).join("") : n !== null && typeof n === "object" && "children" in n ? textOf((n as Node).children) : typeof n === "string" || typeof n === "number" ? String(n) : "";
const choices = (n: unknown) => nodes(n).find(x => x.type === "DecidePanel")?.props;
const buttons = (n: unknown) => nodes(n).filter((x) => x.type === "ActionButton");

/** 프레임워크 대신 훅 저장소와 효과 실행만 대역. 화면·카드 답 부품·판정 함수는 실제 코드다. */
function screen(file: string, extra: Record<string, unknown> = {}) {
  const slots: any[] = [];
  let cursor = 0;
  const effects: (() => void)[] = [];
  const slot = (initial: unknown) => { const i = cursor++; if (!(i in slots)) slots[i] = initial; return i; };
  const module = { exports: {} as Record<string, any> };
  const src = read(file) + (file === "pages/work.tsx" ? "\nexport { DelegateRunRow };" : "");
  runInNewContext(transformSync(src, { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
    module, exports: module.exports, jsx, Fragment: "Fragment",
    require(n: string) {
      if (n in extra) return extra[n];
      if (n === "react") return {
        useRef: (v: unknown) => slots[slot({ current: v })],
        useState: (v: unknown) => { const i = slot(v); return [slots[i], (next: unknown) => { slots[i] = typeof next === "function" ? next(slots[i]) : next; }]; },
        useEffect: (f: () => void, deps: unknown[]) => { const i = slot(undefined); if (!slots[i] || deps.some((v, k) => v !== slots[i][k])) { slots[i] = deps; effects.push(f); } },
      };
      if (n === "cn") return { cn: (...v: unknown[]) => v.filter(Boolean).join(" ") };
      if (n === "@/lib/decision") return decision;
      if (n === "@/lib/one-act-card") return act;
      if (n === "@/lib/card-text") return cardText;
      if (n === "@/lib/merge-gate") return mergeGate;
      if (n === "@/lib/check-help") return checkHelp;
      if (n === "@/lib/setup") return setup;
      if (n === "@/lib/plain") return plain;
      if (n === "@/lib/run-text") return runText;
      if (n === "@/lib/format") return format;
      if (n === "@/lib/form-why") return formWhy;
      if (n === "@/components/provenance") return { ...names, externalOf: () => null };
      if (n === "@/components/card-answers") return cardAnswers(jsx);
      if (n === "@/hooks/use-directory") return { useDir: () => ({ leadOf: () => null }) };
      if (n === "@/lib/store") return { bumpChange() {}, toast() {}, sessionStore: {}, useStore: () => ({ person: { role: "owner" } }) };
      if (n === "@/lib/api") return { enc: encodeURIComponent, post: async () => ({}) };
      if (n === "@/lib/labels") return { recommendLine, ANSWER: {}, STATE: {} };
      return names;
    },
  });
  return {
    render(name: string, props = {}) { cursor = 0; return module.exports[name](props) as Node; },
    effects() { for (const f of effects.splice(0)) f(); },
  };
}

function repo(o: { fail?: boolean; role?: string; c?: CardState; gate?: mergeGate.MergeGate; rangeProblem?: string; issue?: () => Promise<unknown> } = {}) {
  let current = o.c ?? card();
  let currentGate = o.gate;
  let cardRefreshing = false;
  const requests: { path: string; body: any }[] = [];
  const gatePaths: string[] = [];
  let reloads = 0;
  const mergeRequests = new Map<string, mergeGate.SeenGate>();
  const sessionStore = {};
  const view = screen("pages/repo.tsx", {
    "@/hooks/use-api": { useApi: (path: string | null) => {
      if (path?.includes("/merge-gate")) gatePaths.push(path);
      return { error: null, refreshing: path?.includes("/card") && cardRefreshing, reload() { reloads++; }, data: path === null ? undefined : path.includes("/card") ? current : path.includes("/provenance") ? null : path.includes("/merge-gate") ? currentGate : { project: { id: "project", name: "프로젝트", repos: [] }, members: [] } };
    } },
    "@/lib/api": { enc: encodeURIComponent, post: async (path: string, body: unknown) => { requests.push({ path, body }); if (o.fail) throw new Error("발급 실패"); return o.issue ? o.issue() : { kind: "issued", version: 2 }; } },
    "@/lib/store": { bumpChange() {}, toast() {}, sessionStore, mergeRequests,
      useStore: (store: unknown) => store === mergeRequests ? mergeRequests : { person: { role: o.role ?? "owner" } } },
  });
  return { ...view, requests, gatePaths, reloads: () => reloads, setCard: (c: CardState, refreshing = false) => { current = c; cardRefreshing = refreshing; }, setGate: (next: mergeGate.MergeGate | undefined) => { currentGate = next; }, render: (requested: decision.RepoRange = range) => view.render("RepoPage", { id: "project", root: "root", range: requested, rangeProblem: o.rangeProblem ?? null }) };
}

test("RVD-1 현재 범위에 카드가 없어도 게이트가 인정한 적용 승인만 두 merge 행동을 열어요", () => {
  const current = { ...card(), latest: 0, versions: [] };
  const gate: mergeGate.MergeGate = {
    verdict: "PASS", blockers: [], reasons: [], explain: [], notes: [], gateHash: "rebased", projectId: "project",
    targetRef: "refs/heads/main", targetOid: range.base, ...range, headTree: H("c"), resultTree: H("c"), changeId: "new",
    policy: null, requiredScopes: [], branches: ["refs/heads/main"], checkedOut: null, recentMerges: [],
    evidence: { check: { state: "PASS", label: "통과", receiptId: null }, ai: { state: "NO_FINDINGS", label: "", reviewId: null, reason: null },
      openFindings: [], humanReviews: [], decision: { cardId: "new", answer: null, effective: true } },
  };
  const panel = screen("components/merge-gate.tsx");
  const actions = (c: CardState, g: mergeGate.MergeGate) => {
    const tree = nodes(repo({ c, gate: g }).render());
    const top = tree.find((n) => n.type === "StatusStrip")!.props.action;
    const bottom = buttons(panel.render("MergeGatePanel", tree.find((n) => n.type === "MergeGatePanel")!.props)).find((n) => n.props.confirmLabel === "merge")!;
    return [textOf(top) === "merge 하기" && top.props.disabled !== true, bottom.props.disabled === false];
  };
  assert.deepEqual(actions(current, gate), [true, true]);
  const applied: CardState = { ...current, latest: 1, versions: [{ ...version, state: "APPLIED", answer: "approve", identityVerified: true, applied: true }] };
  assert.deepEqual(actions(applied, { ...gate, verdict: "HOLD" }), [false, false]);
  assert.deepEqual(actions(applied, { ...gate, evidence: null }), [false, false]);
  assert.deepEqual(actions(applied, { ...gate, evidence: { ...gate.evidence!, decision: { cardId: "new", answer: null, effective: false, pending: "approve" } } }), [false, false]);
});

test("RVE-1 merge 행동과 확인값은 화면의 head·base·tree와 현재 판정에만 묶여요", async () => {
  const oldCard = card();
  const nextCard = { ...oldCard, view: { ...oldCard.view!, head: H("d"), tree: H("e") } };
  const gate: mergeGate.MergeGate = {
    verdict: "PASS", blockers: [], reasons: [], explain: [], notes: [], gateHash: "old-verdict", projectId: "project",
    targetRef: "refs/heads/main", targetOid: range.base, ...range, headTree: H("c"), resultTree: H("c"), changeId: "old",
    policy: null, requiredScopes: [], branches: ["refs/heads/main"], checkedOut: null, recentMerges: [],
    evidence: { check: { state: "PASS", label: "", receiptId: null }, ai: { state: "NO_FINDINGS", label: "", reviewId: null, reason: null },
      openFindings: [], humanReviews: [], decision: { cardId: "old", answer: null, effective: true } },
  };
  const view = repo({ c: oldCard, gate });
  const panel = screen("components/merge-gate.tsx");
  const paint = () => {
    const tree = nodes(view.render({}));
    const top = tree.find((n) => n.type === "StatusStrip")!;
    const lower = panel.render("MergeGatePanel", tree.find((n) => n.type === "MergeGatePanel")!.props);
    const action = buttons(lower).find((n) => n.props.confirmLabel === "merge");
    return { top, lower, action, enabled: [textOf(top.props.action) === "merge 하기" && top.props.action.props.disabled !== true, action?.props.disabled === false] };
  };
  const old = paint();
  assert.deepEqual(old.enabled, [true, true]);
  const frozen = old.action!.props.freeze();
  view.setCard(nextCard);
  assert.deepEqual(paint().enabled, [false, false], "B 옆에 A의 PASS를 그렸어요");
  assert.equal(view.gatePaths.at(-1), `/api/projects/project/repos/root/merge-gate?head=${nextCard.view.head}&base=${nextCard.view.base}`);
  const next = { ...gate, head: nextCard.view.head, headTree: nextCard.view.tree, gateHash: "new-verdict" };
  for (const mismatched of [undefined, { ...next, head: gate.head }, { ...next, base: H("f") }, { ...next, headTree: gate.headTree }, { ...next, gateHash: "" }]) {
    view.setGate(mismatched);
    const held = paint();
    assert.deepEqual(held.enabled, [false, false]);
    assert.match(textOf([held.top, held.lower]), /다시 읽|읽고 있어요/);
  }
  view.setGate(next);
  view.setCard(nextCard, true);
  assert.deepEqual(paint().enabled, [false, true]);
  assert.equal(paint().action!.props.changed(frozen), true);
  view.setCard(nextCard);
  const fresh = paint();
  assert.deepEqual(fresh.enabled, [true, true]);
  assert.equal(fresh.action!.props.changed(frozen), true);
  await assert.rejects(fresh.action!.props.onAct(frozen), /판정/);
  assert.deepEqual(view.requests, []);
  const nextSeen = fresh.action!.props.freeze();
  assert.deepEqual(nextSeen, { head: next.head, base: next.base, target: next.targetRef, gateHash: next.gateHash });
  view.setGate({ ...next, gateHash: "new-evidence" });
  assert.equal(paint().action!.props.changed(nextSeen), true);
});

test("RVF 확정 보류: 대상 branch가 없으면 tree를 못 읽어도 이유와 다른 branch 선택을 보여요", () => {
  const targetRef = "refs/heads/deleted";
  const reason = `대상 branch 를 찾지 못했어요: ${targetRef}`;
  const gate: mergeGate.MergeGate = {
    verdict: "HOLD", blockers: [{ code: "NO_TARGET", message: reason }], reasons: [], explain: [{ code: "NO_TARGET", text: reason }],
    notes: [], gateHash: "no-target", projectId: "project", targetRef, targetOid: null, ...range, headTree: null, resultTree: null,
    changeId: null, policy: null, requiredScopes: [], evidence: null, checkedOut: null, branches: ["refs/heads/main"], recentMerges: [],
  };
  const view = repo({ gate });
  const panel = screen("components/merge-gate.tsx");
  const paint = () => {
    const tree = nodes(view.render({}));
    const top = tree.find((node) => node.type === "StatusStrip")!;
    const lower = panel.render("MergeGatePanel", tree.find((node) => node.type === "MergeGatePanel")!.props);
    return { top, lower, lowerNodes: nodes(lower) };
  };
  const { top, lower, lowerNodes } = paint();
  assert.ok(textOf(lower).includes(reason));
  assert.doesNotMatch(textOf([top, lower]), /판정을 다시 읽고 있어요/);
  assert.ok(lowerNodes.some((n) => n.type === "StateBadge" && n.props.k === "HOLD"));
  assert.ok(lowerNodes.some((n) => n.type === "NativeSelectOption" && n.props.value === "refs/heads/main"));
  assert.notEqual(textOf(top.props.action), "merge 하기");
  assert.equal(buttons(lower).some((n) => n.props.confirmLabel === "merge" && n.props.disabled !== true), false);

  const staleReason = "이전 head의 카드가 만료됐어요";
  view.setGate({ ...gate, head: H("d"), headTree: H("e"), blockers: [], explain: [{ code: "STALE", text: staleReason }] });
  const stale = paint();
  assert.ok(!textOf(stale.lower).includes(staleReason));
  assert.match(textOf(stale.lower), /판정을 다시 읽고 있어요/);
});

test("ORB-124: new AI review evidence uses warning or info and is hidden during refresh", () => {
  const view = repo();
  const reviewRow = () => nodes(view.render()).find((n) => n.type === "ListRow" && n.props.title === "AI 리뷰")!;
  const header = nodes(view.render()).find((n) => n.type === "PageHeader")!;
  const review = buttons(header.props.actions).find((n) => n.props.busyLabel === "AI 리뷰 중…")!;
  review.props.after({ outcome: "review" });
  assert.equal(reviewRow().props.badges, undefined);
  assert.match(reviewRow().props.meta, /다시 읽고 있어요/);
  for (const [state, tone] of [["FINDINGS", "warn"], ["UNKNOWN", "warn"], ["NO_FINDINGS", "info"]] as const) {
    const snapshot = card();
    snapshot.view!.ai.state = state;
    view.setCard(snapshot);
    const badge = reviewRow().props.badges;
    assert.equal(badge.type, "StateBadge");
    assert.equal(badge.props.k, state);
    assert.equal(STATE[badge.props.k]?.tone, tone);
  }
  assert.match(STATE.NO_FINDINGS!.text, /승인 아님/);
});

test("ORB-351 승인 첫 줄: merge 결정·적용 대기만 세고 결정 탭으로 연결한다", () => {
  const items = [
    { kind: "decide", href: `${repoHref}?head=b&base=a` },
    { kind: "apply", href: `${repoHref}?head=d&base=a` },
    { kind: "decide", href: "#/approvals/approval-1" },
    { kind: "gap", href: repoHref },
  ];
  const view = screen("pages/approvals.tsx", {
    "@/hooks/use-directory": { useDir: () => ({ attention: { items } }) },
    "@/hooks/use-api": { useApi: () => ({ data: { approvals: [] }, error: null }) },
  });
  const tree = view.render("ApprovalsPage");
  const link = nodes(tree).find((n) => n.type === "a" && n.props.href === "#/?feed=decide");
  assert.ok(link, "승인 화면에서 결정 탭으로 갈 수 없다");
  assert.equal(textOf(link), "홈의 결정 보기"); assert.match(textOf(tree), /merge 결정 2건은 저장소 화면에서 답해요/);
});

test("ORB-351 맡기기 기록: 결정 카드 id 자체가 그 후보 head·base로 열리는 링크다", () => {
  const view = screen("pages/work.tsx");
  const tree = view.render("DelegateRunRow", { r: { id: "run-1", status: "succeeded", outcome: null, refs: { commit: range.head, base: range.base, repoRoot: "root", cardIds: ["card-1"] } }, w: { projectId: "project" }, reload() {} });
  const link = nodes(tree).find((n) => n.type === "a" && textOf(n) === "바뀐 내용 보고 결정하기");
  assert.ok(link, "결정 카드 id 를 눌러도 카드를 열 수 없다");
  assert.equal(link.props.href, `${repoHref}?head=${range.head}&base=${range.base}`);
  assert.ok(nodes(tree).some((n) => n.type === "IdChip" && n.props.id === "card-1"));
  assert.equal(nodes(link).some((n) => n.type === "IdChip"), false, "복사 버튼이 카드 링크 클릭을 가로챈다");
});

test("ORB-351 AI 리뷰 뒤: 화면을 열면 같은 범위의 card issue를 한 번만 호출하고 새 카드에서 답을 다시 받는다", async () => {
  const view = repo();
  const old = view.render();
  assert.match(choices(old)?.disabledReason, /바뀌/);
  view.effects();
  await Promise.resolve();
  assert.equal(view.requests.length, 1);
  assert.equal(view.requests[0]?.path, "/api/projects/project/repos/root/card/issue");
  assert.equal(JSON.stringify(view.requests[0]?.body), JSON.stringify({ renew: false, ...range }), "다른 탭의 같은 근거 새 버전을 강제로 대체하면 안 된다");
  assert.ok(view.reloads() > 0, "새 버전을 다시 읽지 않았다");
  view.render(); view.effects();
  assert.equal(view.requests.length, 1, "같은 낡은 응답으로 발급을 반복했다");
  const fresh = card();
  fresh.latest = 2;
  fresh.versions = [{ ...version }, { ...version, version: 2, issuedViewHash: fresh.viewHash ?? null }];
  view.setCard(fresh);
  const updated = view.render();
  const freshChoices = choices(updated)!;
  assert.equal(freshChoices.disabledReason, null);
  assert.equal(freshChoices.applyOnly.disabledReason, null);
  assert.equal(freshChoices.viewHash, fresh.viewHash);
  assert.match(freshChoices.key, /:card-1:2$/);
  assert.equal(fresh.versions[1]?.answer, null);
  assert.ok(view.requests.every((r) => r.path.endsWith("/issue")), "자동으로 답하거나 적용했다");
});

test("ORB-351 자동 발급 실패: 꺼진 승인 곁에 이유와 수동 새 카드 받기가 있고 반복 발급하지 않는다", async () => {
  const view = repo({ fail: true });
  view.render(); view.effects();
  await Promise.resolve();
  const tree = view.render(); view.effects();
  const recovery = nodes(tree).find((n) => n.props["data-testid"] === "card-answer-recovery");
  assert.ok(recovery, "승인 버튼 곁에 복구 안내가 없다");
  assert.match(nodes(recovery).find((n) => n.type === "Why")?.props.why ?? "", /새 카드.*자동.*못/);
  assert.match(textOf(recovery), /새 카드 받기/);
  assert.match(choices(tree)?.disabledReason, /바뀌/);
  assert.equal(view.requests.length, 1);
  const retry = buttons(recovery).find((n) => textOf(n) === "새 카드 받기");
  assert.equal(retry?.props.disabled, false);
});

test("ORB-351 열린 확인창: v1을 보고 열었어도 리뷰 뒤와 v2 발급 뒤에는 그 답을 보낼 수 없다", async () => {
  const initial = card();
  initial.viewHash = version.issuedViewHash!;
  const view = repo({ c: initial });
  const first = choices(view.render())!;
  const frozen = { seenViewHash: first.viewHash };
  const receive = first.applyOnly.action.receive;
  assert.match(first.key, /:card-1:1$/);
  assert.equal(frozen.seenViewHash, "before-review");
  view.setCard(card());
  assert.match(choices(view.render())?.disabledReason, /바뀌/);
  assert.equal((await receive(frozen)).status, "stale");
  view.effects();
  await Promise.resolve();
  const fresh = card();
  fresh.latest = 2;
  fresh.versions = [{ ...version, version: 2, issuedViewHash: fresh.viewHash! }];
  view.setCard(fresh);
  const next = choices(view.render())!;
  assert.equal((await receive(frozen)).status, "stale", "새 카드를 안 본 채 v1 확인창에서 승인할 수 있다");
  assert.match(next.key, /:card-1:2$/);
  assert.notEqual(next.viewHash, frozen.seenViewHash);
  assert.ok(view.requests.every(r => r.path.endsWith("/issue")));
});

test("ORB-351 연속 근거 변경: 먼저 시작한 발급 응답이 늦게 와도 다음 발급 중 수동 버튼을 켜지 않는다", async () => {
  const finish: (() => void)[] = [];
  const view = repo({ issue: () => new Promise<void>((resolve) => finish.push(resolve)) });
  view.render(); view.effects();
  const newer = card();
  newer.viewHash = "after-check";
  view.setCard(newer);
  view.render(); view.effects();
  assert.equal(view.requests.length, 2);
  finish[0]!();
  await new Promise((resolve) => setImmediate(resolve));
  const recovery = nodes(view.render()).find((n) => n.props["data-testid"] === "card-answer-recovery");
  assert.equal(buttons(recovery).find((n) => textOf(n) === "새 카드 받기")?.props.disabled, true, "이전 근거의 늦은 응답이 다음 발급의 대기 상태를 지웠다");
  finish[1]!();
  await new Promise((resolve) => setImmediate(resolve));
});

test("ORB-429 확인 중에는 기존 창을 유지하고 변경을 알아도 그 창에서 자동 발급하지 않아요", async () => {
  const initial = card();
  initial.viewHash = version.issuedViewHash!;
  const view = repo({ c: initial });
  const original = choices(view.render())!;
  original.onStateChange({ status: "confirming", changed: false, completed: [] });
  view.setCard(card());
  const changed = choices(view.render())!;
  view.effects();
  await Promise.resolve();
  assert.equal(changed.key, original.key);
  assert.notEqual(changed.viewHash, original.viewHash);
  assert.deepEqual(view.requests, []);

  const next = card();
  next.latest = 2;
  next.versions = [{ ...version, version: 2, issuedViewHash: next.viewHash! }];
  view.setCard(next);
  const stillOpen = choices(view.render())!;
  assert.equal(stillOpen.key, original.key);
  assert.notEqual(stillOpen.confirmationId, original.confirmationId);
  stillOpen.onStateChange({ status: "ready", completed: [] });
  assert.notEqual(choices(view.render())?.key, original.key);
});

test("RF1 N1: 기본 범위가 빈 변경으로 바뀌어도 직전 merge 결과와 다시 읽을 자리가 남아요", () => {
  const initial = card();
  const view = repo({ c: initial });
  const original = choices(view.render({}))!;
  original.onStateChange({ status: "sending", step: "execute", completed: ["receive", "apply"] });
  view.setCard({ ...initial, cardId: "empty", latest: 0, versions: [],
    view: { ...initial.view!, base: initial.view!.head }, viewHash: "empty-view" });
  const during = choices(view.render({}))!;
  assert.equal(during.key, original.key);
  assert.equal(during.hideReady, true);
  original.onStateChange({ status: "unreadable", completed: ["receive", "apply"], feedback: { text: "결과를 확인하지 못했어요." } });
  assert.equal(choices(view.render({}))?.key, original.key);
  original.onStateChange({ status: "done", completed: ["receive", "apply", "execute"] });
  assert.equal(choices(view.render({}))?.key, original.key);
  assert.equal(original.primary.done.title, "main 에 merge 했어요.");
  assert.equal(choices(view.render())?.key === original.key, false);
  view.setCard({ ...initial, cardId: "other", latest: 0, versions: [], view: { ...initial.view!, head: H("e"), base: H("e") } });
  assert.equal(choices(view.render({})), undefined);
});

test("ORB-429 검사 범위가 채워져도 같은 커밋의 변경 범위로 보지 않아요", () => {
  const initial = card();
  const view = repo({ c: initial });
  const before = choices(view.render())!.confirmationEvidence;
  view.setCard({ ...initial, view: { ...initial.view!, checkedScope: ["test"] } });
  const after = choices(view.render())!.confirmationEvidence;
  assert.equal(after.scope, before.scope);
  assert.notEqual(after.checks, before.checks);
});

test("ORB-351 자동 발급 제한: viewer·카드 없음·확인 불가·접수·적용·빈 변경·잘못된 범위는 자동 발급하지 않는다", () => {
  const cases: Parameters<typeof repo>[0][] = [{ role: "viewer" }, { rangeProblem: "주소 범위를 읽지 못했어요" }];
  for (const change of [
    { versions: [], latest: 0 }, { available: false },
    { versions: [{ ...version, issuedViewHash: null }] },
    { versions: [{ ...version, fresh: false, staleReason: "STALE_UNKNOWN" }] },
    { versions: [{ ...version, state: "ANSWERED", answer: "approve" }] },
    { versions: [{ ...version, state: "APPLIED", applied: true, answer: "approve", identityVerified: true }] },
    { view: { ...card().view!, base: range.head } },
  ]) cases.push({ c: { ...card(), ...change } });
  for (const c of cases) {
    const view = repo(c);
    view.render(); view.effects();
    assert.equal(view.requests.length, 0, JSON.stringify(c));
  }
});

test("승인 첫 줄(리뷰 3차): 수를 아직 모르면 수 없이 길만 보이고, 0건일 때만 숨긴다", () => {
  const draw = (attention: unknown) => screen("pages/approvals.tsx", {
    "@/hooks/use-directory": { useDir: () => ({ attention }) },
    "@/hooks/use-api": { useApi: () => ({ data: { approvals: [] }, error: null }) },
  }).render("ApprovalsPage");
  const unknown = draw(undefined); // 읽는 중·못 읽음
  assert.match(textOf(unknown), /merge 결정은 저장소 화면에서 답해요/);
  assert.doesNotMatch(textOf(unknown), /merge 결정 \d+건/, "모르는 수를 지어 냈다");
  assert.ok(nodes(unknown).some((n) => n.type === "a" && n.props.href === "#/?feed=decide"), "수를 모를 때 결정 탭으로 가는 길이 없다");
  const none = draw({ items: [{ kind: "decide", href: "#/approvals/approval-1" }] });
  assert.doesNotMatch(textOf(none), /저장소 화면에서 답해요/, "merge 결정이 0건인데 안내가 남았다");
});
