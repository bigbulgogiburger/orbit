// ORB-252 변경 화면의 게이트·결정 카드가 실제 판정과 엇갈리던 곳 — 화면 표시도 모르면 보류(fail-closed).
// 서버: 이유 문구를 실제 상태별로(지적 있음·승인 없음·답 없음) 가르고, 결정 카드가 사람 검토 기록을 게이트와 같은 기준으로 본다.
// 화면: 병합·사람 검토가 판정 변경으로 거절되면 곧바로 보류로 보이고 다시 읽으며, 빈 변경·병합된 변경엔 카드 받기가 없다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import { REASON_TEXT, reasonText } from "../../src/merge/gate.ts";
import { recordHumanReview } from "../../src/merge/merge.ts";
import { cardState, issueGitCard } from "../../src/web/gitcards.ts";
import * as act from "../../ui/src/lib/one-act-card.ts";
import { recommendLine } from "../../ui/src/lib/labels.ts";
import * as decision from "../../ui/src/lib/decision.ts";
import * as mergeGate from "../../ui/src/lib/merge-gate.ts";
import * as checkHelp from "../../ui/src/lib/check-help.ts";
import * as formWhy from "../../ui/src/lib/form-why.ts";
import * as concurrent from "../../ui/src/lib/concurrent.ts";
import { cardAnswers, cardText } from "../helpers/card-answers-mock.ts";
import { type MergeGate, activeRefusal, canMerge, refusalText, shownGate } from "../../ui/src/lib/merge-gate.ts";
import { cleanup } from "./helpers.ts";
import { decide, gateOf, mergeWorld, web } from "../merge/helpers.ts";

after(cleanup);

const ui = (p: string) => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");

// ── 서버: 이유 문구 갈래 ──

test("ORB-252 이유 문구: AI 리뷰에 지적이 있으면 \"'지적 없음'\" 이라 하지 않는다 - 실제 게이트", async () => {
  const w = await mergeWorld({ check: "pass", review: "findings" });
  const g = await gateOf(w);
  assert.equal(g.verdict, "HOLD");
  assert.equal(g.evidence?.ai.state, "FINDINGS");
  const ai = g.explain.find((x) => x.code === "AI_NOT_APPROVAL");
  assert.ok(ai, JSON.stringify(g.explain));
  assert.doesNotMatch(ai.text, /지적 없음/, "지적이 있는데 '지적 없음' 이라 했다");
  assert.match(ai.text, /지적 있음/);
  // 지적 없는 리뷰면 원래 문구 그대로
  const clean = await gateOf(await mergeWorld({ check: "pass", review: "clean" }));
  assert.equal(clean.explain.find((x) => x.code === "AI_NOT_APPROVAL")?.text, REASON_TEXT.AI_NOT_APPROVAL);
});

test("ORB-252 이유 문구: 승인이 없으면 '승인은 살아 있지만'·'다른 변경의 답' 을 말하지 않는다", () => {
  const none = { aiFindings: false, cardApproved: false, anyAnswer: false };
  assert.doesNotMatch(reasonText("RECHECK_REQUIRED", none), /승인은 살아 있지만/);
  assert.match(reasonText("RECHECK_REQUIRED", none), /다시 검사/);
  assert.doesNotMatch(reasonText("STALE", none), /다른 변경의 답|결정/);
  assert.match(reasonText("STALE", none), /새 커밋·정책 변경/);
  // 승인·답이 있으면 원래 문구(그 말이 맞다)
  const live = { aiFindings: false, cardApproved: true, anyAnswer: true };
  assert.equal(reasonText("RECHECK_REQUIRED", live), REASON_TEXT.RECHECK_REQUIRED);
  assert.equal(reasonText("STALE", live), REASON_TEXT.STALE);
  // 모르면(사실 없음) 원래 문구
  for (const r of Object.keys(REASON_TEXT) as (keyof typeof REASON_TEXT)[]) assert.equal(reasonText(r, null), REASON_TEXT[r]);
});

// ── 서버: 결정 카드가 사람 검토 기록을 안다 ──

