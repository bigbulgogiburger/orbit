import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { SHARED_STATUS } from "../../ui/src/lib/labels.ts";

const source = (page: string) => readFileSync(new URL(`../../ui/src/pages/${page}.tsx`, import.meta.url), "utf8");
const subtitles: Record<string, string> = {
  budget: "모델 사용 한도를 정하고 지금까지 쓴 양을 봐요.",
  heartbeat: "에이전트가 언제 깨어나 무엇을 살폈는지 보고, 필요하면 멈춰요.",
  memory: "프로젝트에 쌓인 실행 요약·결정·메모를 찾아봐요.",
  skills: "에이전트가 다시 쓸 절차와 자료를 만들고 켜요.",
  runs: "에이전트가 한 일과 든 비용을 봐요.",
  goals: "큰 목표를 정하고 이슈를 이어 진척을 봐요.",
  settings: "함께 쓰는 사람을 관리하고 누가 무엇을 했는지 봐요.",
  "skill-draft": "대화로 스킬 초안을 만들고 시험과 의견으로 다듬어요.",
};
for (const [page, subtitle] of Object.entries(subtitles)) {
  test(`O3 ${page}: 한 문장 부제와 공용 목록, 금지 모양 없음`, () => {
    const s = source(page);
    assert.ok(subtitle.length <= 80);
    assert.ok(s.includes(`description="${subtitle}"`));
    assert.match(s, /<ListGroup[ >]/);
    assert.match(s, /<ListRow[\s>]/);
    assert.doesNotMatch(s, /text-\[(?:9|10|10\.5|11|11\.5)px\]|rounded-(?:2xl|3xl|4xl|\[2[0-9]px\])|text-brand|bg-brand|\baurora\b|\blift\b|shadow-(?:soft|lift)|shadow-\[var|page-in|backdrop-blur|font-(?:bold|extrabold|black)|radial-gradient|linear-gradient/);
  });
}
test("O3 하트비트: 상태 → 프로젝트 → 정기 점검 → 깨움 기록 → 비상 정지", () => {
  const s = source("heartbeat").split("export function HeartbeatPage")[1]!;
  const positions = ["<StatusStrip", 'title="프로젝트별 담당"', 'title="정기 점검"', 'title={`최근 깨움', "<EstopPanel"].map((x) => s.indexOf(x));
  assert.ok(positions.every((n) => n >= 0));
  assert.deepEqual([...positions].sort((a, b) => a - b), positions);
});
test("O3 만들기는 한 곳, 빈 거르기는 풀 수 있다", () => {
  for (const page of ["memory", "skills", "runs"]) {
    const s = source(page);
    assert.match(s, /<EmptyState onClearFilters=/);
  }
  assert.match(source("memory"), /noteOpen &&/);
  assert.match(source("skills"), /creating &&/);
});
test("O3 예산: 모르는 비용은 수치·여유로 표시하지 않고 정책은 펼쳐 편집", () => {
  const s = source("budget");
  assert.match(s, /확인 못 한 비용 있음/);
  assert.match(s, /unknown \? "확인 못 함"/);
  assert.match(s, /<Field label="한도/);
  // 펼침은 줄 밖 펼치기 버튼(aria-expanded) + 숨는 상세 - summary 안에 링크·버튼을 겹쳐 넣지 않는다(O3a-10). 그린 결과는 bm-o3-render 가 본다.
  assert.match(s, /<div id=\{`policy-\$\{p\.id\}`\}/);
  assert.match(s, /aria-expanded=\{open\} aria-controls=\{detailId\}/);
  assert.match(s, /<div id=\{detailId\} hidden=\{!open\}/);
  assert.doesNotMatch(s, /<summary[^>]*>\s*<ListRow/);
});
test("O3 실행 기록: 서버가 준 후보 범위만 연결하고 비용 원리는 접힘", () => {
  const s = source("runs");
  assert.match(s, /candidateCardHref\(/);
  assert.match(s, /바뀐 내용 보기/);
  assert.match(s, /<Why[^>]*비용/);
});
test("O3 모두 멈춤은 각 화면 머리에서 보인다", () => {
  for (const page of ["budget", "memory", "skills", "settings", "goals", "runs"]) {
    assert.match(source(page), /(?:estop\.now|summary\.estop) === true && <Notice tone="bad"/);
  }
  assert.match(source("skill-draft"), /<StatusStrip[^\n]*tone=\{detail\.estop === true \? "bad"/);
  // ORB-510 R10: 하트비트 띠는 공용 상태 표(TICK_STATE)로 그린다 - 모두 멈춤이면 막힘(bad) 색의 '모두 멈춤'.
  const heartbeat = source("heartbeat");
  assert.match(heartbeat, /<StatusStrip state=\{o\.estop\.on \? "stopped"[^\n]*table=\{TICK_STATE\}/);
  assert.match(heartbeat, /stopped: \{ \.\.\.SHARED_STATUS\.blocked, text: "모두 멈춤" \}/);
  assert.equal(SHARED_STATUS.blocked.tone, "bad");
});
