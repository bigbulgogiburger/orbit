// ORB-528-2 · 3 - 같은 안내가 두 번 보이던 곳.
// 2: 만료·대체된 승인 카드의 이유가 위 띠와 꺼진 답 버튼 아래(Why)에 두 번 → 띠에 한 번, 버튼은 그 띠 글을 이유로 가리킨다(aria-describedby).
// 3: 결정 대기 카드의 「추천」 이유가 「누르면 이렇게 돼요」 단계 글과 같은 글이면 두 번 → 같으면 한 번, 다르면 둘 다.
// 승인 카드 상세(approvals.tsx) → 답 칸(approval-decision.tsx) → 결정 판(one-act.tsx)을 진짜 소스로 이어 그린다. 훅·공용 부품만 가짜다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import * as adapter from "../../ui/src/lib/one-act-card.ts";
import * as cardText from "../../ui/src/lib/card-text.ts";
import * as concurrent from "../../ui/src/lib/concurrent.ts";
import * as decision from "../../ui/src/lib/decision.ts";
import * as labels from "../../ui/src/lib/labels.ts";
import * as oneAct from "../../ui/src/lib/one-act.ts";
import * as permissions from "../../ui/src/lib/permissions.ts";
import * as plainLib from "../../ui/src/lib/plain.ts";
import * as workTitle from "../../ui/src/lib/work-title.ts";
import { cardBadge } from "../../ui/src/lib/skills.ts";

