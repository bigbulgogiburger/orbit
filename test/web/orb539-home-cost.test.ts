// ORB-539 실행 비용 표시 - 원장 줄이 구독인 run 은 '$금액' 이 아니라 '구독'(금액 0 도 아님), 합계는 구독 run 을 금액 합에서 빼고 따로 센다.
// 서버가 costLedger 를 싣지 않으면(옛 응답) 지금처럼 금액을 본다. 판정은 lib/brains.ts 의 순수 함수 하나 - 홈 · 실행 기록 · 조직도가 같이 쓴다.
// 되돌리면 빨개지는 곳: runCostText 의 구독 갈래, runCostTotal 의 구독 빼기, 세 화면이 그 함수를 부르는 곳.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runCostText, runCostTotal } from "../../ui/src/lib/brains.ts";
import { usd } from "../../ui/src/lib/format.ts";

const homeMoney = (n: number) => `$${n.toFixed(4)}`;

test("ORB-539 D9: 구독 원장 run 은 '구독', 아니면 '$금액', 금액이 없으면 null(화면이 지금처럼 상태 글)", () => {
  assert.equal(runCostText({ costUsd: 0.3, costLedger: "subscription" }, homeMoney), "구독", "구독 run 에 금액을 보였다");
  assert.equal(runCostText({ costUsd: 0, costLedger: "subscription" }, homeMoney), "구독", "구독을 $0 으로 보였다");
  assert.equal(runCostText({ costUsd: null, costLedger: "subscription" }, usd), "구독");
  assert.equal(runCostText({ costUsd: 0.1234, costLedger: "estimated" }, homeMoney), "$0.1234");
  assert.equal(runCostText({ costUsd: 0.1234, costLedger: "reported" }, usd), "$0.1234");
  assert.equal(runCostText({ costUsd: 0.5 }, homeMoney), "$0.5000", "costLedger 가 없는 옛 응답은 지금처럼 금액");
  assert.equal(runCostText({ costUsd: null, costLedger: "unpriced" }, usd), null);
  assert.equal(runCostText({ costUsd: null }, usd), null);
});

test("ORB-539 D9: 합계는 구독 run 을 금액 합에서 빼고 '구독 n건' 으로 따로 - 구독은 확인 못 한 비용도 아니다", () => {
  const t = runCostTotal([
    { costUsd: 0.3, costLedger: "subscription" },
    { costUsd: null, costLedger: "subscription" },
    { costUsd: 0.2, costLedger: "estimated" },
    { costUsd: 0.1 },
  ]);
  assert.equal(Math.round(t.usd * 1000) / 1000, 0.3, "구독 금액이 합에 섞였다");
  assert.equal(t.subscription, 2);
  assert.equal(t.unknown, false, "구독 run 의 빈 금액을 확인 못 한 비용으로 셌다");
  assert.equal(runCostTotal([{ costUsd: null, costLedger: "unpriced" }]).unknown, true);
  assert.deepEqual(runCostTotal([]), { usd: 0, unknown: false, subscription: 0 });
});

test("ORB-539 D9: 홈 · 실행 기록 · 조직도가 같은 판정 함수를 쓴다", () => {
  const ui = (p: string) => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8");
  const home = ui("pages/home.tsx");
  assert.match(home, /runCostText\(item\.run, /, "홈 실행 줄이 구독 판정을 쓰지 않는다");
  assert.doesNotMatch(home, /item\.run\.costUsd\.toFixed/, "홈이 아직 금액을 바로 그린다");
  const runs = ui("pages/runs.tsx");
  assert.match(runs, /runCostText\(r, usd\)/, "실행 기록 줄이 구독 판정을 쓰지 않는다");
  assert.match(runs, /runCostTotal\(runs\)/, "실행 기록 머리 합계가 구독을 빼지 않는다");
  assert.match(runs, /구독 \$\{spent\.subscription\}건/);
  assert.match(ui("pages/org.tsx"), /runCostText\(r, usd\)/, "조직도 실행 줄이 구독 판정을 쓰지 않는다");
});
