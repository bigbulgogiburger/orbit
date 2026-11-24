// ORB-330 — 실제와 다른 안내 2곳: 실행 장소 머리 'docker 에 둔 프로젝트만 사람 없는 자동 실행이 열려요'(무인 로컬 허용 카드·두뇌 실행 장소 조건이 빠짐),
// 한도 0 예산을 '계속 멈춤'으로 정했을 때 예산 카드의 꺼진 단추 이유 '창이 끝나면 풀려요'(한도 0 은 다음 창에도 0 ≥ 0 이라 바로 다시 멈춘다 — 승인 카드 설명과 반대).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { keptStoppedWhy } from "../../ui/src/lib/budget-view.ts";

const ui = (p: string): string => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8");
const src = (p: string): string => readFileSync(new URL(`../../src/${p}`, import.meta.url), "utf8");

test("ORB-330 ①② 실행 환경 머리: docker 는 자동 검사, 무인 위임·진단은 모델 실행 환경도 격리여야, 무인 로컬 허용 카드로도 열림 - 카드·확인창과 같은 말", () => {
  const page = ui("pages/exec.tsx");
  const head = /<PageHeader\s+title="실행 환경"\s+description="([^"]+)"/.exec(page)?.[1] ?? "";
  assert.notEqual(head, "");
  assert.doesNotMatch(head, /docker 에 둔 프로젝트만/);
  assert.equal(head, "모델과 검사를 어디서 돌릴지 정해요.");
  // 머리를 한 줄로 줄이면서 세 사실은 '자동 실행이 열리는 조건' 접힘으로 옮겼다 - 확인창(effect) 글만으로 통과하지 않게 그 자리를 고정한다(리뷰 3차)
  const note = /export const EXEC_AUTO_NOTE = "([^"]+)"/.exec(page)?.[1] ?? "";
  assert.match(note, /docker 에 둔 프로젝트는 사람 없는 자동 검사가 열려요/);
  assert.match(note, /무인 위임 · 진단은 모델의 실행 환경도 격리여야 열려요\. 이 PC 무인 실행을 허용하면 이 PC 에서도 열려요\./);
  assert.match(note, /격리는 종류로 정하고, 사람이 고르는 칸이 아니에요/);
  assert.doesNotMatch(note, /docker 에 둔 프로젝트만/);
  assert.match(page, /<summary[^>]*>자동 실행이 열리는 조건<\/summary><Why why=\{EXEC_AUTO_NOTE\} \/>/);
  assert.match(page, /사람 없는 자동 검사\(하트비트\)가 열려요/);
  assert.match(page, /무인 위임·진단은 모델의 실행 환경도 격리여야 열려요/);
  assert.match(page, /격리되어 있지 않아서 이 PC 무인 실행을 허용해야 자동 실행이 열려요\./);
  // 같은 화면 확인창·무인 허용 카드와 같은 말
  assert.match(page, /무인 위임·진단은 모델의 실행 환경도 격리여야 열려요/);
  assert.match(src("approvals/kinds.ts"), /무인 위임·진단은 모델의 실행 환경도 격리여야 열려요/);
  // 규칙 자체(입장 검사)가 머리 말과 같다: 허용 카드면 모두 열림 · 격리 장소면 맡기기·진단은 두뇌 장소도 격리여야
  const gates = src("heartbeat/gates.ts");
  assert.match(gates, /if \(u\.allowLocal\) return \{ ok: true \};/);
  assert.match(gates, /\(r\.kind === "delegate" \|\| r\.kind === "observe-diagnose"\) && !isolatedLocation\(app, brainLocationOf\(app, r\.brain\)\)/);
});

test("ORB-330 ③ 한도 0 을 '계속 멈춤'으로 정하면 꺼진 단추 이유가 '창이 끝나면 풀려요'라고 하지 않는다 - 승인 카드 설명과 같은 말 + 실제 다음 길(창 끝난 뒤 새 카드로 한도 올리기)", () => {
  for (const what of ["hardStop", "delete"] as const) {
    const zero = keptStoppedWhy(what, 0);
    assert.doesNotMatch(zero, /(창|집계 기간)이 끝나면 풀려요|풀린 뒤에 지울 수 있어요/, zero); // GUARD:orb330-limit-zero
    assert.match(zero, /한도가 0 이라 집계 기간이 끝나도/); // ORB-432: 예산 '창' → '집계 기간', '사건' → '멈춤'
    assert.match(zero, /새 승인 카드로 한도를 올/);
    // 한도 > 0 은 예전 문장(창이 끝나면 풀린다 — 맞는 말)
    assert.match(keptStoppedWhy(what, 2), /집계 기간이 끝나(면|) ?풀/); // ORB-432: 창 → 집계 기간(새 글만)
  }
  // 승인 카드 '계속 멈춤' 설명(서버)과 어긋나지 않는다
  assert.match(src("budget/budget.ts"), /"기록만 해요\. 한도가 0 이라 다음 집계 기간이 시작돼도 저절로 풀리지 않아요\."/); // ORB-432: 예산 '창' → '집계 기간', '사건' → '멈춤'
  const page = ui("pages/budget.tsx");
  assert.match(page, /keptStoppedWhy\("hardStop", p\.limit\)/);
  assert.match(page, /keptStoppedWhy\("delete", p\.limit\)/);
  assert.doesNotMatch(page, /"계속 멈춤으로 정한 동안은 지우지 못해요 - (창|집계 기간)이 끝나 풀린 뒤에 지울 수 있어요"/, "화면에 한도 0 을 가르지 않는 문장이 그대로 있다");
});