test("ORB-252 카드: 사람 검토 기록 뒤 추천이 게이트와 같다 - AI 리뷰 미확인 항목이 사라지고, 거절 기록이면 추천도 거절", async () => {
  const w = await mergeWorld({ check: "pass", review: "none" });
  const before = await cardState(w.app, w.path, w.s.head, w.s.base);
  assert.equal(before.view?.recommend.answer, "hold");
  assert.ok(before.view?.gaps.some((x) => /AI 리뷰가 없다/.test(x)), JSON.stringify(before.view?.gaps));
  const g = await gateOf(w);
  await recordHumanReview(w.app, { projectId: w.projectId, path: w.path, person: w.owner, via: web, seenGateHash: g.gateHash, verdict: "approve", checkedScope: "diff 전체를 읽었어요" });
  const gh = await gateOf(w);
  assert.deepEqual(gh.reasons, [], "게이트는 리뷰 칸을 사람 검토 기록으로 채운다");
  const after1 = await cardState(w.app, w.path, w.s.head, w.s.base);
  assert.deepEqual(after1.view?.gaps, [], "게이트는 리뷰가 채워졌다는데 카드는 미확인 항목이 남았다");
  assert.equal(after1.view?.recommend.answer, "approve");
  assert.match(after1.view?.recommend.reason ?? "", /사람 검토 기록 있음/);
  assert.equal(after1.view?.humans?.[0]?.verdict, "approve");
  assert.notEqual(after1.viewHash, before.viewHash, "사람 검토가 카드 화면 해시에 들어가지 않았다");

  const g2 = await gateOf(w);
  await recordHumanReview(w.app, { projectId: w.projectId, path: w.path, person: w.owner, via: web, seenGateHash: g2.gateHash, verdict: "reject", checkedScope: "다시 보니 문제" });
  assert.ok((await gateOf(w)).reasons.includes("REJECTED"));
  const rejected = await cardState(w.app, w.path, w.s.head, w.s.base);
  assert.equal(rejected.view?.recommend.answer, "reject", "게이트는 거절로 막는데 카드는 거절을 추천하지 않았다");
  assert.match(rejected.view?.recommend.reason ?? "", /사람 검토에서 거절했어요/);
});

test("ORB-252 카드(Codex R3): 검사 기록을 가리키는 거절 검토도 리뷰를 한 기록 - AI 리뷰 미확인 항목이 없고 추천은 거절", async () => {
  const w = await mergeWorld({ check: "pass", review: "none" });
  const g = await gateOf(w);
  await recordHumanReview(w.app, { projectId: w.projectId, path: w.path, person: w.owner, via: web, seenGateHash: g.gateHash, verdict: "reject", checkedScope: "문제가 있어요" });
  const gate = await gateOf(w);
  assert.ok(!gate.reasons.includes("NO_REVIEW"), "게이트는 거절 검토를 리뷰로 친다");
  const st = await cardState(w.app, w.path, w.s.head, w.s.base);
  assert.equal(st.view?.gaps.some((x) => /AI 리뷰/.test(x)), false, JSON.stringify(st.view?.gaps));
  assert.equal(st.view?.recommend.answer, "reject");
});

