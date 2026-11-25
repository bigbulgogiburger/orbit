// ORB-223 - 배포 입장(ESTOP·예산)에서 막힌 코드는 화면에 코드 대신 쉬운 한국어와 갈 길(예산 화면)로 보인다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { budgetHoldText, deployErrorText } from "../../ui/src/lib/deploy-text.ts";

const BUDGET = ["BUDGET_UNSET", "BUDGET_HARD", "BUDGET_UNPRICED", "BUDGET_UNSETTLED", "BUDGET_RESERVED", "BUDGET_UNKNOWN_USAGE"];

test("ORB-223 배포 입장 코드는 서로 다른 한국어 문장이 되고 코드 글자가 남지 않는다", () => {
  const codes = [...BUDGET, "ESTOP"];
  const out = codes.map((c) => deployErrorText(c));
  assert.equal(new Set(out).size, codes.length);
  for (const [i, s] of out.entries()) {
    // ESTOP 은 화면 다른 곳에서도 "모두 멈춤(ESTOP)" 으로 괄호 용어로 쓴다 - 코드 그대로만 아니면 된다.
    if (codes[i] !== "ESTOP") assert.ok(!s.includes(codes[i]!), `${codes[i]} 코드 글자가 남음`);
    assert.notEqual(s, codes[i]);
    assert.match(s, /[가-힣]/);
  }
  assert.match(deployErrorText("BUDGET_UNPRICED"), /0원으로 치지 않아요/, "모름을 0 으로 치지 않는다는 말이 없다");
  assert.match(deployErrorText("ESTOP"), /모두 멈춤/);
});

test("ORB-223 예산 막힘 문장에만 예산 화면 링크가 붙는다", () => {
  for (const c of BUDGET) assert.equal(budgetHoldText(deployErrorText(c)), true, c);
  for (const c of ["ESTOP", "JENKINS_UNREACHABLE", "AUTH_REJECTED"]) assert.equal(budgetHoldText(deployErrorText(c)), false, c);
  assert.equal(budgetHoldText("BUDGET_UNPRICED"), false, "번역 전 코드는 링크 대상이 아니다");
  const src = readFileSync(new URL("../../ui/src/components/deploy.tsx", import.meta.url), "utf8");
  assert.match(src, /budgetHoldText\(error\)&&<> <a className="underline" href="#\/budget">예산 화면 열기<\/a><\/>/);
});

test("ORB-223 reject: 'CODE: 설명' 은 설명만, 표에 없는 글자는 원문 그대로", () => {
  assert.equal(deployErrorText("BUDGET_HARD: 예산 한도에 닿았다(전체 실행 횟수 하루: 30회 / 30회)"), "예산 한도에 닿았다(전체 실행 횟수 하루: 30회 / 30회)");
  assert.equal(deployErrorText("BUDGET_SOMETHING_NEW"), "BUDGET_SOMETHING_NEW");
});
