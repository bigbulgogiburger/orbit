// ORB-432 긴 줄표는 쓰지 않는다(2026-11-25 사용자 지시: "한국에서는 AI 만 쓴다"). 대신 - 를 쓴다.
// ui/src 와 src 에 남는 긴 줄표는 아래 허용 목록뿐이다. 목록은 줄 번호가 아니라 파일과 글로 적고, 항목마다 까닭을 적는다.
// - 확인값에 묶임: 결정 카드 view 에 들어 viewHash 의 입력이 되는 서버 글, 그리고 그 글을 맞춰 보고 화면 글로 바꾸는 화면 열쇠
// - DB 에 저장된 옛 글 읽기: 저장하고 글자 그대로 다시 비교하는 서버 고정 글, 옛 빌드가 저장한 글을 알아보는 열쇠, 옛 글과 새 글을 둘 다 받는 정규식
// 새 긴 줄표가 들어오면 첫 시험이 깨지고, 허용한 글이 사라지면 둘째 시험이 그 항목을 지우라고 깨진다.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

const DASH = "—";
const BOUND = "확인값에 묶임";
const STORED = "DB 에 저장된 옛 글 읽기";

const ALLOW: Readonly<Record<string, readonly (readonly [snippet: string, why: string])[]>> = {
  "ui/src/lib/card-text.ts": [
    [": 예산 한도에 닿았어요 [—-] (.+)$/", `${STORED} - 예산 멈춤 카드 제목(옛 서버 글)`],
    ["개 있다 — 먼저 메우세요$/", `${BOUND} - runner/card.ts 추천 이유를 화면 글로 바꾸는 열쇠`],
  ],
  "ui/src/lib/check-help.ts": [
    [" — 'orbit check run' 을 다시 해야 한다$/", `${BOUND} - runner/card.ts 빈틈 글의 열쇠`],
    ["검사 영수증이 없다 — 'orbit check run' 이 필요하다$/", `${BOUND} - runner/card.ts 빈틈 글의 열쇠`],
    ["\"AI 리뷰가 없다 — 머지 게이트는 AI 리뷰나 사람 검토 기록을 요구한다\"", `${BOUND} - runner/card.ts 빈틈 글의 열쇠`],
    [" — 리뷰어를 바꿔도 가려지지 않는다$/", `${BOUND} - runner/card.ts 빈틈 글의 열쇠`],
    ["\"사람 검토 기록의 신원이 확인되지 않았어요 — 리뷰로 쓸 수 없어요\"", `${BOUND} - runner/card.ts 빈틈 글의 열쇠`],
  ],
  "ui/src/lib/labels.ts": [["(?:[—-]", `${STORED} - 실행 결과 요약 앞머리(옛 글과 새 글 둘 다)`]],
  "ui/src/lib/plain.ts": [["body.search(/ [—-] /)", `${STORED} - 알림 본문 앞말과 이유 사이`]],
  "ui/src/lib/run-text.ts": [
    ["\"입장 검사에서 막혔다 — 일감은 할 일로 남는다\"", `${STORED} - 옛 빌드 run 요약 표의 열쇠`],
    ["보안 샌드박스가 아니다 — 두뇌는 내 OS 계정 권한으로 돈다\"", `${STORED} - 옛 빌드 run 요약(표의 열쇠 · 걷어 낼 고지)`],
    ["[\" - \", \" — \"]", `${STORED} - 저장된 요약 끝 고지 앞 구분자`],
    ["을 제안(?:했다 — 승인 카드를 적용해야 켜진다|했어요 [—-] 승인 카드를", `${STORED} - 옛 스킬 제안 요약`],
    ["head.split(/ [—-] /)", `${STORED} - 저장된 요약 머리 자르기`],
    ["(?:[—·-]", `${STORED} - 저장된 요약 머리 뒤 구분자`],
    ["replace(/^못 읽음 [—-] /", `${STORED} - 저장된 모니터링 실패 이유`],
    ["(?:^|[—-] |: |", `${STORED} - 저장된 글 속 코드 찾기`],
    ["`(^|[—-] |: )", `${STORED} - 저장된 글 속 코드 떼기`],
  ],
  "ui/src/lib/channel-text.ts": [["/^보내는 중 — 결과를 아직 몰라요/", `${STORED} - gateway/deliver.ts IN_FLIGHT 를 화면에서 - 로`]],
  "ui/src/pages/home.tsx": [[") [—-] 결과를 믿지 않아요", `${STORED} - 저장된 알림 본문`]],
  "ui/src/pages/observe.tsx": [["replace(/^못 읽음 [—-] /", `${STORED} - 저장된 모니터링 실패 이유`]],
  "ui/src/pages/work.tsx": [["\"ESTOP 중 대기 — 모두 멈춤을 풀면 다음 틱에 시작\"", `${STORED} - delegate/start-card.ts ESTOP_WAIT 와 글자까지 같아야 한다`]],
  "src/budget/ledger.ts": [
    ["\"ORB-223 두뇌 없는 관측 run — 쓴 것 없음(none), 실행 횟수 아님\"", `${STORED} - cost_event_fixes.reason 에 저장하고 SQL 로 비교`],
    ["\"ORB-235 배포 run — 두뇌 실행이 아님, 쓴 것 없음(none)·실행 횟수 아님\"", `${STORED} - cost_event_fixes.reason 에 저장하고 SQL 로 비교`],
  ],
  "src/delegate/start-card.ts": [["\"ESTOP 중 대기 — 모두 멈춤을 풀면 다음 틱에 시작\"", `${STORED} - delegate_queue.result 에 저장하고 비교`]],
  "src/gateway/deliver.ts": [["\"보내는 중 — 결과를 아직 몰라요(다시 보내지 않아요)\"", `${STORED} - notification_deliveries.detail 에 저장하고 비교`]],
  "src/notify/notify.ts": [["`(^|[—-] )(", `${STORED} - 저장된 알림 본문 속 코드`]],
  "src/observe/index.ts": [["replace(/^못 읽음 [—-] /", `${STORED} - 저장된 모니터링 실패 이유`]],
  "src/observe/operations.ts": [["replace(/^못 읽음 [—-] /", `${STORED} - 저장된 모니터링 실패 이유`]],
  "src/observe/transport.ts": [["\"못 읽음 — 서버 지문을 먼저 확인하세요\"", `${STORED} - 옛 빌드가 저장한 지문 확인 전 글`]],
  "src/runner/card.ts": [
    ["\"검사 영수증이 없다 — 'orbit check run' 이 필요하다\"", `${BOUND} - 카드 view 의 빈틈`],
    ["}) — 'orbit check run' 을 다시 해야 한다`", `${BOUND} - 카드 view 의 빈틈`],
    ["\"사람 검토 기록의 신원이 확인되지 않았어요 — 리뷰로 쓸 수 없어요\"", `${BOUND} - 카드 view 의 빈틈`],
    ["\"AI 리뷰가 없다 — 머지 게이트는 AI 리뷰나 사람 검토 기록을 요구한다\"", `${BOUND} - 카드 view 의 빈틈`],
    ["건 — 리뷰어를 바꿔도 가려지지 않는다`", `${BOUND} - 카드 view 의 빈틈`],
    ["개 있다 — 먼저 메우세요`", `${BOUND} - 카드 view 의 추천 이유`],
  ],
  "src/tracker/export.ts": [[") [—-] Orbit 화면 #", `${STORED} - 트래커에 이미 적힌 표지`]],
};

