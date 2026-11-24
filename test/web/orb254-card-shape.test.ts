// ORB-254 — 결정 카드(저장소 변경)와 승인 카드가 같은 부품으로 같은 모양: 답 순서(승인 마지막)·적용 자리(맨 위 오른쪽 줄)·추천 모양.
// 카드 안 말투는 해요체(서버 카드 화면 해시에 든 글은 화면에서만 바꿔 보인다), 종류 표지는 요청 방향에 맞게, 적용 확인창은 누른 낱말로.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { requestUnattendedLocal } from "../../src/approvals/kinds.ts";
import { whenText } from "../../src/approvals/brain-permission.ts";
import { createProject } from "../../src/org/projects.ts";
import * as decision from "../../ui/src/lib/decision.ts";
import { APPROVAL_KIND } from "../../ui/src/lib/labels.ts";
import { cardAnswers, cardText } from "../helpers/card-answers-mock.ts";
import { cleanup, memApp } from "./helpers.ts";

test.after(cleanup);

const src = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
type Node = { type: unknown; props: Record<string, any>; children: unknown[] };
const jsx = (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]) => ({ type, props: props ?? {}, children });
const nodes = (v: unknown): Node[] => (Array.isArray(v) ? v.flatMap(nodes) : v && typeof v === "object" && "children" in v ? [v as Node, ...(v as Node).children.flatMap(nodes)] : []);
const text = (v: unknown): string => (Array.isArray(v) ? v.map(text).join("") : v && typeof v === "object" && "children" in v ? text((v as Node).children) : typeof v === "string" ? v : "");

const OPTS = [
  { answer: "approve", label: "승인", effect: "a" },
  { answer: "reject", label: "거절", effect: "r" },
  { answer: "hold", label: "보류", effect: "h" },
];

test("ORB-254 공통 답 선택지: 승인이 마지막(거절·보류·승인), 추천한 답의 줄에만 '추천' 표지 - 단추는 카드가 넘긴 것 그대로", () => {
  const { answerOptions } = cardAnswers(jsx);
  const tree = answerOptions(OPTS, "hold", (o: { answer: string }) => ({ type: "BTN", props: { answer: o.answer }, children: [] }));
  const btns = nodes(tree).filter((n) => n.type === "BTN").map((n) => n.props.answer);
  assert.deepEqual(btns, ["reject", "hold", "approve"], "승인이 마지막이 아니다");
  const tags = nodes(tree).filter((n) => n.type === "Tone" && text(n) === "추천");
  assert.equal(tags.length, 1);
  // 표지는 추천한 답(보류)의 줄 안에 있다 - 다른 답 줄에는 없다
  const rows = nodes(tree).filter((n) => typeof n.props.key === "string");
  assert.deepEqual(rows.filter((r) => nodes(r).some((n) => n.type === "Tone" && text(n) === "추천")).map((r) => r.props.key), ["hold"]);
  // 줄마다 답 이름 · 적용하면 일어나는 일 · 단추 하나
  for (const r of rows) assert.equal(nodes(r).filter((n) => n.type === "BTN").length, 1);
  // 두 선택지여도 승인이 오른쪽(마지막)
  assert.deepEqual(nodes(answerOptions(OPTS.slice(0, 2), null, (o: { answer: string }) => ({ type: "BTN", props: { answer: o.answer }, children: [] }))).filter((n) => n.type === "BTN").map((n) => n.props.answer), ["reject", "approve"]);
});