test("ORB-252 카드(Codex R3): 카드 화면은 제 답을 보지 않는다 - 답·적용·새 버전 발급에도 화면 해시가 그대로라 방금 받은 카드에 바로 답할 수 있다", async () => {
  const w = await mergeWorld({ check: "pass", review: "clean" });
  const g = await gateOf(w);
  await recordHumanReview(w.app, { projectId: w.projectId, path: w.path, person: w.owner, via: web, seenGateHash: g.gateHash, verdict: "reject", checkedScope: "처음엔 문제로 봤어요" });
  const before = await cardState(w.app, w.path, w.s.head, w.s.base);
  await new Promise((r) => setTimeout(r, 5));
  await decide(w); // 같은 사람이 카드로 승인·적용 — 게이트는 거절이 뒤집혀 통과
  assert.equal((await gateOf(w)).verdict, "PASS");
  const applied = await cardState(w.app, w.path, w.s.head, w.s.base);
  assert.equal(applied.viewHash, before.viewHash, "제 답을 보고 화면이 바뀌었다(순환)");
  const renewed = await issueGitCard(w.app, w.path, "test", { head: w.s.head, base: w.s.base, renew: true });
  const st = await cardState(w.app, w.path, w.s.head, w.s.base);
  const latest = st.versions?.find((v) => v.version === renewed.version);
  assert.equal(decision.cardStatusOf(latest, st.viewHash).kind, "open", "방금 받은 새 버전이 '근거가 바뀌었어요' 다");
  // 이미 답·적용된 카드에서는 화면이 추천을 숨긴다 — 게이트와 엇갈린 추천을 보이지 않게
  for (const kind of ["effective", "answered", "unverified", "recorded"] as const) assert.equal(decision.recommendVisible({ kind } as decision.CardStatus), false, kind);
  for (const kind of ["none", "open", "view-changed"] as const) assert.equal(decision.recommendVisible({ kind } as decision.CardStatus), true, kind);
  assert.match(ui("pages/repo.tsx"), /recommendation=\{!reviewing && recommendVisible\(st\) \?/);
});

test("ORB-252 카드(Codex R2): 사람 검토 기록이 없는 카드는 화면이 옛 판과 같다 - 칸도 문구도 그대로라 열린 카드의 화면 해시가 바뀌지 않는다", async () => {
  // 화면 해시는 view 전체(문구 포함)의 지문이다. 옛 판이 내던 칸·글자를 그대로 못 박아, 말투만 바꿔도 열린 카드가 '근거가 바뀌었어요' 로 막히는 회귀를 잡는다.
  const OLD_KEYS = ["schemaVersion", "cardId", "changeId", "question", "repo", "base", "head", "tree", "patchId", "policy", "checks", "ai", "checkedScope", "gaps", "options", "recommend"];
  const n = await mergeWorld({ check: "pass", review: "none" });
  const none = (await cardState(n.app, n.path, n.s.head, n.s.base)).view;
  assert.deepEqual(Object.keys(none ?? {}), OLD_KEYS);
  assert.deepEqual(none?.gaps, ["AI 리뷰가 없다 — 머지 게이트는 AI 리뷰나 사람 검토 기록을 요구한다"]);
  assert.deepEqual(none?.recommend, { answer: "hold", reason: "빈틈이 1개 있다 — 먼저 메우세요" });
  const w = await mergeWorld({ check: "pass", review: "clean" });
  const clean = (await cardState(w.app, w.path, w.s.head, w.s.base)).view;
  assert.deepEqual(Object.keys(clean ?? {}), OLD_KEYS);
  assert.deepEqual(clean?.recommend, { answer: "approve", reason: "검사 통과·빈틈 없음. 단 AI 지적 없음은 승인 근거가 아니니 내용을 직접 보고 정하세요" });
});

// ── 화면: 거절 뒤 보류로 바뀌고 병합이 꺼진다 ──

const PASS: MergeGate = {
  verdict: "PASS", reasons: [], blockers: [], explain: [], notes: [], gateHash: `sha256:${"a".repeat(64)}`, projectId: "p", targetRef: "refs/heads/main",
  targetOid: "1".repeat(40), head: "2".repeat(40), base: "3".repeat(40), headTree: "4".repeat(40), resultTree: "5".repeat(40), changeId: "c", policy: null, requiredScopes: [],
  evidence: { check: { state: "PASS", label: "", receiptId: null }, ai: { state: "NO_FINDINGS", label: "", reviewId: null, reason: null },
    openFindings: [], humanReviews: [], decision: { cardId: "card", answer: "approve", effective: true } },
  checkedOut: null, branches: ["refs/heads/main"], recentMerges: [], mergedRecord: null,
};

test("ORB-252 거절 판단: GATE_CHANGED·TARGET_MOVED 는 코드 접두 없는 한국어, 보낸 판정이 그대로면 보류로 보이고 merge 가 꺼진다 - 새 판정이 오면 풀린다", () => {
  const t = refusalText("GATE_CHANGED: 화면에서 본 뒤 판정이 바뀌었어요 - 새로 고쳐 다시 확인하세요");
  assert.doesNotMatch(t, /GATE_CHANGED|바뀌었다/);
  assert.match(t, /판정이 바뀌었어요/);
  assert.doesNotMatch(refusalText("TARGET_MOVED: refs/heads/main 가 그 사이 움직였어요 - 바꾸지 않았다. 새로 고쳐 다시 판정하세요"), /TARGET_MOVED/);
  assert.doesNotMatch(refusalText("RECHECK_REQUIRED: 합친 결과 tree 가 판정 때와 달라요"), /RECHECK_REQUIRED/);
  assert.match(refusalText("머지 게이트가 보류다: NO_REVIEW"), /보류예요/);
  assert.match(refusalText("머지 게이트가 보류예요: NO_REVIEW"), /보류예요/);
  assert.match(refusalText("모르는 거절"), /^모르는 거절 - 판정을 다시 읽었어요$/);

  const r = { hash: PASS.gateHash, text: t };
  assert.equal(canMerge(PASS), true);
  const held = shownGate(PASS, r)!;
  assert.equal(held.verdict, "HOLD", "거절된 판정을 통과로 보였다");
  assert.equal(canMerge(held), false, "거절 뒤에도 merge 단추가 켜져 있다");
  assert.equal(PASS.verdict, "PASS", "서버 판정 값 자체를 바꿨다");
  const moved = { ...PASS, gateHash: `sha256:${"b".repeat(64)}`, verdict: "HOLD" as const, reasons: ["TARGET_MOVED"] };
  assert.equal(activeRefusal(moved, r), null, "새 판정이 왔는데 거절이 남았다");
  assert.equal(shownGate(moved, r), moved);
  assert.equal(shownGate(PASS, null), PASS);
});

/** 머지 게이트 칸을 진짜 소스로 그린다(React 없이 — jsx 를 객체로). useState 는 순서대로 미리 준 값. */
function renderPanel(gate: MergeGate, states: unknown[], post: (path: string, body: unknown) => Promise<unknown>, refreshing = false) {
  const module = { exports: {} as Record<string, any> };
  const sets: unknown[][] = Array.from({ length: 8 }, () => []);
  let i = 0;
  const reloads: number[] = [];
  const names = new Proxy({}, { get: (_t, k) => (k === "__esModule" ? false : String(k)) });
  runInNewContext(transformSync(ui("components/merge-gate.tsx"), { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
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
  const tree = module.exports.MergeGatePanel({ base: "/api/x", gate: { data: gate, error: null, refreshing, reload: () => reloads.push(1) }, setTarget() {} });
  return { tree, sets, reloads };
}
const flat = (n: any): any[] => (Array.isArray(n) ? n.flatMap(flat) : n === null || typeof n !== "object" ? [] : [n, ...(n.children ?? []).flatMap(flat)]);
const textOf = (n: any): string => (Array.isArray(n) ? n.map(textOf).join("") : n === null || n === undefined || typeof n === "boolean" ? "" : typeof n !== "object" ? String(n) : (n.children ?? []).map(textOf).join(""));
const mergeButton = (tree: any) => flat(tree).find((n) => n.type === "ActionButton" && n.props.confirmLabel === "merge");
// MergeGatePanel 의 useState 순서: scope, reason, last, refusal
const REFUSAL_SLOT = 3;

test("RF1 F1 direct merge retains the seen gate during refresh and surfaces a stale server refusal", async () => {
  const writes: unknown[] = [];
  const post = async (_path: string, body: unknown) => {
    writes.push(body);
    throw Object.assign(new Error("GATE_CHANGED: 그 사이 판정이 바뀌었어요."), { status: 409 });
  };
  const before = mergeButton(renderPanel(PASS, [], post).tree);
  const frozen = before.props.freeze();
  const pending = mergeButton(renderPanel(PASS, [], post, true).tree);
  assert.equal(pending.props.disabled, false);
  assert.equal(pending.props.changed(frozen), false);
  await assert.rejects(pending.props.onAct(frozen), /카드가 바뀌어서 멈췄어요/);
  assert.deepEqual(writes, [{ head: PASS.head, base: PASS.base, target: PASS.targetRef, seenGateHash: PASS.gateHash }]);
  const moved = mergeButton(renderPanel({ ...PASS, gateHash: "new" }, [], post).tree);
  assert.equal(moved.props.changed(frozen), true);
  await assert.rejects(moved.props.onAct(frozen), /카드가 바뀌어서 멈췄어요/);
  assert.equal(writes.length, 1);
});

test("ORB-252 화면: 「merge」이 GATE_CHANGED 로 거절되면 그 판정으로 거절을 기억하고 곧바로 다시 읽는다 - 알림은 한국어 이유만", async () => {
  const { tree, sets, reloads } = renderPanel(PASS, [], async () => {
    throw new Error("GATE_CHANGED: 화면에서 본 뒤 판정이 바뀌었어요 - 새로 고쳐 다시 확인하세요");
  });
  const btn = mergeButton(tree);
  assert.equal(btn.props.disabled, false, "통과 판정인데 merge 가 꺼져 있다");
  const frozen = btn.props.freeze();
  await assert.rejects(btn.props.onAct(frozen), (e: Error) => !/GATE_CHANGED|바뀌었다/.test(e.message) && /판정이 바뀌었어요/.test(e.message));
  assert.equal(reloads.length, 1, "거절 뒤 판정을 다시 읽지 않았다");
  assert.equal(JSON.stringify(sets[REFUSAL_SLOT]), JSON.stringify([{ hash: PASS.gateHash, text: refusalText("GATE_CHANGED: x") }]), "거절을 그 판정 해시로 기억하지 않았다");
  // 묶음 B2: 서버 409 거절이면 다시 던진 오류도 409 로 남아 공통 알림(ORB-256)이 「새로 읽기」 단추를 붙인다
  const conflict = Object.assign(new Error("GATE_CHANGED: 화면에서 본 뒤 판정이 바뀌었어요 - 새로 고쳐 다시 확인하세요"), { status: 409, code: "GATE_CHANGED" });
  const c409 = renderPanel(PASS, [], async () => { throw conflict; });
  const b409 = mergeButton(c409.tree);
  await assert.rejects(b409.props.onAct(b409.props.freeze()), (e: Error) => concurrent.isConflictError(e) && /판정이 바뀌었어요/.test(e.message));
});

test("ORB-252 화면: 거절이 걸린 동안(같은 판정 해시) 칸은 보류·merge 꺼짐·이유와 「판정 다시 읽기」 - 새 판정이면 원래대로", () => {
  const refusal = { hash: PASS.gateHash, text: refusalText("GATE_CHANGED: x") };
  const held = renderPanel(PASS, [undefined, undefined, undefined, refusal], async () => ({}));
  const all = textOf(held.tree);
  assert.match(all, /아직 합치면 안 돼요/);
  assert.doesNotMatch(all, /합쳐도 돼요/);
  assert.equal(mergeButton(held.tree).props.disabled, true, "거절 뒤에도 merge 가 켜져 있다");
  assert.match(all, /판정을 다시 확인해야 해요/);
  const again = flat(held.tree).find((n) => n.type === "Button" && /판정 다시 읽기/.test(textOf(n)));
  assert.ok(again, "다시 읽기 단추가 없다");
  again.props.onClick();
  assert.equal(held.reloads.length, 1);
  // 다시 읽기는 거절을 바로 지우지 않는다 - 보던 응답을 적어 두고 새 응답이 올 때 푼다(RV6: 다시 읽는 동안 통과로 보이지 않게)
  // (화면 모듈은 다른 실행 맥락에서 돌아 객체 원형이 달라 칸마다 견준다)
  const set = held.sets[REFUSAL_SLOT] as { hash: string; text: string; until?: unknown }[];
  assert.equal(set.length, 1);
  assert.equal(set[0]!.hash, refusal.hash);
  assert.equal(set[0]!.text, refusal.text);
  assert.equal(set[0]!.until, PASS, "보던 응답을 적지 않았다");
  const waiting = renderPanel(PASS, [undefined, undefined, undefined, { ...refusal, until: PASS }], async () => ({}));
  assert.equal(mergeButton(waiting.tree).props.disabled, true, "새 응답 전에 merge 가 다시 켜졌다");
  const reread = renderPanel({ ...PASS }, [undefined, undefined, undefined, { ...refusal, until: PASS }], async () => ({}));
  assert.equal(mergeButton(reread.tree).props.disabled, false, "새 응답이 와도 풀리지 않는다");

  const fresh = renderPanel({ ...PASS, gateHash: `sha256:${"c".repeat(64)}` }, [undefined, undefined, undefined, refusal], async () => ({}));
  assert.match(textOf(fresh.tree), /합쳐도 돼요/);
  assert.equal(mergeButton(fresh.tree).props.disabled, false);
});

test("ORB-252 화면: 사람 검토 기록 요청도 같은 거절 처리, merge 뒤엔 '빨리 감기로 맞춰요' 안내를 보이지 않고 조사는 'branch 가'", () => {
  const s = ui("components/merge-gate.tsx");
  assert.match(s, /guard\(f, post\(`\$\{base\}\/human-review`/);
  assert.match(s, /guard\(f, post<MergeResult>\(`\$\{base\}\/merge`/);
  assert.match(s, /\{g\.checkedOut && !merged && !nothing && \(/); // ORB-328: 합칠 것이 없을 때도 숨김(병합 뒤 숨김은 그대로)
  assert.doesNotMatch(s, /\{branch\}<\/b> 가 |\) \} 가 /);
  const merged = renderPanel({ ...PASS, verdict: "HOLD", blockers: [{ code: "ALREADY_MERGED", message: "x" }], checkedOut: { path: "/w", clean: true }, mergedRecord: { targetRef: "refs/heads/main", newOid: "9".repeat(40), at: "2026-11-15T00:00:00Z" } }, [], async () => ({}));
  assert.doesNotMatch(textOf(merged.tree), /merge 하면 그 폴더도/);
});

// ── 화면: 결정 카드 ──

test("ORB-252 결정할 변경 없음: merge 된 변경·빈 변경(base = head)", () => {
  assert.equal(decision.noDecisionOf({ head: "a", base: "b" }, true), "merged");
  assert.equal(decision.noDecisionOf({ head: "a", base: "a" }, false), "empty");
  assert.equal(decision.noDecisionOf({ head: "a", base: "b" }, false), null);
  assert.match(decision.NO_DECISION_TEXT.empty.title, /결정할 변경이 없어요/);
});

/** 저장소 화면을 진짜 소스로 그린다(repo-actions.test.ts 와 같은 방식). */
function renderRepo(view: Record<string, unknown>, extra: Record<string, unknown> = {}, rangeProblem: string | null = null) {
  const card = { available: true, cardId: "card", viewHash: "view", view, latest: null, versions: [], ...extra };
  const module = { exports: {} as Record<string, any> };
  const names = new Proxy({}, { get: (_t, k) => (k === "__esModule" ? false : String(k)) });
  runInNewContext(transformSync(ui("pages/repo.tsx"), { loader: "tsx", format: "cjs", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
    module, exports: module.exports, Fragment: "Fragment",
    jsx: (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]) => ({ type, props: props ?? {}, children }),
    require(name: string) {
      if (name === "react") return { useState: (v: unknown) => [v, () => {}], useRef: (v: unknown) => ({ current: v }), useEffect: () => {} };
      if (name === "cn") return { cn: (...v: unknown[]) => v.filter(Boolean).join(" ") };
      if (name === "@/lib/decision") return decision;
      if (name === "@/lib/one-act-card") return act;
      if (name === "@/lib/merge-gate") return mergeGate;
      if (name === "@/lib/check-help") return checkHelp; // 묶음 B2: ORB-253
      if (name === "@/lib/card-text") return cardText; // 묶음 B2: ORB-254
      if (name === "@/components/card-answers") return cardAnswers((type: unknown, props: any, ...children: unknown[]) => ({ type, props: props ?? {}, children }));
      if (name === "@/hooks/use-api") return { useApi: (path: string | null) => ({ error: null, reload() {}, data: path === null ? undefined : path.endsWith("/card") ? card : path.endsWith("/provenance") ? null : path.includes("merge-gate") ? undefined : { project: { id: "project", name: "프로젝트", repos: [] } } }) };
      if (name === "@/hooks/use-directory") return { useDir: () => ({ leadOf: () => null }) };
      if (name === "@/lib/api") return { enc: encodeURIComponent, post: async () => ({}) };
      if (name === "@/components/provenance") return { ...names, externalOf: () => null };
      if (name === "@/lib/labels") return { recommendLine, ANSWER: {}, STATE: {} };
      if (name === "@/lib/format") return { short: (v: string) => v };
      if (name === "@/lib/store") return { bumpChange() {}, toast() {}, mergeRequests: "merges", sessionStore: {}, useStore: (key: unknown) => key === "merges" ? new Map() : { person: { role: "owner" } } };
      return names;
    },
  });
  return module.exports.RepoPage({ id: "project", root: "root", range: {}, rangeProblem });
}
const VIEW = {
  question: "이 변경을 머지해도 되는지 정해 주세요", base: "a".repeat(40), head: "b".repeat(40), tree: "c", policy: { source: "base", fingerprint: "p" },
  recommend: { answer: "hold", reason: "미확인 항목이 1개 있어요 - 먼저 메워 주세요" }, checks: { state: "PASS", reasons: [] }, ai: { state: "NOT_RUN", findings: [], total: 0 },
  checkedScope: [], gaps: ["AI 리뷰가 없어요"], options: [{ answer: "approve", label: "승인", effect: "x" }],
};

test("ORB-252 화면: 빈 변경(base = head)엔 「결정 카드 받기」·추천·미확인 항목이 없고 '결정할 변경이 없어요'", () => {
  const normal = textOf(renderRepo(VIEW));
  assert.match(normal, /결정 카드 받기/);
  const empty = textOf(renderRepo({ ...VIEW, base: VIEW.head }));
  assert.doesNotMatch(empty, /결정 카드 받기|새 카드 받기/, "빈 변경에 카드 받기가 있다");
  assert.doesNotMatch(empty, /이 변경을 머지해도 되는지/);
  assert.doesNotMatch(empty, /먼저 메워 주세요/);
  assert.match(empty, /결정할 변경이 없어요/);
});

test("ORB-252 E-09: 새 커밋으로 옛 답이 효력을 잃었으면 카드가 없다는 말 옆에 그 이유 한 줄", () => {
  const B = "a".repeat(40);
  assert.equal(decision.priorAnswerNote([], B), null);
  assert.equal(decision.priorAnswerNote([{ answer: null, state: "OPEN", base: B }], B), null);
  const note = decision.priorAnswerNote([{ answer: null, state: "OPEN", base: B }, { answer: "approve", state: "APPLIED", base: B }], B);
  assert.match(note ?? "", /새 커밋으로 변경 내용\(tree\)이 바뀌어 그 답은 이 변경에 쓰이지 않아요/);
  // ORB-290 S37: 관계없는 다른 가지(다른 base)의 답으로는 안내하지 않는다 · base 를 모르면 말하지 않는다.
  assert.equal(decision.priorAnswerNote([{ answer: "reject", state: "APPLIED", base: "b".repeat(40) }], B), null);
  assert.equal(decision.priorAnswerNote([{ answer: "reject", state: "APPLIED", base: B }], null), null);
  // 옛 적용 답(others)이 있는 그 화면에서: 상태 줄은 '카드 없음'이고 '적용됨'처럼 보이지 않는다
  const withOld = renderRepo(VIEW, { others: [{ cardId: "old", version: 1, state: "APPLIED", answer: "approve", tree: "t", head: "h".repeat(40), base: "a".repeat(40), at: "2026-11-15T00:00:00Z" }] });
  const t = textOf(withOld);
  const strip = flat(withOld).find(n => n.type === "StatusStrip");
  assert.match(strip?.props.label ?? "", /아직 결정 카드가 없어요/);
  assert.doesNotMatch(`${strip?.props.label} ${textOf(strip?.children)}`, /적용됨|효력 있음/);
  assert.match(t, /그 답은 이 변경에 쓰이지 않아요/);
});

test("ORB-252 E-10: 열린 카드가 내가 보내지 않은 사이 답해지면 '다른 곳에서 먼저 답했어요' - 내가 보낸 답·다른 카드는 아님", () => {
  const open = { cardId: "c", version: 1, answered: false };
  const answered = { cardId: "c", version: 1, answered: true };
  assert.equal(decision.answeredElsewhere(open, answered, false), true);
  assert.equal(decision.answeredElsewhere(open, answered, true), false, "내 답을 남의 답이라 했다");
  assert.equal(decision.answeredElsewhere(open, { cardId: "d", version: 1, answered: true }, false), false);
  assert.equal(decision.answeredElsewhere(open, { cardId: "c", version: 2, answered: true }, false), false, "새 버전을 답이라 했다");
  assert.equal(decision.answeredElsewhere(null, answered, false), false);
  assert.equal(decision.answeredElsewhere(answered, answered, false), false);
  // (Codex R1) 답 없이 근거만 바뀌어(화면 해시 — view-changed) 열림이 아니게 돼도 답이 아니다: 표시는 답의 유무로만 정한다
  assert.equal(decision.answeredElsewhere(open, { cardId: "c", version: 1, answered: false }, false), false);
  assert.match(decision.ANSWERED_ELSEWHERE, /다른 곳에서 먼저 답했어요/);
  const s = ui("pages/repo.tsx");
  assert.match(s, /if \(answeredElsewhere\(lastMark\.current, nowMark, sentByMe\.current\)\) toast\(ANSWERED_ELSEWHERE, "warn"\);/);
  assert.match(s, /answered: nowLatest !== undefined && nowLatest\.answer !== null/, "알림을 답이 아닌 카드 상태(열림)로 정한다");
  assert.match(s, /onReceipt: ok => \{ sentByMe\.current = ok !== false/);
  assert.match(ui("lib/one-act-card.ts"), /onReceipt\?\.\(null\);[\s\S]*\/card\/answer[\s\S]*finally \{ onReceipt\?\.\(ok\); \}/);
});

test("ORB-252 C-14: 주소의 base 가 커밋 id 가 아니면(base=main) 말없이 버리지 않고 안내 - 범위는 기본으로", () => {
  const h = "b".repeat(40);
  assert.deepEqual(decision.repoRangeOf(h, "main"), {});
  assert.match(decision.rangeProblemOf(h, "main") ?? "", /주소의 base 를 읽지 못했어요/);
  // ORB-290 S58: 맞게 적은 head 도 함께 버렸다고 말한다.
  assert.match(decision.rangeProblemOf(h, "main") ?? "", /주소의 head 도 쓰지 않았어요/);
  assert.doesNotMatch(decision.rangeProblemOf(null, "main") ?? "", /도 쓰지 않았어요/);
  assert.match(decision.rangeProblemOf(null, "main") ?? "", /head·base/);
  assert.equal(decision.rangeProblemOf(h, "a".repeat(40)), null);
  assert.equal(decision.rangeProblemOf(null, null), null);
  assert.match(ui("app.tsx"), /rangeProblem=\{rangeProblemOf\(r\.query\.get\("head"\), r\.query\.get\("base"\)\)\}/);
  assert.match(textOf(renderRepo(VIEW, {}, "주소의 base 를 읽지 못했어요 - x")), /주소의 base 를 읽지 못했어요/);
});