const read = (rel: string): string => readFileSync(new URL(`../../${rel}`, import.meta.url), "utf8");
const count = (text: string, part: string): number => text.split(part).length - 1;
function files(root: string): string[] {
  const out: string[] = [];
  const walk = (rel: string): void => {
    for (const e of readdirSync(new URL(`../../${rel}`, import.meta.url), { withFileTypes: true })) {
      if (e.isDirectory()) walk(`${rel}${e.name}/`);
      else out.push(`${rel}${e.name}`);
    }
  };
  walk(root);
  return out;
}

test("ORB-432 ui/src 와 src 의 긴 줄표는 허용 목록에만 있다 - 새로 넣으면 깨진다", () => {
  const all = [...files("ui/src/"), ...files("src/")];
  assert.ok(all.length > 300, `시험 전제: 훑은 파일 ${all.length}개`);
  const extra: string[] = [];
  for (const f of all) {
    const text = read(f);
    const n = count(text, DASH);
    const allowed = (ALLOW[f] ?? []).reduce((sum, [snippet]) => sum + count(text, snippet) * count(snippet, DASH), 0);
    if (n !== allowed) extra.push(`${f}: 긴 줄표 ${n}개 중 허용 ${allowed}개`);
  }
  assert.deepEqual(extra, []);
});

test("ORB-432 긴 줄표 허용 목록에 죽은 항목이 없다 - 파일과 글이 있고, 까닭이 적혀 있다", () => {
  for (const [f, entries] of Object.entries(ALLOW)) {
    const text = read(f);
    for (const [snippet, why] of entries) {
      assert.ok(snippet.includes(DASH), `${f}: 긴 줄표가 없는 항목 ${snippet}`);
      assert.ok(count(text, snippet) > 0, `${f}: 허용한 글이 없어졌다 - 목록에서 지운다: ${snippet}`);
      assert.match(why, new RegExp(`^(${BOUND}|${STORED}) - .+`), `${f}: 까닭이 없다: ${snippet}`);
    }
  }
});