test("ORB-254 두 카드가 같은 부품을 같은 자리에 쓴다 - 적용 줄은 카드 맨 위, 추천은 '추천'+칩+이유, 답은 공통 선택지", () => {
  const repo = src("ui/src/pages/repo.tsx");
  const appr = src("ui/src/pages/approvals.tsx");
  // 적용 줄: 카드 띠 바로 다음(맨 위), 오른쪽 정렬 부품
  const top = (s: string, label: string) => {
    const at = s.indexOf(`aria-label="${label}"`);
    const head = s.slice(at, at + 600);
    assert.match(head, /<ApplyRow>/, `${label} 카드의 적용 줄이 맨 위에 없다`);
  };
  top(repo, "결정 카드");
  assert.match(appr, /<StatusStrip[^]*?action=\{applyAction \?\? /);
  assert.match(appr, /const applyAction = applyTarget !== null \? \(\s*<ApplyRow>/);
  assert.match(src("ui/src/components/card-answers.tsx"), /<div className="flex flex-wrap items-start justify-end gap-2" data-testid="apply-row">/);
  // 추천: 같은 부품
  assert.match(repo, /recommendVisible\(st\) && <ListRow/);
  assert.match(repo, /reasonText\(v\.recommend\.reason, v\.ai\)/); // ORB-432: 같은 카드의 AI 리뷰를 같이 넘긴다
  assert.match(src("ui/src/components/card-answers.tsx"), /recommend === o\.answer && <Tone/);
  assert.doesNotMatch(appr, /<b>추천: <\/b>/, "승인 카드에 옛 '추천: 보류' 맨 글이 남았다");
  // 답: 같은 부품(각자 grid·approveLast 를 따로 쓰지 않는다)
  assert.match(repo, /answerOptions\(v\.options, v\.recommend\.answer, answerButton\)/);
  assert.match(src("ui/src/components/card-answers.tsx"), /effectText\(o\.effect\)/);
  assert.match(repo, /const answerButton = \(o: CardOption\) => <ActionButton\s+variant="outline"/);
  assert.doesNotMatch(repo, /danger=\{o.answer === "reject"\}/);
  assert.match(appr, /answerOptions\(a\.options, a\.recommend, \(o\) => \(/);
  for (const s of [repo, appr]) {
    assert.doesNotMatch(s, /approveLast\(/, "공통 부품을 거치지 않고 순서를 따로 정한다");
    assert.doesNotMatch(s, /sm:grid-cols-3/, "옛 3열 grid 가 남았다");
    assert.doesNotMatch(s, /\.filter\([^)]*answer !== "approve"|approvalOptions/, "화면이 답 순서를 따로 정한다");
    assert.match(s, /className=\{ANSWER_BUTTON\}/, "답 단추 모양을 화면마다 따로 적는다");
  }
  // 승인 카드: 긴 본문에 답 단추가 묻히지 않는다(ORB-208) - 넓으면 붙어 다니는 곁칸, 좁으면 상태 줄의 [답하기] 바로 가기
  assert.ok(appr.indexOf("<CardBody a={a}") < appr.indexOf('aria-label="답하기"'));
  assert.match(appr, /lg:sticky lg:top-4/);
  assert.match(appr, /isOpen && a\.canAnswer === true \? <Button size="sm" variant="outline" className="lg:hidden" onClick=\{\(\) => focusSection\("answer-card"\)\}>답하기<\/Button>/);
  assert.match(appr, /<section id="answer-card" tabIndex=\{-1\} aria-label="답하기"/);
  // 결정 화면도 같은 방식
  // 언제 뜨는지(canAnswer || canIssue)와 canIssue 의 뜻까지 고정한다 - 조건을 옛 모양으로 되돌리면 '받으러 가기' 갈래가 죽은 코드가 된다(델타 리뷰 TESTS-2)
  assert.match(repo, /action=\{settling && !moving \? undefined : statusAction \?\? \(canAnswer \|\| canIssue \? <Button size="sm" variant="outline" className="lg:hidden" onClick=\{\(\) => focusSection\("decision-card"\)\}>\{canAnswer \? "답하기" : latest === undefined \? "결정 카드 받으러 가기" : "새 카드 받으러 가기"\}<\/Button> : undefined\)\}/);
  assert.match(repo, /const canIssue = noDecision === null && needIssue\(st\) && st\.kind !== "open" && st\.kind !== "view-changed";/);
  // 뛰어가는 단추의 이름은 도착하는 곳의 단추 이름과 같은 말이다(처음이면 '결정 카드 받기', 옛 카드가 있으면 '새 카드 받기')
  assert.match(repo, /\{latest === undefined \? "결정 카드 받기" : "새 카드 받기"\}/); // 카드를 받기 전에는 도착하는 곳의 이름으로
  // 곁칸 폭은 두 화면이 같다
  for (const s of [repo, appr]) assert.match(s, /lg:grid-cols-\[minmax\(0,1fr\)_280px\]/);
});

test("ORB-254 카드 안 말투 해요체 - 서버 결정 카드 선택지 효과·추천 이유는 화면에서 바꿔 보이고, 모르는 글은 그대로", () => {
  // 서버 선택지 효과 글을 소스에서 직접 읽는다 — 서버 글이 바뀌면 이 시험이 알린다(화면 해시 때문에 서버 글은 그대로 둔다)
  const effects = [...src("src/runner/card.ts").matchAll(/\{ answer: "(?:approve|reject|hold)", label: "[^"]+", effect: "([^"]+)" \}/g)].map((m) => m[1]!);
  assert.equal(effects.length, 3, "시험 전제: 서버 선택지 셋");
  for (const e of effects) {
    const shown = cardText.effectText(e);
    assert.notEqual(shown, e, `바꿔 보이지 않는다: ${e}`);
    assert.doesNotMatch(shown, /니다/, shown);
  }
  assert.equal(cardText.effectText("모르는 효과입니다"), "모르는 효과입니다");
  // 승인 카드 종류마다의 선택지 효과도 — src 전체에서 합니다체 효과 글을 모아 모두 바꿔 보이는지(새 종류가 생기면 알린다)
  const all = new Set<string>();
  const walk = (dir: URL): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) walk(new URL(`${e.name}/`, dir));
      else if (e.name.endsWith(".ts")) for (const m of readFileSync(new URL(e.name, dir), "utf8").matchAll(/effect: "([^"]*니다[^"]*)"/g)) all.add(m[1]!);
    }
  };
  walk(new URL("../../src/", import.meta.url));
  // ORB-432: 승인 카드는 새 카드부터 해요체로 써서 합니다체 효과 글은 확인값에 묶인 결정 카드(3) · 착수 카드(3)만 남는다. 옛 카드 글은 orb432-voice 가 표로 본다.
  assert.ok(all.size >= 6, `시험 전제: 효과 글 ${all.size}개`);
  for (const e of all) assert.doesNotMatch(cardText.effectText(e), /니다/, e);
  assert.equal(cardText.reasonText("검사가 실패했다"), "검사가 실패했어요");
  assert.equal(cardText.reasonText("열린 필수 지적이 3건 있다"), "열린 필수 지적이 3건 있어요");
  assert.equal(cardText.reasonText("빈틈이 2개 있다 — 먼저 메우세요"), "미확인 항목이 2개 있어요 - 먼저 확인해 주세요");
  assert.match(cardText.reasonText("검사 통과·빈틈 없음. 단 AI 지적 없음은 승인 근거가 아니니 내용을 직접 보고 정하세요"), /정해 주세요$/);
  // 서버 추천 이유 글도 소스에서 — 모두 바꿔 보인다
  const card = src("src/runner/card.ts");
  assert.match(card, /reason: checks\.state === "FAILED" \? "검사가 실패했다" : aiView\.requiredOpen > 0 \? `열린 필수 지적이 \$\{aiView\.requiredOpen\}건 있다` : `\$\{humanRejects\[0\]!\.reviewer\.name\} 님이 사람 검토에서 거절했어요`/);
  // 묶음 B2: ORB-252 가 더한 추천 이유(사람 검토 기록 있음)도 해요체로
  assert.match(card, /"검사 통과·사람 검토 기록 있음·빈틈 없음\. 그래도 내용을 직접 보고 정하세요"/);
  assert.equal(cardText.reasonText("검사 통과·사람 검토 기록 있음·빈틈 없음. 그래도 내용을 직접 보고 정하세요"), "검사를 통과했고 사람 검토 기록이 있어요. 따로 확인할 항목이 없어요. 그래도 내용을 직접 보고 정해 주세요");
  assert.match(card, /reason: `빈틈이 \$\{gaps\.length\}개 있다 — 먼저 메우세요`/);
  // 확인창의 효과 글도 해요체로
  // ORB-317: 확인창 본문은 receiptConfirmText(같은 말 두 번 없이) — 그 안에서 효과 글은 effectText 를 지난다
  assert.match(src("ui/src/pages/approvals.tsx"), /confirm=\{receiptConfirmText\(o\.answer, o\.effect\)\}/);
  assert.match(src("ui/src/lib/card-text.ts"), /export function receiptConfirmText\(answer: string, effect: string\): string \{\n  const e = effectText\(effect\);/);
  for (const ans of ["approve", "reject", "hold"]) assert.doesNotMatch(cardText.receiptConfirmText(ans, "접수한 뒤 적용할 때 조건을 다시 확인하고 효과를 냅니다."), /니다/);
});

test("ORB-254 승인 카드: 종류 표지는 요청 방향대로, 무인 실행 카드 본문 해요체, 적용 확인창은 누른 낱말, 적용 뒤 본문은 그때 상황이라고", () => {
  assert.equal(cardText.kindLabel("unattended-local", { allow: false }, APPROVAL_KIND), "이 PC 무인 실행 끄기");
  assert.equal(cardText.kindLabel("unattended-local", { allow: true }, APPROVAL_KIND), "이 PC 무인 실행 허용");
  assert.equal(cardText.kindLabel("budget-raise", {}, APPROVAL_KIND), "예산 한도 올리고 재개");
  assert.equal(cardText.kindLabel("모름", {}, APPROVAL_KIND), "다른 종류 카드");
  assert.equal((src("ui/src/pages/approvals.tsx").match(/kindLabel\(a\.kind, a\.payload, APPROVAL_KIND\)/g) ?? []).length, 3, "목록·열린 카드·상세 모두");
  const app = memApp();
  const p = createProject(app, { name: "말투" }, "t");
  for (const allow of [true, false]) assert.doesNotMatch(requestUnattendedLocal(app, p.id, allow, "t").body, /니다/, `allow=${allow}`);
  // 적용 확인창: '승인' 고정이 아니라 누른 낱말
  const budget = { id: "a", version: 1, kind: "budget-raise", title: "예산", status: "answered", answer: "approve", answeredByName: "주인", answeredAt: null, options: [{ answer: "approve", label: "한도 올리고 재개" }, { answer: "reject", label: "그대로 두기" }] };
  assert.match(decision.approvalApplyText(budget).text, /'한도 올리고 재개'로 접수한 답을 적용해요/);
  assert.match(decision.approvalApplyText({ ...budget, answer: "reject" }).text, /'그대로 두기'로 접수한/);
  assert.match(decision.approvalApplyText({ ...budget, options: undefined }).text, /'승인'으로/, "선택지를 모르면 사전 낱말");
  assert.match(src("ui/src/pages/approvals.tsx"), /\{a\.status === "applied" && <p className="mt-5 text-xs text-pretty text-muted-foreground">\{APPLIED_BODY_NOTE\}<\/p>\}/);
});

test("ORB-254 권한 넓히기 본문의 시각은 'YYYY-MM-DD HH:mm', 모르면 '모름'", () => {
  assert.match(whenText("2026-11-15T07:40:12.000Z"), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  assert.equal(whenText(null), "모름");
  assert.equal(whenText("아님"), "모름");
});
