import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import * as titles from "../../ui/src/lib/work-title.ts";
import { cardTitleText } from "../../ui/src/lib/labels.ts";
import { startCardTitleText } from "../../ui/src/lib/card-text.ts";

const read = (path: string) => readFileSync(new URL(`../../ui/src/${path}`, import.meta.url), "utf8");
const raw = "모니터링: ERROR … …   … path=/api/orders";

test("R9 모니터링 제목의 연속 자리표만 접고 일반 제목과 단일 자리표를 보존해요", () => {
  assert.equal(titles.collapseWorkTitle(raw), "모니터링: ERROR … path=/api/orders");
  for (const title of ["일반 이슈 … …", "모니터링: ERROR id=…/api/…", "모니터링: 요청 실패", "  원래 공백  "]) {
    assert.equal(titles.collapseWorkTitle(title), title);
  }
  assert.equal(titles.workTitleView(raw), "모니터링 /api/orders · ERROR … path=/api/orders");
});

test("R9 이슈 목록 · 상세 · 홈 모니터링 이슈는 표시 제목을 써요", () => {
  assert.match(read("pages/work.tsx"), /function Row[\s\S]+?workTitleView\(w\.title\)/);
  assert.match(read("pages/work.tsx"), /function WorkItemPage[\s\S]+?<PageHeader[^\n]+collapseWorkTitle\(w\.title\)/);
  assert.match(read("pages/home.tsx"), /title="모니터링이 만든 이슈"[\s\S]+?title=\{collapseWorkTitle\(w\.title\)\}/);
});

// 리뷰 d1~d3: 카드 제목 글자에서 이슈 제목의 경계를 추측하면 프로젝트 이름을 바꾸거나 자리표를 남겨요.
// ORB-519: 경계는 서버가 발급 때 실은 구간(display.issue)뿐이에요 - 화면은 짐작하지 않고 그 구간을 글자까지 대조만 해요.
test("R9 범위: 승인 카드 제목은 서버가 실은 구간만 접고, 글자 추측으로 바꾸지 않아요", () => {
  assert.doesNotMatch(read("lib/card-text.ts"), /startCardTitleView/);
  // 시작 카드 링크가 있는 다섯 자리가 모두 같은 함수(cardTitleView · 홈은 startCardTitleText)를 지나요 - 승인 목록 · 상세 · 홈 · 이슈 상세 · 대화 결과(리뷰 d4)
  assert.equal((read("pages/approvals.tsx").match(/title=\{cardTitleView\(a\)\}/g) ?? []).length, 3);
  assert.match(read("pages/home.tsx"), /if \(!i\.run\) return startCardTitleText\(i\.title, i\.titleIssue\);/);
  for (const path of ["pages/work.tsx", "components/work-chat.tsx"]) assert.match(read(path), /\{cardTitleView\(c\)\}/, path);
  // 표시 제목은 이름 안의 자리표를 바꾸지 않아요 - 구간이 없으면 원문 표(조사 띄어쓰기만), 구간이 있으면 그 안만 접어요
  const named = "고객: '모니터링: … …: '일반 이슈 … …'를 ops 에게 위임할까요?";
  assert.equal(startCardTitleText(named, null), "고객: '모니터링: … …: '일반 이슈 … …'를 ops에게 위임할까요?");
  assert.equal(startCardTitleText(named, null), cardTitleText(named));
  assert.equal(startCardTitleText(named, { start: "고객: '모니터링: … …: '".length, text: "일반 이슈 … …" }), "고객: '모니터링: … …: '일반 이슈 … …'를 ops에게 위임할까요?");
  const monitor = "고객: '모니터링: … …: '모니터링: 오류 … …'를 ops 에게 위임할까요?";
  assert.equal(startCardTitleText(monitor, { start: "고객: '모니터링: … …: '".length, text: "모니터링: 오류 … …" }), "고객: '모니터링: … …: '모니터링: 오류 …'를 ops에게 위임할까요?");
});
