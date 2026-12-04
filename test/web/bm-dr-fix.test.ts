// 리뷰 고침 fix1-FA - 저장소 결정 화면을 진짜 소스로 그려 상태 줄·AI 리뷰 줄·머리 글·실패 화면을 고정한다.
// 모름(오래됨·실패·미실행)을 0건으로, 접수를 효력으로, 못 읽음을 "아직 안 받음"으로 보이지 않는다(fail-closed).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import * as act from "../../ui/src/lib/one-act-card.ts";
import { recommendLine } from "../../ui/src/lib/labels.ts";
import * as decision from "../../ui/src/lib/decision.ts";
import * as mergeGate from "../../ui/src/lib/merge-gate.ts";
import * as checkHelp from "../../ui/src/lib/check-help.ts";
import * as plain from "../../ui/src/lib/plain.ts";
import * as permissions from "../../ui/src/lib/permissions.ts";
import { collapseWorkTitle } from "../../ui/src/lib/work-title.ts";
import { createOneAct } from "../../ui/src/lib/one-act.ts";
import { STALE_OWN_ANSWER_TEXT } from "../../src/merge/gate.ts";
import { mergeNow } from "../../src/merge/merge.ts";
import { runCheck } from "../../src/runner/check.ts";
import { runReview } from "../../src/runner/review.ts";
import { answerGitCard, applyGitCard, cardState, issueGitCard } from "../../src/web/gitcards.ts";
import { cardAnswers, cardText } from "../helpers/card-answers-mock.ts";
import { activityRender } from "../helpers/activity-render.ts";
import { renderPanel } from "../helpers/merge-gate-render.ts";
import { decide, gateOf, mergeWorld, oidOf, web } from "../merge/helpers.ts";
import { commit } from "../runner/helpers.ts";
import { cleanup } from "./helpers.ts";

after(cleanup);

const ui = (p: string) => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const flat = (n: any): any[] => (Array.isArray(n) ? n.flatMap(flat) : n === null || typeof n !== "object" ? [] : [n, ...(n.children ?? []).flatMap(flat)]);
const textOf = (n: any): string => (Array.isArray(n) ? n.map(textOf).join("") : n === null || n === undefined || typeof n === "boolean" ? "" : typeof n !== "object" ? String(n) : (n.children ?? []).map(textOf).join(""));

