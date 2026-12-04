// ORB-519 D7 · D8 - 시작 카드 제목의 이슈 구간만 접기.
// 서버가 실은 구간(display.issue · 홈 titleIssue)이 받은 제목과 글자까지 같을 때만 그 구간 안의 연속 자리표를 접는다(R7).
// 프로젝트 · 에이전트 이름은 글자 그대로, 조사 붙임은 cardTitleText(「ops에게」, R8). 값이 없거나 맞지 않으면 원문 표(R9).
// D8 위반 주입은 GUARD:orb519-verify 대조를 끈다 - 「어긋난 구간 안에 자리표가 있는」 사례가 빨강이 된다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import * as cardText from "../../ui/src/lib/card-text.ts";
import { cardTitleText } from "../../ui/src/lib/labels.ts";

const { startCardTitleText, cardTitleView, rewrittenTitle } = cardText;
const read = (path: string) => readFileSync(new URL(`../../ui/src/${path}`, import.meta.url), "utf8");
const MONITOR = "모니터링: ERROR … … … path=/api/orders";
/** 서버가 만드는 시작 카드 제목과 구간(start-card.ts 와 같은 꼴) - head 는 「<프로젝트>: '」. */
const card = (head: string, issue: string, tail = "'를 ops 에게 위임할까요?") => ({ title: `${head}${issue}${tail}`, issue: { start: head.length, text: issue } });

test("D7 구간이 맞으면 이슈 구간의 연속 자리표만 접고, 조사는 「ops에게」로 붙여요", () => {
  const plain = card("shop: '", MONITOR);
  assert.equal(startCardTitleText(plain.title, plain.issue), "shop: '모니터링: ERROR … path=/api/orders'를 ops에게 위임할까요?");
  const twoSpace = card("고객 서울: '", MONITOR);
  assert.equal(startCardTitleText(twoSpace.title, twoSpace.issue), "고객 서울: '모니터링: ERROR … path=/api/orders'를 ops에게 위임할까요?");
  const quoted = card("고객: '서울: '", "모니터링: … …");
  assert.equal(startCardTitleText(quoted.title, quoted.issue), "고객: '서울: '모니터링: …'를 ops에게 위임할까요?");
});

test("D7 프로젝트 · 에이전트 이름 안의 자리표는 그대로예요 - 일반 이슈 구간은 접지 않아요", () => {
  const named = card("고객: '서울: '모니터링: … …: '", "일반 이슈");
  assert.equal(startCardTitleText(named.title, named.issue), "고객: '서울: '모니터링: … …: '일반 이슈'를 ops에게 위임할까요?");
  const both = card("고객: '모니터링: … …: '", "모니터링: 오류 … …", "'를 모니터링: … … 에게 위임할까요?");
  assert.equal(startCardTitleText(both.title, both.issue), "고객: '모니터링: … …: '모니터링: 오류 …'를 모니터링: … …에게 위임할까요?");
  // 200자에서 이슈 안이 잘린 제목(끝 공백 다듬음) - 구간은 앞부분만, 그 안에서만 접어요
  const head = `${"가".repeat(80)}: '`;
  const cut = `모니터링: 오류 ${"… ".repeat(60)}`.slice(0, 200 - head.length).trimEnd();
  assert.equal(startCardTitleText(head + cut, { start: head.length, text: cut }), `${head}모니터링: 오류 …`);
  // D6 의 80자 이름 + 110자 이슈 + NBSP 담당(저장 197자, start 83) - 접을 것도 붙일 조사도 없어 글자 그대로
  const long = `${head}${"나".repeat(110)}'를 A`;
  assert.equal(startCardTitleText(long, { start: 83, text: "나".repeat(110) }), long);
});

test("D7 display 없음 · 다른 카드 종류는 cardTitleText(title) 와 같아요", () => {
  const plain = card("shop: '", MONITOR);
  assert.equal(startCardTitleText(plain.title), cardTitleText(plain.title));
  assert.equal(startCardTitleText(plain.title, null), "shop: '모니터링: ERROR … … … path=/api/orders'를 ops에게 위임할까요?");
  assert.equal(cardTitleView({ title: plain.title, display: null }), "shop: '모니터링: ERROR … … … path=/api/orders'를 ops에게 위임할까요?");
  assert.equal(cardTitleView({ title: plain.title }), cardTitleText(plain.title));
  for (const title of ["운영: '모니터링: 오류 … …' 서버에서 무인 실행을 끌까요?", "shop: 무인 로컬 실행을 끌까요?", "shop: 2026-10 공수 2건(1시간 30분)을 확정할까요?"]) {
    assert.equal(cardTitleView({ title, display: null }), cardTitleText(title), title);
  }
  // 맞는 구간이 실리면 표가 같다
  assert.equal(cardTitleView({ title: plain.title, display: { issue: plain.issue } }), "shop: '모니터링: ERROR … path=/api/orders'를 ops에게 위임할까요?");
});