const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
type Node = { type: unknown; props: Record<string, any>; children: unknown[] };
const jsx = (type: unknown, props: Record<string, any> | null, ...children: unknown[]) => ({ type, props: props ?? {}, children });
const names = new Proxy({}, { get: (_t, k) => (k === "__esModule" ? false : String(k)) });
/** 몇 개만 진짜인 가짜 모듈 - 나머지 이름은 부품 이름 글자(펼침 `...names` 는 Proxy 에 키가 없어 비어 버린다). */
const withNames = (real: Record<string, unknown>) => new Proxy(real, { get: (t, k) => (k in t ? t[k as string] : k === "__esModule" ? false : String(k)) });
const compile = (file: string) => transformSync(read(file), { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code;

/** 트리를 편다 - 같은 파일 안 함수 부품(OneAct·SubjectLine)은 그려서 들어가고, 이름만 있는 가짜 부품은 그대로 둔다. */
function nodes(v: unknown): Node[] {
  if (Array.isArray(v)) return v.flatMap(nodes);
  if (!v || typeof v !== "object" || !("children" in v)) return [];
  const n = v as Node;
  if (typeof n.type === "function") return nodes((n.type as (p: unknown) => unknown)({ ...n.props, children: n.children }));
  return [n, ...n.children.flatMap(nodes)];
}
/** 사람이 보는 글 - 글 조각과 가짜 `Why` 의 `why` 값(진짜 Why 는 그 값을 그린다). */
function shownTexts(tree: unknown): string[] {
  const out: string[] = [];
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (typeof v === "string" || typeof v === "number") { out.push(String(v)); return; }
    if (!v || typeof v !== "object" || !("children" in v)) return;
    const n = v as Node;
    if (typeof n.type === "function") return walk((n.type as (p: unknown) => unknown)({ ...n.props, children: n.children }));
    if (n.type === "Why" && typeof n.props.why === "string" && n.props.why) out.push(n.props.why);
    n.children.forEach(walk);
  };
  walk(tree);
  return out;
}
const count = (texts: readonly string[], needle: string) => texts.filter((t) => t.includes(needle)).length;

/** 승인 카드 상세 - 진짜 approvals.tsx. */
function approvalPage(a: Record<string, unknown>, role = "owner", work: { id: string; title: string }[] = []) {
  const module = { exports: {} as Record<string, any> };
  runInNewContext(compile("ui/src/pages/approvals.tsx"), {
    module, exports: module.exports, Fragment: "Fragment", jsx,
    require(name: string) {
      if (name === "react") return { useRef: (v: unknown) => ({ current: v }), useEffect() {}, useState: (v: unknown) => [v, () => {}] };
      if (name === "cn") return { cn: (...v: unknown[]) => v.filter(Boolean).join(" ") };
      if (name === "@/lib/plain") return plainLib;
      if (name === "@/lib/decision") return decision;
      if (name === "@/lib/concurrent") return concurrent;
      if (name === "@/lib/skills") return { cardBadge };
      if (name === "@/lib/labels") return labels;
      if (name === "@/lib/card-text") return cardText;
      if (name === "@/lib/work-title") return workTitle;
      if (name === "@/components/approval-decision") return withNames({ useObserveExecutionBlock: () => ({ reason: null }) });
      if (name === "@/hooks/use-api") return {
        useApi: (path: string | null) => path === null ? { data: undefined, error: null, reload() {} }
          : path.startsWith("/api/approvals?") ? { data: { approvals: [] }, error: null, reload() {} }
            : path.startsWith("/api/approvals/") ? { data: a, error: null, reload() {} } : { data: undefined, error: null, reload() {} },
      };
      if (name === "@/hooks/use-directory") return {
        useDir: () => ({ projectOf: () => undefined, agentOf: () => undefined, leadOf: () => undefined, work, attention: { items: [], summary: { estop: false } } }),
      };
      if (name === "@/lib/store") return { bumpChange() {}, toast() {}, sessionStore: {}, useStore: () => ({ person: { role } }) };
      if (name === "@/lib/api") return { enc: encodeURIComponent, post: async () => ({}) };
      return names;
    },
  });
  return module.exports.ApprovalPage({ id: String(a.id) });
}

/** 답 칸 - 진짜 approval-decision.tsx. 가짜 DecidePanel 대신 진짜 one-act.tsx 의 DecidePanel 을 꽂는다. */
function approvalDecision(card: Record<string, unknown>, extra: Record<string, unknown>, role = "owner") {
  const panel = oneActModule().DecidePanel;
  const module = { exports: {} as Record<string, any> };
  runInNewContext(compile("ui/src/components/approval-decision.tsx"), {
    module, exports: module.exports, Fragment: "Fragment", jsx,
    require(name: string) {
      if (name === "react") return { useState: (v: unknown) => [v, () => {}], useEffect: () => {}, useRef: (v: unknown) => ({ current: v }) };
      if (name === "@/components/one-act") return { DecidePanel: panel };
      if (name === "@/hooks/use-api") return { useNow: () => Date.now(), useApi: () => ({ error: null }) };
      if (name === "@/lib/api") return { enc: encodeURIComponent };
      if (name === "@/lib/decision") return decision;
      if (name === "@/lib/card-text") return cardText;
      if (name === "@/lib/deploy-text") return { deployRequestBody: () => "배포를 한 번 요청해요." };
      if (name === "@/lib/labels") return labels;
      if (name === "@/lib/permissions") return permissions;
      if (name === "@/lib/store") return { useStore: () => ({ person: { role } }), showFail() {} };
      if (name === "@/lib/one-act-card") return adapter;
      return names;
    },
  });
  return module.exports.ApprovalDecision({ card, refresh() {}, ...extra });
}

/** 결정 판 - 진짜 one-act.tsx(훅은 첫 그림만). */
function oneActModule(): { DecidePanel: (p: unknown) => unknown } {
  const module = { exports: {} as Record<string, any> };
  const react = {
    useState: (v: unknown) => [typeof v === "function" ? (v as () => unknown)() : v, () => {}],
    useRef: (v: unknown) => ({ current: v }), useId: () => "local-why", useEffect() {}, useLayoutEffect() {},
  };
  runInNewContext(compile("ui/src/components/one-act.tsx"), {
    module, exports: module.exports, Fragment: "Fragment", jsx, setInterval, clearInterval,
    require(name: string) {
      if (name === "react") return react;
      if (name === "cn") return { cn: (...v: unknown[]) => v.filter(Boolean).join(" ") };
      if (name === "@/lib/one-act") return oneAct;
      if (name === "@/lib/store") return { useStore: () => null, sessionChangeStore: {} };
      return names;
    },
  });
  return module.exports as { DecidePanel: (p: unknown) => unknown };
}

const OPTIONS = [
  { answer: "approve", label: "승인", effect: "a" },
  { answer: "reject", label: "거절", effect: "r" },
];
const base = { id: "apr-1", cardId: "crd-1", version: 1, viewHash: "h1", body: "", answer: null, answeredAt: null, appliedAt: null, recommend: null, options: OPTIONS, canAnswer: true, canApply: true, createdBy: "pm", createdAt: "2026-12-04T00:00:00.000Z" };
const ENDED = [
  { name: "배포 카드 기한 만료(owner)", card: { ...base, kind: "deploy", status: "expired", expiredReason: "deadline", projectId: "prj-1", payload: { targetId: "dt-1" }, title: "live: Jenkins 배포 요청", expiresAt: "2026-12-04T00:20:00.000Z" }, role: "owner" },
  { name: "예산 카드 대체(owner)", card: { ...base, kind: "budget-raise", status: "superseded", expiredReason: "view-changed", projectId: null, payload: {}, title: "예산 한도 올리기" }, role: "owner" },
  { name: "적용 권한 없는 사람의 만료 카드", card: { ...base, kind: "unattended-local", status: "expired", expiredReason: "deadline", projectId: "prj-1", payload: { allow: true }, title: "무인 실행 허용", canApply: false, canAnswer: false }, role: "approver" },
  { name: "viewer 의 만료 카드", card: { ...base, kind: "deploy", status: "expired", expiredReason: "CARD_EXPIRED", projectId: "prj-1", payload: {}, title: "live: Jenkins 배포 요청", canApply: false, canAnswer: false }, role: "viewer" },
];

/** 상세 화면 한 장을 끝까지 그린다: 띠 · 답 칸이 받은 id · 결정 판. */
function endedScreen(card: Record<string, any>, role: string) {
  const page = approvalPage(card, role);
  const pageNodes = nodes(page);
  const answer = pageNodes.find((n) => n.type === "ApprovalDecision");
  assert.ok(answer, "답 칸이 없다");
  const panel = approvalDecision(card, { endedReasonId: answer.props.endedReasonId }, role);
  return { page, pageNodes, answer, panel, panelNodes: nodes(panel) };
}

test("ORB-528-2 만료·대체 카드 상세: 끝난 이유가 화면에 한 번만 보인다(띠), 버튼 아래 Why 로 다시 쓰지 않는다", () => {
  for (const { name, card, role } of ENDED) {
    const reason = cardText.endedCardView(card)!.text;
    const { page, panel } = endedScreen(card, role);
    const texts = [...shownTexts(page), ...shownTexts(panel)];
    assert.equal(count(texts, reason), 1, `${name}: '${reason}' 가 ${count(texts, reason)}번 보인다`);
    assert.equal(count(shownTexts(page), "이 카드는 끝났어요. " + reason), 1, `${name}: 띠에 이유가 없다`);
  }
});

test("ORB-528-2 꺼진 답 버튼의 aria-describedby 는 띠의 이유 글 id - 이유를 들을 수 있는 길은 그대로", () => {
  for (const { name, card, role } of ENDED) {
    const { pageNodes, answer, panelNodes } = endedScreen(card, role);
    const strip = pageNodes.find((n) => n.type === "StatusStrip")!;
    const span = nodes(strip.children).find((n) => n.type === "span" && typeof n.props.id === "string");
    assert.ok(span, `${name}: 띠 이유 글에 id 가 없다`);
    assert.equal(answer.props.endedReasonId, span.props.id, `${name}: 답 칸이 띠 id 를 받지 않았다`);
    const buttons = panelNodes.filter((n) => n.type === "Button");
    assert.ok(buttons.length > 0, `${name}: 답 버튼이 없다`);
    for (const b of buttons) {
      assert.equal(b.props.disabled, true, `${name}: 끝난 카드의 버튼이 켜져 있다(fail-closed)`);
      assert.equal(b.props["aria-describedby"], span.props.id, `${name}: 버튼이 띠 글을 가리키지 않는다`);
    }
    assert.equal(panelNodes.filter((n) => n.type === "Why" && n.props.why).length, 0, `${name}: 버튼 아래에 이유 줄이 또 있다`);
  }
});

test("ORB-528-2 띠가 없는 카드(열린 카드 · 적용된 배포 카드)에는 id 를 넘기지 않아 지금처럼 버튼 아래에 이유가 보인다", () => {
  // 열린 카드: id 없음, 꺼진 버튼은 자기 Why 를 가리킨다
  const open = { ...base, kind: "unattended-local", status: "open", projectId: "prj-1", payload: { allow: true }, title: "무인 실행 허용" };
  const openPage = nodes(approvalPage(open, "viewer"));
  assert.equal(openPage.find((n) => n.type === "ApprovalDecision")!.props.endedReasonId, undefined);
  assert.equal(openPage.filter((n) => n.type === "span" && n.props.id).length, 0, "열린 카드 띠에 id 가 붙었다");
  const openPanel = nodes(approvalDecision(open, {}, "viewer"));
  const why = openPanel.find((n) => n.type === "Why" && n.props.why);
  assert.ok(why, "viewer 의 열린 카드에 버튼 이유가 사라졌다");
  for (const b of openPanel.filter((n) => n.type === "Button" && n.props.disabled)) assert.equal(b.props["aria-describedby"], why.props.id);
  // 적용된 배포 카드: 띠 대신 DeployApproval - id 없음
  const deployed = { ...base, kind: "deploy", status: "applied", answer: "approve", appliedAt: "2026-12-04T00:01:00.000Z", projectId: "prj-1", payload: {}, title: "live: Jenkins 배포 요청" };
  const deployedPage = nodes(approvalPage(deployed));
  assert.ok(deployedPage.some((n) => n.type === "DeployApproval"));
  assert.equal(deployedPage.find((n) => n.type === "ApprovalDecision")!.props.endedReasonId, undefined);
  // 답 칸은 끝난 카드에서만 id 를 쓴다 - 열린 카드에 잘못 넘어와도 버튼은 자기 이유를 가리킨다
  const stray = nodes(approvalDecision(open, { endedReasonId: "approval-ended-reason" }, "viewer"));
  assert.ok(stray.some((n) => n.type === "Why" && n.props.why), "열린 카드인데 이유 줄이 없다");
  for (const b of stray.filter((n) => n.type === "Button" && n.props.disabled)) assert.notEqual(b.props["aria-describedby"], "approval-ended-reason");
  // 소스: 띠 글 · 답 칸 · 판정은 그대로
  const page = read("ui/src/pages/approvals.tsx");
  assert.match(page, /: <span id=\{endedReasonId\}>\{"이 카드는 끝났어요\. " \+ \(endedView\?\.text \?\? ""\)\}<\/span>\}/);
  assert.match(page, /endedReasonId=\{endedView \? endedReasonId : undefined\}/);
  const choices = read("ui/src/components/approval-decision.tsx");
  assert.match(choices, /const endedWhyId = card\.status === "expired" \|\| card\.status === "superseded" \? endedReasonId : undefined;/);
  assert.match(choices, /disabledReason=\{session\?\.person\.role === "viewer" \|\| endedWhyId \? primary\.disabledReason : undefined\} disabledReasonId=\{endedWhyId\}/);
  assert.match(read("ui/src/lib/one-act-card.ts"), /const ended = endedCardView\(card\);\n {2}if \(ended !== null\) return ended\.text;/, "판정 approvalDecisionWhy 를 바꾸지 않는다");
});