type Opts = { card?: Record<string, unknown>; role?: string; sessionChanged?: boolean; gate?: unknown; gateRefreshing?: boolean; gateError?: Error; noPolicy?: boolean; changeTotals?: unknown; io?: act.DecisionIo };
function renderRepo(view: Record<string, unknown> | undefined, o: Opts = {}) {
  const card = { available: true, cardId: "card", viewHash: "view", view, latest: null, versions: [], ...o.card };
  const module = { exports: {} as Record<string, any> };
  const names = new Proxy({}, { get: (_t, k) => (k === "__esModule" ? false : String(k)) });
  const jsx = (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]) => ({ type, props: props ?? {}, children });
  // useState 순서: target · noPolicy · pushReady · pushing · priorReviewEvidence · changeTotals
  let n = 0;
  const initial: Record<number, unknown> = { 1: o.noPolicy ?? false, 5: o.changeTotals ?? null };
  runInNewContext(transformSync(ui("pages/repo.tsx"), { loader: "tsx", format: "cjs", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
    module, exports: module.exports, Fragment: "Fragment", jsx,
    require(name: string) {
      if (name === "react") return { useState: (v: unknown) => { const at = n++; return [at in initial ? initial[at] : v, () => {}]; }, useRef: (v: unknown) => ({ current: v }), useEffect: () => {} };
      if (name === "cn") return { cn: (...v: unknown[]) => v.filter(Boolean).join(" ") };
      if (name === "@/lib/decision") return decision;
      if (name === "@/lib/one-act-card") return { ...act, repoAction: (args: Parameters<typeof act.repoAction>[0]) => act.repoAction(args, o.io) };
      if (name === "@/lib/merge-gate") return mergeGate;
      if (name === "@/lib/check-help") return checkHelp;
      if (name === "@/lib/card-text") return cardText;
      if (name === "@/lib/plain") return plain;
      if (name === "@/lib/permissions") return permissions;
      if (name === "@/lib/work-title") return { collapseWorkTitle };
      if (name === "@/components/card-answers") return cardAnswers(jsx);
      if (name === "@/hooks/use-api") return { useApi: (path: string | null) => path?.includes("merge-gate")
        ? { data: o.gate, refreshing: o.gateRefreshing ?? false, error: o.gateError ?? null, reload() {} }
        : { error: null, reload() {}, data: path === null ? undefined : path.endsWith("/card") ? card : path.endsWith("/provenance") ? null : { project: { id: "project", name: "프로젝트", repos: [] }, members: [] } } };
      if (name === "@/hooks/use-directory") return { useDir: () => ({ leadOf: () => null }) };
      if (name === "@/lib/api") return { enc: encodeURIComponent, post: o.io?.post ?? (async () => ({})) };
      if (name === "@/components/provenance") return { ...names, externalOf: () => null };
      if (name === "@/lib/labels") return { recommendLine, ANSWER: { approve: "승인", reject: "거절", hold: "보류" }, STATE: {} };
      if (name === "@/lib/store") return { bumpChange() {}, toast() {}, mergeRequests: "merges", sessionStore: {}, sessionChangeStore: "session-change",
        withMergeRequest: (_path: string, _seen: unknown, run: () => unknown) => run(),
        useStore: (key: unknown) => key === "merges" ? new Map() : key === "session-change" ? o.sessionChanged ?? null : { person: { id: "p", role: o.role ?? "owner" } } };
      return names;
    },
  });
  return module.exports.RepoPage({ id: "project", root: "root", range: {} });
}
const VIEW = {
  question: "q", base: "a".repeat(40), head: "b".repeat(40), tree: "c", policy: { source: "base", fingerprint: "p" },
  recommend: { answer: "hold", reason: "r" }, checks: { state: "PASS", reasons: [] }, ai: { state: "FINDINGS", findings: [], total: 3, requiredOpen: 1, reason: null, staleReason: null },
  checkedScope: [], gaps: [], options: [{ answer: "approve", label: "승인", effect: "x" }, { answer: "reject", label: "거절", effect: "x" }, { answer: "hold", label: "보류", effect: "x" }],
};
const ver = (over: Record<string, unknown>) => ({ version: 1, state: "ANSWERED", answer: "approve", answeredBy: "앨리스", identityVerified: true, applied: false, fresh: true, staleReason: null, expiredReason: null, issuedViewHash: "view", ...over });
const strip = (tree: unknown) => flat(tree).find((x) => x.type === "StatusStrip");
const aiRow = (tree: unknown) => flat(tree).find((x) => x.type === "ListRow" && x.props.title === "AI 리뷰");