test("D7 · D8 구간이 받은 제목과 어긋나면 원문 표 그대로 - 잘못 짚은 자리 안에 자리표가 있어도 접지 않아요", () => {
  // 프로젝트 이름이 「운영: '모니터링: 오류 … …」인 제목에 구간이 앞으로 밀려 실린 경우(이름을 바꾼 뒤 · 가림으로 글자가 바뀐 뒤)
  const title = "운영: '모니터링: 오류 … …: '일반 이슈'를 ops 에게 위임할까요?";
  const raw = "운영: '모니터링: 오류 … …: '일반 이슈'를 ops에게 위임할까요?";
  assert.equal(startCardTitleText(title, { start: 0, text: "모니터링: 오류 … …" }), raw);
  assert.equal(startCardTitleText(title, { start: 4, text: "모니터링: 오류 … …" }), raw, "한 칸 어긋남");
  assert.equal(startCardTitleText(title, { start: 5, text: "모니터링: 오류 … … " }), raw, "끝 글자가 다름");
  // 홈 제목 가림이 구간 글자를 바꾸면 대조가 실패해 원문이에요
  const masked = card("shop: '", "모니터링: 토큰 [가림] … …");
  assert.equal(startCardTitleText(masked.title, { start: masked.issue.start, text: "모니터링: 토큰 abc … …" }), "shop: '모니터링: 토큰 [가림] … …'를 ops에게 위임할까요?");
});

test("D7 자리는 0 이상의 정수 · 글은 빈 글이 아닐 때만 대조해요", () => {
  const title = "운영: '모니터링: 오류 … …'를 ops 에게 위임할까요?";
  const raw = cardTitleText(title);
  // 음수는 slice 가 끝에서 세어 「위임할」과 맞아 버린다
  assert.equal(startCardTitleText(title, { start: -6, text: "위임할" }), raw);
  // 5.5 는 slice 가 5 로 내려 이슈 구간과 맞아 버린다
  assert.equal(startCardTitleText(title, { start: 5.5, text: "모니터링: 오류 … …" }), raw);
  assert.equal(startCardTitleText(title, { start: Number.NaN, text: "모니터링: 오류 … …" }), raw);
  assert.equal(startCardTitleText(title, { start: 5, text: "" }), raw);
  assert.equal(startCardTitleText(title, { start: 5, text: "모니터링: 오류 … …" }), "운영: '모니터링: 오류 …'를 ops에게 위임할까요?");
});

test("D7 「카드 원문 보기」: 화면이 제목을 바꿔 보였을 때만 원문을 둬요", () => {
  const folded = card("shop: '", MONITOR);
  assert.equal(rewrittenTitle({ title: folded.title, display: { issue: folded.issue } }), folded.title);
  // 이미 붙은 조사 · 접을 것 없는 이슈 · 구간 어긋남(원문 표가 그대로)이면 원문 칸이 없어요
  const same = "shop: '일반 이슈'를 ops에게 위임할까요?";
  assert.equal(rewrittenTitle({ title: same, display: { issue: { start: 7, text: "일반 이슈" } } }), null);
  assert.equal(rewrittenTitle({ title: same, display: { issue: { start: 0, text: "모니터링" } } }), null);
  assert.equal(rewrittenTitle({ title: same, display: null }), null);
  assert.equal(rewrittenTitle({ title: null }), null);
  // 접지 않아도 원문 표가 조사를 붙이면 원문을 둬요(지금과 같음)
  assert.equal(rewrittenTitle({ title: "shop: '일반 이슈'를 ops 에게 위임할까요?", display: null }), "shop: '일반 이슈'를 ops 에게 위임할까요?");
  assert.match(read("components/card-body.tsx"), /const rawTitle = rewrittenTitle\(a\);/);
});

test("D7 일곱 자리(승인 목록 · 상세 · 홈 · 이슈 상세 · 대화 결과 · ⌘K · 프로젝트)가 같은 함수를 지나요", () => {
  assert.equal((read("pages/approvals.tsx").match(/title=\{cardTitleView\(a\)\}/g) ?? []).length, 3);
  assert.match(read("pages/home.tsx"), /if \(!i\.run\) return startCardTitleText\(i\.title, i\.titleIssue\);/);
  assert.match(read("pages/work.tsx"), /\{cardTitleView\(c\)\}/);
  assert.match(read("components/work-chat.tsx"), /\{cardTitleView\(c\)\}/);
  assert.match(read("components/command-palette.tsx"), /<span className="truncate" title=\{cardTitleView\(a\)\}>\{cardTitleView\(a\)\}<\/span>/);
  assert.match(read("pages/projects.tsx"), /otherApprovals\.map\(\(a\) => <ListRow [^\n]*title=\{cardTitleView\(a\)\}/);
  // 일곱 자리에 원문 표(cardTitleText)를 바로 부르는 곳이 남지 않았어요
  for (const path of ["pages/approvals.tsx", "pages/home.tsx", "pages/work.tsx", "components/work-chat.tsx", "components/command-palette.tsx", "pages/projects.tsx"]) {
    assert.doesNotMatch(read(path), /cardTitleText\((?:a|c|i)\.title\)/, path);
  }
  // 이슈 상세 · 대화 결과의 시작 카드 타입이 서버 display 를 받아요
  assert.match(read("pages/work.tsx"), /startCards: \{[^}]*display\?: /);
  assert.match(read("components/work-chat.tsx"), /startCards: \{[^}]*display\?: /);
});