// 착수 카드 '시작' 선택지 효과(서버 원문, 카드 확인값에 든 글이라 서버는 그대로) - 화면은 card-text 표로 바꿔 보인다.
const START_APPROVE_EFFECT = /\{ answer: "approve", label: "시작", effect: "([^"]+)" \}/.exec(read("src/delegate/start-card.ts"))?.[1] ?? "";
const startCard = (fields: Record<string, unknown> = {}) => ({
  ...base, kind: "delegate-start", status: "open", projectId: "prj-1", payload: { workItemId: "work-1" }, recommend: "approve",
  title: "orbit-e2e-app: '모니터링: INFO GET /api/ERROR … …'를 ops-watch에게 위임할까요?",
  options: [
    { answer: "approve", label: "시작", effect: START_APPROVE_EFFECT },
    { answer: "reject", label: "거절", effect: "거절로 기록합니다. 시작하지 않습니다." },
    { answer: "hold", label: "보류", effect: "보류로만 기록합니다. 시작하지 않습니다." },
  ],
  ...fields,
});

test("ORB-528-3 결정 대기 착수 카드: 추천 이유가 「누르면 이렇게 돼요」 단계 글과 같은 글이면 한 번만 보인다(UAT Z35)", () => {
  assert.ok(START_APPROVE_EFFECT, "시험 전제: 착수 카드 '시작' 선택지");
  const said = cardText.effectText(START_APPROVE_EFFECT);
  assert.equal(said, "적용하면 다음 정기 확인 때 이 카드 내용 그대로 위임을 시작해요.", "UAT Z35 가 본 글");
  assert.equal(cardText.reasonText(said), said, "추천 이유는 같은 글을 그대로 돌려준다 - 두 글은 같은 글");
  const tree = approvalDecision(startCard(), {}, "owner");
  const panel = nodes(tree).find((n) => n.type === "section")!;
  assert.ok(nodes(tree).some((n) => n.type === "p" && shownTexts(n).join("") === "추천 승인"), "추천 머리가 사라졌다");
  assert.equal(count(shownTexts(tree), said), 1, `'${said}' 가 ${count(shownTexts(tree), said)}번 보인다`);
  // 남은 한 번은 계획 단계 줄이다(추천 이유 줄이 아니라)
  const plan = nodes(tree).filter((n) => n.type === "li");
  assert.ok(plan.some((li) => shownTexts(li).includes(said)), "계획 단계에 적용 글이 없다");
  assert.ok(panel);
  // viewer 에게도 같다(Z35 는 viewer 화면)
  assert.equal(count(shownTexts(approvalDecision(startCard(), {}, "viewer")), said), 1);
});