for (const renew of [false, true]) test(renew
  ? "RF1 D4-1 approves, applies and merges the renewed card with the real STALE gate"
  : "RF1 D3-1 approves, applies and merges a second change with the real STALE gate", async () => {
  const w = await mergeWorld();
  await decide(w);
  const base = w.s.base;
  const head = renew ? w.s.head : commit(w.path, { "second.txt": "second\n" }, "second");
  const range = { head, base };
  const run = { repoDir: w.path, home: w.s.home, env: { ...process.env }, ...range };
  if (!renew) {
    await runCheck(run);
    await runReview(run);
  }
  await issueGitCard(w.app, w.path, w.owner.id, { ...range, renew });
  const read = () => cardState(w.app, w.path, head, base);
  const assess = () => gateOf(w, range);
  const card = await read();
  const gate = await assess();
  assert.equal(gate.verdict, "HOLD");
  assert.deepEqual(gate.reasons, ["STALE"]);
  assert.equal(gate.explain[0]?.fix, "card");
  if (renew) {
    assert.equal(gate.evidence?.decision.answer, "approve");
    assert.equal(gate.evidence?.decision.pending, null);
    assert.deepEqual(card.versions?.map(v => [v.version, v.state, v.applied, v.fresh]), [
      [1, "SUPERSEDED", true, false], [2, "OPEN", false, true],
    ]);
  }
  let pendingPanel: ReturnType<typeof renderRepo> | undefined;
  const writes: string[] = [];
  const io: act.DecisionIo = {
    get: async <T>(path: string) => (await (path.includes("/merge-gate") ? assess() : read())) as T,
    async post<T>(path: string, input?: unknown) {
      const kind = path.split("/").at(-1)!;
      writes.push(kind);
      if (kind === "answer") {
        const body = input as Parameters<typeof answerGitCard>[4];
        const result = await answerGitCard(w.app, w.projectId, w.path, w.owner, { ...body, ...range });
        const pending = await read();
        pendingPanel = renderRepo(pending.view, { card: pending, gate: await assess() });
        return result as T;
      }
      if (kind === "apply") {
        const body = input as Parameters<typeof applyGitCard>[4];
        return await applyGitCard(w.app, w.projectId, w.path, w.owner.id, { ...body, ...range }) as T;
      }
      assert.equal(kind, "merge");
      const body = input as ReturnType<typeof mergeGate.mergeBody>;
      return await mergeNow(w.app, { projectId: w.projectId, path: w.path, person: w.owner, via: web,
        head: body.head, base: body.base, targetRef: body.target, seenGateHash: body.seenGateHash }) as T;
    },
  };
  const primary = (tree: unknown) => flat(tree).find(n => n.type === "DecidePanel").props;
  const panel = primary(renderRepo(card.view, { card, gate, io }));
  assert.equal(panel.primary.label, "승인하고 main 에 merge");
  assert.equal(panel.disabledReason, null);
  assert.equal(panel.primary.disabledReason, null);
  const machine = createOneAct(() => {});
  await machine.press(panel.viewHash, panel.primary.action, Boolean(panel.primary.confirm));
  assert.deepEqual(writes, []);
  await machine.confirm(panel.viewHash);
  assert.deepEqual(machine.state, { status: "done", completed: ["receive", "apply", "execute"] });
  assert.deepEqual(writes, ["answer", "apply", "merge"]);
  assert.notEqual(oidOf(w.path, "refs/heads/main"), base);
  assert.equal(oidOf(w.path, "refs/heads/main^2"), head);
  assert.ok(pendingPanel);
  const pending = primary(pendingPanel);
  assert.equal(pending.primary.label, "이어서 적용");
  assert.equal(pending.primary.disabledReason, null);
  assert.deepEqual(Array.from(pending.primary.plan, (step: { step: string }) => step.step), ["apply", "execute"]);
  assert.match(textOf(strip(pendingPanel)), /적용해야 생겨요/);
});

