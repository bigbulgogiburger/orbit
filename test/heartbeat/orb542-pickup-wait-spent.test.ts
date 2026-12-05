// ORB-542 후보 7 - 이슈 상세 「담당」 아래 서버 글(pickupStatus).
// 앞 이슈를 기다리는데 이 판의 집기가 이미 끝났으면(낸 시작 카드가 시작 없이 끝남) '그 이슈가 끝나면 가져가요' 는 거짓 약속이다 -
// 앞 이슈가 끝나도 자동 집기(nextPickup)는 같은 판을 다시 집지 않는다. 두 사실을 약속 없이 함께 말한다.
// 되돌리면 빨개지는 곳: pickup-scope.ts pickupStatus 의 기다림 갈래 안 pickupSpent 확인.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { listApprovals, sweepExpired } from "../../src/approvals/approvals.ts";
import { reconcile } from "../../src/heartbeat/index.ts";
import { nextPickup, pickupStatus } from "../../src/heartbeat/pickup-scope.ts";
import { createWork, getWork, transitionWork } from "../../src/org/work.ts";
import { cleanup, clock } from "../web/helpers.ts";
import { world } from "./helpers.ts";

after(cleanup);

test("ORB-542 후보 7: 앞 이슈를 기다리는데 이미 낸 시작 카드가 끝난 이슈는 '그 이슈가 끝나면 가져가요' 를 약속하지 않는다", async () => {
  const c = clock();
  const w = world({ now: c.now, agent: { autoPickup: true, brain: "fake" } });
  const before = createWork(w.app, { projectId: w.project.id, title: "앞 이슈 결제 API" }, "test");
  // 앞 이슈는 이미 끝났다(시험 준비 - 사람이 끝낸 이슈)
  w.app.db.prepare("UPDATE work_items SET status = 'done' WHERE id = ?").run(before.id);
  const item = createWork(w.app, { projectId: w.project.id, title: "뒤 이슈 결제 화면", dependsOn: [before.id] }, "test");

  // 가져가서 낸 시작 카드가 만료로 끝난다 - 이 판의 집기는 끝났다
  await reconcile(w.app);
  const [card] = listApprovals(w.app, { kind: "delegate-start", status: ["open"] });
  assert.equal(card?.subjectKey, item.id, "전제: 뒤 이슈의 시작 카드가 나와야 한다");
  c.set(new Date(Date.parse(card!.expiresAt!) + 1000));
  assert.equal(sweepExpired(w.app), 1);
  assert.match(pickupStatus(w.app, getWork(w.app, item.id))?.why ?? "", /시작 카드가 시작 없이 끝났어요/, "전제: 이미 낸 카드가 끝난 상태");

  // 앞 이슈가 다시 열린다 - 뒤 이슈는 기다림이 되지만 이슈 자체(판)는 그대로다
  transitionWork(w.app, before.id, "todo", "person:test");
  const s = pickupStatus(w.app, getWork(w.app, item.id));
  assert.equal(s?.by, null);
  assert.match(s?.why ?? "", /먼저 끝나야 할 이슈가 있어요: 앞 이슈 결제 API/, "기다림 사실이 빠졌다");
  assert.doesNotMatch(s?.why ?? "", /그 이슈가 끝나면 가져가요/, "같은 판은 다시 집지 않는데 '가져가요' 를 약속했다");
  assert.match(s?.why ?? "", /시작 카드가 시작 없이 끝났어요/, "이미 낸 카드가 끝났다는 사실이 빠졌다");
  assert.ok(!(s?.why ?? "").includes(String.fromCharCode(0x2014)), "긴 줄표가 서버 글에 섞였다");

  // 약속이 거짓이었음을 하트비트 판정으로 보인다: 앞 이슈가 다시 끝나도 자동 집기는 이 이슈를 고르지 않는다
  w.app.db.prepare("UPDATE work_items SET status = 'done' WHERE id = ?").run(before.id);
  assert.notEqual(nextPickup(w.app, w.project.id, w.lead)?.work.id, item.id, "전제: 같은 판은 다시 집지 않는다");
});

test("ORB-542 후보 7 반대 사례: 이 판의 집기가 끝나지 않은 기다림 이슈는 지금처럼 '그 이슈가 끝나면 가져가요'", () => {
  const w = world({ agent: { autoPickup: true, brain: "fake" } });
  const before = createWork(w.app, { projectId: w.project.id, title: "앞 이슈 로그인" }, "test");
  const item = createWork(w.app, { projectId: w.project.id, title: "뒤 이슈 프로필", dependsOn: [before.id] }, "test");
  const s = pickupStatus(w.app, getWork(w.app, item.id));
  assert.equal(s?.by, null);
  assert.equal(s?.why, "먼저 끝나야 할 이슈가 있어요: 앞 이슈 로그인. 그 이슈가 끝나면 가져가요");
});