test("ORB-528-3 추천 이유와 계획 글이 다르면 둘 다 보인다 - 추천이 보류 · 거절이거나 이유가 다른 글일 때", () => {
  // 추천은 보류인데 주 버튼은 승인 - 추천 이유(보류 효과)와 계획(승인 효과)이 다르다
  const hold = approvalDecision(startCard({ recommend: "hold" }), {}, "owner");
  const holdReason = cardText.reasonText(cardText.effectText("보류로만 기록합니다. 시작하지 않습니다."));
  assert.notEqual(holdReason, cardText.effectText(START_APPROVE_EFFECT));
  assert.equal(count(shownTexts(hold), holdReason), 1, "추천 이유가 사라졌다");
  assert.equal(count(shownTexts(hold), cardText.effectText(START_APPROVE_EFFECT)), 1, "계획 글이 사라졌다");
  // 같은 답(승인)이라도 효과 글이 계획과 다르면(배포 승인은 '커밋과 배포 설정을 다시 확인해요') 이유가 보인다
  const deploy = approvalDecision({ ...base, kind: "deploy", status: "open", recommend: "approve", projectId: "prj-1", payload: {}, title: "live: Jenkins 배포 요청",
    options: [{ answer: "approve", label: "승인", effect: "적용하면 이 배포를 한 번 요청할 수 있어요." }, { answer: "reject", label: "거절", effect: "요청하지 않아요." }] }, {}, "owner");
  assert.equal(count(shownTexts(deploy), "적용하면 이 배포를 한 번 요청할 수 있어요."), 1, "다른 글인데 추천 이유가 숨었다");
  // 소스: 가이드 글자 그대로의 조건과 표지 - 추천 이유는 계획에 같은 글이 없을 때만 그린다
  const shared = read("ui/src/components/one-act.tsx");
  assert.ok(shared.includes("recommendation.reason && !choice.plan.some((line) => line.text === recommendation.reason) // GUARD:orb528-rec"), "GUARD:orb528-rec 줄이 가이드 글자와 다르다");
  assert.match(shared, /\/\/ GUARD:orb528-rec\n\s+&& <p className="text-\[13px\] leading-\[18px\] text-muted-foreground">\{recommendation\.reason\}<\/p>\}/);
});