test("RF1 D3-1 only a confirmed card remedy can clear approval STALE", () => {
  const card = { latest: 1, versions: [ver({ state: "OPEN", answer: null })] };
  const approval = { cardId: "card", answer: null, pending: null, effective: false };
  const stale = { code: "STALE", fix: "card", text: "새 카드를 받아 다시 정해 주세요." } as const;
  const gate: mergeGate.MergeGate = { verdict: "HOLD", reasons: ["STALE"], blockers: [], explain: [stale], head: VIEW.head, base: VIEW.base,
    headTree: VIEW.tree, gateHash: "gate", targetRef: "refs/heads/main", targetOid: VIEW.base, resultTree: "result", checkedOut: null,
    evidence: { decision: approval, check: { state: "PASS", label: "통과", receiptId: "check" },
      ai: { state: "NO_FINDINGS", label: "지적 없음", reviewId: "review", reason: null }, humanReviews: [], openFindings: [] },
    projectId: "project", changeId: "change", policy: null, requiredScopes: [], branches: [], recentMerges: [], notes: [] };
  const reason = (overrides: object, currentCard: Record<string, unknown> = card) => flat(renderRepo(VIEW, { card: currentCard, gate: { ...gate, ...overrides } }))
    .find(n => n.type === "DecidePanel").props.primary.disabledReason;
  const withApproval = (value: object) => ({ evidence: { ...gate.evidence!, decision: { ...approval, ...value } } });
  for (const unresolved of [withApproval({ answer: "approve" }), withApproval({ pending: undefined }), withApproval({ cardId: "other-card" }),
    { explain: [{ ...stale, fix: undefined }] }, { reasons: ["STALE", "REQUIRED_FINDING_OPEN"] }]) {
    assert.ok(reason(unresolved), JSON.stringify(unresolved));
  }
  const openRenewal = { latest: 3, versions: [
    ver({ state: "SUPERSEDED", applied: true, fresh: false }),
    ver({ version: 2, state: "APPLIED", applied: true }),
    ver({ version: 3, state: "OPEN", answer: null }),
  ] };
  assert.ok(reason(withApproval({ answer: "approve" }), openRenewal), "a prior applied version is still active");
  const superseded = { latest: 3, versions: openRenewal.versions.filter(v => v.version !== 2) };
  const sameApproval = withApproval({ answer: "approve" });
  assert.equal(reason(sameApproval, superseded), null, "an applied and superseded approval allows a confirmed new version");
  assert.ok(reason(sameApproval, { ...superseded, invalid: ["2.json"] }), "an unreadable card file could contain a competing applied version");

  const staleGate: mergeGate.MergeGate = { ...gate, ...sameApproval, explain: [{ ...stale, text: STALE_OWN_ANSWER_TEXT }] };
  const staleText = (opts: Opts, g = staleGate) => {
    const panel = flat(renderRepo(VIEW, { card: superseded, gate: g, ...opts })).find(n => n.type === "MergeGatePanel").props;
    const view = renderPanel(g, [], async () => ({}), false, { openCardReady: panel.openCardReady });
    return textOf(flat(view.tree).find(n => n.props["aria-label"] === "보류 이유"));
  };
  assert.match(staleText({}), /앞선 승인은 효력을 잃었어요\. 새 카드가 열려 있으니 아래에서 다시 정해 주세요\./);
  for (const opts of [{ role: "viewer" }, { sessionChanged: true }, { card: openRenewal }, { card: { ...superseded, invalid: ["2.json"] } }, { card: { ...superseded, viewHash: "changed" } }]) {
    assert.ok(staleText(opts).includes(STALE_OWN_ANSWER_TEXT), "주 버튼이 꺼져 있으면 서버 이유를 보존해요");
  }
  const otherReason = "다른 변경에서 받은 승인이 낡았어요.";
  assert.ok(staleText({}, { ...staleGate, explain: [{ ...stale, text: otherReason }] }).includes(otherReason));
  // FIN5 D6-3: 카드로 풀리는 STALE 과 다른 보류 이유가 함께면 주 행동이 꺼져 있어요. 그러면 바꿔 보이지 않고 서버 원문이 남아요.
  const finding = { code: "REQUIRED_FINDING_OPEN", text: "열린 필수 지적이 있어요 - '고쳤음' 또는 '수용'으로 처리하세요" };
  const mixed: mergeGate.MergeGate = { ...staleGate, reasons: ["STALE", "REQUIRED_FINDING_OPEN"], explain: [{ ...stale, text: STALE_OWN_ANSWER_TEXT }, finding] };
  assert.ok(reason(mixed, superseded), "다른 보류 이유가 있으면 주 행동이 꺼져요");
  const mixedText = staleText({}, mixed);
  assert.ok(mixedText.includes(STALE_OWN_ANSWER_TEXT), "주 행동이 꺼졌는데 STALE 을 바꿔 보였어요");
  assert.doesNotMatch(mixedText, /앞선 승인은 효력을 잃었어요/);
  const pending = withApproval({ answer: "approve", pending: "approve" });
  assert.ok(reason(pending, { latest: 1, versions: [ver({ identityVerified: false })] }), "unverified approval");
  assert.equal(reason(pending, { latest: 1, versions: [ver({})] }), null);
});

