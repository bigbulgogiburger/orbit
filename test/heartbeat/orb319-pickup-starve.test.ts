// ORB-319 - 앞선 할 일의 착수 카드가 만료·거절로 끝나도 리드 스스로 집기가 그다음 할 일을 집는다(굶지 않는다).
// 같은 판의 같은 집기 열쇠는 다시 접수되지 않으므로(enqueueWake ON CONFLICT), 집기가 끝난 일감은 건너뛰고 다음 후보로 간다.
// 한 틱 하나 규칙·카드가 아직 결정을 기다리는 동안 기다리는 것·판이 바뀌면 다시 집는 것은 그대로. 일감 화면 '다음 틱에 집어요'도 같은 함수로.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { applyApproval, listApprovals, receiveApproval, sweepExpired } from "../../src/approvals/approvals.ts";
import { listWakes, reconcile } from "../../src/heartbeat/index.ts";
import { nextPickup, pickupStatus } from "../../src/heartbeat/pickup-scope.ts";
import { createAgent } from "../../src/org/agents.ts";
import { createWork, getWork, updateWork } from "../../src/org/work.ts";
import { cleanup, clock } from "../web/helpers.ts";
import { world } from "./helpers.ts";

after(cleanup);

/** P1 담당 없음(앞) + P2 리드 직속 ops 담당(관측 일감) - UAT45 Z-05 와 같은 꼴. */
function setup() {
  const c = clock();
  const w = world({ now: c.now, agent: { autoPickup: true, brain: "fake" } });
  const ops = createAgent(w.app, { name: "ops-watch", projectId: w.project.id, role: "ops", reportsTo: w.lead.id, brain: "fake" }, "test");
  const first = createWork(w.app, { projectId: w.project.id, title: "UAT 주문 화면 안 열림", priority: "P1" }, "test");
  const second = createWork(w.app, { projectId: w.project.id, title: "모니터링: 500 에러", priority: "P2", assigneeAgentId: ops.id }, "observe");
  return { w, c, first, second };
}

const startCards = (w: ReturnType<typeof setup>["w"], status: "open" | "expired" | "applied") =>
  listApprovals(w.app, { kind: "delegate-start", status: [status] });

test("ORB-319 Z-05: 앞 이슈의 착수 카드가 만료되면 다음 틱에 그다음 할 일을 집어 착수 카드를 낸다", async () => {
  const { w, c, first, second } = setup();
  await reconcile(w.app);
  const [card] = startCards(w, "open");
  assert.equal(card?.subjectKey, first.id, "우선순위가 높은 앞 이슈부터 집지 않았다");
  // 카드가 결정을 기다리는 동안은 예전처럼 기다린다 - 한 번에 하나, 뒤 일감 화면은 '다음 틱'이라 약속하지 않고 앞 일감 다음 차례라고 말한다.
  await reconcile(w.app);
  assert.equal(startCards(w, "open").length, 1, "앞 카드가 열려 있는데 뒤 이슈도 집었다");
  assert.deepEqual(pickupStatus(w.app, getWork(w.app, second.id))?.after, { id: first.id, title: first.title }, "앞 이슈가 있는데 '다음 틱에 집어요'라고 약속한다");

  c.set(new Date(Date.parse(card!.expiresAt!) + 1000));
  assert.equal(sweepExpired(w.app), 1);
  assert.deepEqual(pickupStatus(w.app, getWork(w.app, second.id)), { by: w.lead.id, why: null }, "앞 카드가 끝났는데 뒤 이슈가 다음 틱에 집히지 않는다고 말한다");
  const s = pickupStatus(w.app, getWork(w.app, first.id));
  assert.equal(s?.by, null, "만료된 카드의 이슈를 '다음 틱에 집어요'라고 약속한다");
  assert.match(s?.why ?? "", /시작 없이 끝났어요\. 만료나 거절, 보류로 끝나서/);

  const r = await reconcile(w.app);
  assert.deepEqual(r.results.map((x) => [x.work, x.status]), [["pickup", "done"]], JSON.stringify(r));
  const open = startCards(w, "open");
  assert.equal(open.length, 1, "앞 카드가 만료됐는데 다음 이슈의 착수 카드가 나오지 않았다(굶음)");
  assert.equal(open[0]?.subjectKey, second.id);
  assert.equal(listWakes(w.app).filter((x) => x.work === "pickup" && x.target.workItemId === first.id).length, 1, "만료된 카드의 이슈를 같은 판으로 다시 집었다");
});