test("ORB-524 K3 승인 카드 기록 '결정 대상': 모니터링 이슈 제목의 자리표 '… …' 를 접어 보인다(원문은 풍선)", () => {
  // 서버 행동 카드의 대상 = <이슈 id>:<소스 id>:<행동> - 이슈 이름은 nameOf 가 이슈 목록에서 찾는다
  const subjectOf = (title: string) => {
    const key = "work-mwz02abc-12345678:src-mwz02abc-1:restart";
    const card = { ...base, kind: "observe-action", status: "open", projectId: "prj-1", subjectKey: key, payload: {}, title: "aws-prod: restart 실행할까요?" };
    const page = nodes(approvalPage(card, "owner", [{ id: "work-mwz02abc-12345678", title }]));
    const kv = page.find((n) => n.type === "KV" && Array.isArray(n.props.rows) && n.props.rows.some((r: unknown) => Array.isArray(r) && r[0] === "결정 대상"))!;
    const subject = (kv.props.rows as [string, unknown][]).find((r) => Array.isArray(r) && r[0] === "결정 대상")![1];
    return { key, text: shownTexts(subject).join(""), title: nodes(subject)[0]!.props.title };
  };
  const folded = subjectOf("모니터링: INFO GET /api/ERROR-UAT49r2-z02 … … (우선순위 P2)");
  assert.match(folded.text, /ERROR-UAT49r2-z02 … \(우선순위 P2\)/, folded.text);
  assert.doesNotMatch(folded.text, /… …/, "자리표가 접히지 않았다");
  assert.match(folded.text, /aws-prod/);
  assert.equal(folded.title, folded.key, "원문 풍선(subjectKey)은 그대로");
  // 모니터링 이슈가 아니면 제목 그대로(접기는 '모니터링: ' · '관측: ' 제목만)
  assert.match(subjectOf("주문 서버 재시작 … … 필요").text, /재시작 … … 필요/);
});