test("RF1 M3-1 keeps cached HOLD reasons and remedies while refreshing without stale writes", async () => {
  const reasons = ["NO_EVIDENCE", "NO_REVIEW", "REQUIRED_FINDING_OPEN"];
  const gate: mergeGate.MergeGate = {
    verdict: "HOLD", reasons, explain: [
      { code: reasons[0]!, text: "검사 기록이 없어요." },
      { code: reasons[1]!, text: "AI 리뷰가 없어요." },
      { code: reasons[2]!, text: "필수 지적을 확인해 주세요." },
    ],
    blockers: [], notes: [], head: VIEW.head, base: VIEW.base, headTree: VIEW.tree,
    targetRef: "refs/heads/main", targetOid: VIEW.base, resultTree: VIEW.tree, gateHash: "gate",
    projectId: "project", changeId: "change", policy: null, requiredScopes: [], checkedOut: null, recentMerges: [], branches: ["refs/heads/main"],
    evidence: {
      check: { state: "NOT_RUN", label: "", receiptId: null }, ai: { state: "NOT_RUN", label: "", reviewId: null, reason: null },
      decision: { cardId: "card", answer: null, effective: false }, humanReviews: [],
      openFindings: [{ reviewId: "review", findingId: "finding", text: "필수 지적" }],
    },
  };
  const writes: string[] = [];
  const io: act.DecisionIo = {
    get: async <T>() => ({}) as T,
    post: async <T>(path: string) => { writes.push(path.split("/").at(-1)!); return {} as T; },
  };
  const view = (refreshing: boolean, role = "owner") => {
    const repo = renderRepo(VIEW, { gate, gateRefreshing: refreshing, io, role });
    const panel = flat(repo).find(n => n.type === "MergeGatePanel").props;
    return flat(renderPanel(gate, [undefined, "처리 이유"], io.post, refreshing, { fixes: panel.fixes }).tree);
  };
  const list = (nodes: any[]) => nodes.find(n => n.props["aria-label"] === "보류 이유");
  const initial = view(false), pending = view(true);
  assert.ok(list(pending));
  assert.equal(textOf(list(pending)), textOf(list(initial)));
  const remedies = flat(list(pending)).filter(n => n.type === "ActionButton");
  assert.equal(remedies.length, 2);
  for (const remedy of remedies) {
    assert.equal(remedy.props.disabled, true);
    await assert.rejects(remedy.props.onAct(null));
  }
  assert.deepEqual(writes, []);
  assert.ok(pending.some(n => n.props.id === "open-findings"), "the findings link still has a destination");
  assert.ok(flat(list(pending)).some(n => n.type === "button" && textOf(n) === checkHelp.FIX_LABEL.findings));
  assert.equal(pending.filter(n => n.props.confirmLabel === "처리" || n.props.confirmLabel === "기록").length, 0);
  for (const ready of flat(list(initial)).filter(n => n.type === "ActionButton")) {
    assert.equal(ready.props.disabled, false);
    await ready.props.onAct(null);
  }
  assert.deepEqual(writes, ["check", "review"]);
  const viewerRemedies = flat(list(view(false, "viewer"))).filter(n => n.type === "ActionButton");
  assert.deepEqual(Array.from(viewerRemedies, n => textOf(n).trim()), ["검사 실행", "AI 리뷰"]);
  const render = activityRender(Date.now(), { components: ["common"], mocks: { "@/lib/store": { useStore: () => null } } });
  // ORB-514 R33: viewer 의 권한 안내는 화면 머리에 한 번 - 꺼진 버튼은 곁에 이유를 다시 쓰지 않고 그 한 줄을 가리킨다.
  const viewerHeader = flat(renderRepo(VIEW, { gate, io, role: "viewer" })).find(n => n.type === "PageHeader");
  const viewerWhy = flat(viewerHeader?.props.meta).filter(n => n.type === "Why");
  for (const button of viewerRemedies) {
    const html = render("ActionButton", { ...button.props, children: textOf(button) });
    const tag = /<button\b[^>]*>/.exec(html)?.[0] ?? "";
    assert.match(tag, /\bdisabled=""/);
    const reason = /aria-describedby="([^"]+)"/.exec(tag)?.[1];
    assert.ok(reason);
    assert.deepEqual(viewerWhy.filter(n => n.props.id === reason).map(n => n.props.why), [permissions.WHY_VIEWER]);
    assert.doesNotMatch(html, /보기만 할 수 있어요/);
    await assert.rejects(button.props.onAct(null), { message: permissions.WHY_VIEWER_ACTION });
  }
  assert.deepEqual(writes, ["check", "review"]);
  for (const unread of [renderPanel(undefined, [], io.post), renderPanel(gate, [], io.post, false, { error: new Error("read failed") })]) {
    assert.equal(list(flat(unread.tree)), undefined);
  }
});

test("RF1 F1 the repo retains a matched gate during refresh and blocks missing, failed and held gates", () => {
  const card = { latest: 1, versions: [ver({ state: "OPEN", answer: null })] };
  const gate = { verdict: "PASS", reasons: [], blockers: [], explain: [], head: VIEW.head, base: VIEW.base,
    headTree: VIEW.tree, gateHash: "gate", targetRef: "refs/heads/main", targetOid: VIEW.base, resultTree: "result", checkedOut: null,
    evidence: { decision: { effective: true }, check: { state: "PASS", receiptId: "check" } } };
  const decide = (opts: Opts) => flat(renderRepo(VIEW, { card, ...opts })).find(x => x.type === "DecidePanel").props;
  assert.equal(decide({ gate, gateRefreshing: true }).primary.disabledReason, null);
  assert.equal(decide({ gate, gateRefreshing: true }).confirmationGateHash, "gate");
  assert.match(decide({ gateRefreshing: true }).primary.disabledReason, /확인하고 있어요/);
  assert.match(decide({ gate, gateError: new Error("read") }).primary.disabledReason, /읽지 못했어요/);
  assert.match(decide({ gate: { ...gate, verdict: "HOLD", reasons: ["REQUIRED_FINDING_OPEN"], explain: [{ text: "필수 지적을 확인해 주세요." }] } }).primary.disabledReason, /필수 지적/);
  const awaitingReview = { ...gate, verdict: "HOLD", reasons: ["NO_APPROVAL", "NO_REVIEW"],
    evidence: { ...gate.evidence, decision: { effective: false } } };
  assert.equal(decide({ gate: awaitingReview, gateRefreshing: true }).primary.disabledReason, null);
  assert.equal(decide({ gate: awaitingReview }).primary.action.requiresHumanReview, true);
});