test("ORB-319: 앞 이슈 착수 카드를 거절로 적용해도 다음 할 일을 집는다 · 앞 이슈를 고치면(새 판) 다시 집는다", async () => {
  const { w, first, second } = setup();
  await reconcile(w.app);
  const [card] = startCards(w, "open");
  receiveApproval(w.app, { id: card!.id, answer: "reject", personId: w.owner.id, seenViewHash: card!.viewHash, channel: "web", identityVerified: true });
  applyApproval(w.app, card!.id, "test");
  await reconcile(w.app);
  assert.deepEqual(startCards(w, "open").map((a) => a.subjectKey), [second.id], "거절된 앞 이슈에 막혀 다음 이슈를 집지 않았다");

  // 재집기 규칙은 그대로 - 사람이 앞 일감을 고쳐 판이 바뀌면 다시 집을 후보가 된다(뒤 카드가 열려 있는 동안은 한 번에 하나라 기다린다).
  updateWork(w.app, first.id, getWork(w.app, first.id).version, { title: "UAT 주문 화면 안 열림 - 재현 절차 더함" }, "test");
  assert.deepEqual(pickupStatus(w.app, getWork(w.app, first.id)), { by: w.lead.id, why: null }, "고친 이슈를 다시 집지 않는다고 말한다");
});

test("ORB-319 Codex r1: 끝난 집기가 앞 한 쪽(page)을 다 채워도 그 뒤 할 일을 고른다 - 앞 쪽만 보고 굶지 않는다", async () => {
  const { w, c, first, second } = setup();
  const third = createWork(w.app, { projectId: w.project.id, title: "세 번째 할 일", priority: "P3" }, "test");
  for (const item of [first, second]) {
    await reconcile(w.app);
    const [card] = startCards(w, "open");
    assert.equal(card?.subjectKey, item.id);
    c.set(new Date(Date.parse(card!.expiresAt!) + 1000));
    sweepExpired(w.app);
  }
  // 한 쪽 2개 - 앞 쪽(first·second)이 모두 끝난 집기여도 다음 쪽의 third 를 고른다(하트비트 기본 쪽 크기 200 과 같은 길).
  assert.equal(nextPickup(w.app, w.project.id, w.lead, 2)?.work.id, third.id, "앞 쪽이 끝난 집기로 차 있으면 뒤 이슈를 못 고른다");
  await reconcile(w.app);
  assert.deepEqual(startCards(w, "open").map((a) => a.subjectKey), [third.id]);
});

test("ORB-319 화면: 앞 이슈가 있으면 담당 칸은 '다음 틱에 집어요' 대신 앞 이슈(링크) 다음 차례라고 말한다", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../../ui/src/pages/work.tsx", import.meta.url), "utf8");
  assert.match(src, /\{pickup\.after \? \( \/\/ GUARD:orb319-ui-after[^]*?href=\{`#\/work\/\$\{enc\(pickup\.after\.id\)\}`\}[^]*?\{pickupAheadText\(pickup\.after\.ahead\)\}[^]*?"다음 정기 확인 때 가져가요\(이 이슈의 담당은 그대로\)"/); // ORB-432 F10: 틱 → 정기 확인 // ORB-329 덧붙임 3: 뒷말은 앞 일감 수에 따라 pickupAheadText
});