test("fix1 DR-1: AI 리뷰 줄의 지적 수는 FINDINGS·NO_FINDINGS 일 때만 - 오래됨·실패·미실행은 0건으로 말하지 않는다", () => {
  assert.equal(aiRow(renderRepo(VIEW)).props.meta, "지적 3개 · 필수 1개 열림");
  assert.equal(aiRow(renderRepo({ ...VIEW, ai: { ...VIEW.ai, state: "NO_FINDINGS", total: 0, requiredOpen: 0 } })).props.meta, "지적 0개 · 필수 0개 열림");
  // 서버는 STALE 을 reason null · 개수 0 으로 준다(review-status.ts) - 옛 리뷰에 열린 필수 지적이 있어도 0 이 아니다
  const stale = aiRow(renderRepo({ ...VIEW, ai: { ...VIEW.ai, state: "STALE", total: 0, requiredOpen: 0, staleReason: "STALE_TREE" } })).props.meta;
  assert.doesNotMatch(String(stale), /지적 0개|필수 0개/);
  assert.match(String(stale), /새 커밋이 와서 변경 내용\(tree\)이 바뀌었어요/);
  for (const state of ["STALE", "NOT_RUN", "FAILED", "UNKNOWN"]) {
    const meta = aiRow(renderRepo({ ...VIEW, ai: { ...VIEW.ai, state, total: 0, requiredOpen: 0, staleReason: null, reason: null } })).props.meta;
    assert.equal(meta, "지적 수를 확인하지 못했어요", state);
  }
  assert.equal(aiRow(renderRepo({ ...VIEW, ai: { ...VIEW.ai, state: "FAILED", total: 0, requiredOpen: 0, reason: "에이전트가 답하지 않았어요" } })).props.meta, "에이전트가 답하지 않았어요");
});

test("fix1 DR-2: 접수 상태 줄은 답 종류·신원을 가른다 - 미확인 승인은 게이트 입력이 안 되고, 보류는 기록만", () => {
  const detail = (over: Record<string, unknown>) => textOf(strip(renderRepo(VIEW, { card: { latest: 1, versions: [ver(over)] } })).children);
  const verified = detail({});
  assert.match(verified, /아직 효력은 없어요 - 적용해야 생겨요/);
  const unverified = detail({ identityVerified: false });
  assert.match(unverified, /신원을 확인하지 못한 답이라 적용해도 merge 게이트가 '사람 승인'으로 세지 않아요/);
  assert.doesNotMatch(unverified, /적용해야 (효력이 )?생겨요/);
  const hold = detail({ answer: "hold" });
  assert.match(hold, /효력 없이 기록만 남아요/);
  assert.doesNotMatch(hold, /적용해야 (효력이 )?생겨요/);
  assert.match(detail({ answer: "reject" }), /아직 효력은 없어요 - 적용해야 생겨요/);
  assert.equal(strip(renderRepo(VIEW, { card: { latest: 1, versions: [ver({ identityVerified: false })] } })).props.label, "접수됨 · 적용 대기");
});

test("fix1 DR-4·TEXT-1: 머리 부제는 지어낸 커밋 수 없이 파일 수만 - 읽는 중·못 읽음·N개를 가른다", () => {
  const head = (changeTotals: unknown, card?: Record<string, unknown>) => flat(renderRepo(VIEW, { changeTotals, card })).find((x) => x.type === "PageHeader").props.description;
  const desc = (changeTotals: unknown, card?: Record<string, unknown>) => textOf(head(changeTotals, card));
  assert.equal(desc(null), "파일 확인 중");
  assert.equal(desc("failed"), "파일 확인 못 함");
  assert.equal(desc({ files: 5, added: 1, deleted: 2 }), "파일 5개");
  // 위임 후보의 범위면 서버가 카드와 함께 준 이슈 이름이 앞에 붙는다(이슈로 가는 링크) - 없으면 지어내지 않는다
  assert.equal(desc({ files: 5, added: 1, deleted: 2 }, { work: { id: "w 1", title: "배송비 계산 추가" } }), "배송비 계산 추가 · 파일 5개");
  assert.equal(flat(head({ files: 5 }, { work: { id: "w 1", title: "배송비 계산 추가" } })).find((x) => x.type === "a").props.href, "#/work/w%201");
  assert.equal(desc({ files: 5 }, { work: { id: "w 1", title: "모니터링: ERROR … …" } }), "모니터링: ERROR … · 파일 5개");
  assert.equal(desc({ files: 5, added: 1, deleted: 2 }, { work: null }), "파일 5개");
  assert.doesNotMatch(ui("pages/repo.tsx"), /커밋 [12]개/);
  // 실패를 따로 받는다 - RepoChanges 가 그 값을 준다
  assert.match(ui("components/repo-changes.tsx"), /onSummary\?: \(totals: Changes\["totals"\] \| "failed" \| null\) => void/);
});

test("fix1 DR-8·TEXT-2: 변경을 못 읽은 화면은 제목도 못 읽었다고 하고, 검사 실행이 정책 없음으로 거절되면 정책 안내를 보인다", () => {
  const failed = renderRepo(undefined, { card: { available: false, reason: "검사 기록을 읽지 못했어요", code: "UNAVAILABLE" } });
  assert.equal(flat(failed).find((x) => x.type === "PageHeader").props.title, "변경을 읽지 못했어요");
  assert.doesNotMatch(textOf(failed), /아직 결정 카드를 받지 않았어요/);
  assert.ok(!flat(failed).some((x) => x.type === "NoPolicyHelp"));
  const refused = renderRepo(undefined, { card: { available: false, reason: "검사 기록을 읽지 못했어요", code: "UNAVAILABLE" }, noPolicy: true });
  assert.equal(flat(refused).filter((x) => x.type === "NoPolicyHelp").length, 1);
  // 카드 이유가 이미 정책 없음이면 안내는 한 번만
  const both = renderRepo(undefined, { card: { available: false, reason: "NO_POLICY: 정책이 없다", code: "NO_POLICY" }, noPolicy: true });
  assert.equal(flat(both).filter((x) => x.type === "NoPolicyHelp").length, 1);
});

test("fix1 REMOVED-3: 승인을 적용했고 merge 전인데 지금 merge 할 수 없으면 상태 줄에 merge 게이트로 가는 버튼", () => {
  const applied = { card: { latest: 1, versions: [ver({ state: "APPLIED", applied: true })] } };
  const blocked = renderRepo(VIEW, { ...applied, gate: { verdict: "HOLD", reasons: ["CHECKS_MISSING"], evidence: null, blockers: [{ code: "CHECKS_MISSING" }], explain: [], head: VIEW.head, base: VIEW.base, headTree: VIEW.tree, gateHash: "checked", targetRef: "refs/heads/main", targetOid: "t", resultTree: null, checkedOut: null } });
  const action = strip(blocked).props.action;
  assert.equal(action?.type, "Button");
  assert.equal(textOf(action), "merge 게이트 보기");
  assert.match(String(action.props.onClick), /focusSection\)?\("merge-gate"\)/);
  // 읽는 중(게이트 모름)에도 그 칸으로 가는 길은 있다 - merge 하기는 canMerge 일 때만
  assert.equal(textOf(strip(renderRepo(VIEW, applied)).props.action), "merge 게이트 보기");
});

test("fix1 TESTS-4: 접수됨(적용 대기)에서 결정 권한이 없으면 적용 버튼 곁에 보이는 이유", () => {
  const tree = renderRepo(VIEW, { role: "viewer", card: { latest: 1, versions: [ver({})] } });
  const apply = (screen: unknown) => flat(screen).find(x => x.type === "DecidePanel")!;
  const viewer = apply(tree);
  assert.equal(viewer.props.primary.label, "이어서 적용");
  assert.match(viewer.props.disabledReason, /보기만/);
  assert.equal(apply(renderRepo(VIEW, { card: { latest: 1, versions: [ver({})] } })).props.disabledReason, null);
});
