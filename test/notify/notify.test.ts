// 알림(notify) — 같은 중복 키는 한 번만, 밖으로 나가는 배송은 알림을 쓴 덩어리가 커밋된 뒤에만(되돌려지면 안 나감),
// 배송 결과는 sent·ambiguous·refused·failed 로 따로 남고, 배송기가 던지면 failed 로 남는다.
import assert from "node:assert/strict";
import test from "node:test";
import { afterCommit, tx } from "../../src/core/db.ts";
import { type Notification, getNotification, listNotifications, markRead, notify, registerDeliverer } from "../../src/notify/notify.ts";
import { orgApp } from "../org/helpers.ts";

// 배송기 등록부는 모듈 전역이다 — 이 파일 안에서 한 번만 등록하고 보낸 것을 모은다.
const sent: string[] = [];
let mode: "sent" | "ambiguous" | "throw" = "sent";
registerDeliverer("t-chan", async (_app, n: Notification) => {
  sent.push(n.title);
  if (mode === "throw") throw new Error("알림 채널 오류");
  return { status: mode, detail: mode };
});
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 30));

test("reject: 알림을 쓴 덩어리가 되돌려지면 배송하지 않는다(취소된 변경의 알림이 밖으로 나가지 않게)", async () => {
  const app = orgApp();
  sent.length = 0;
  assert.throws(() =>
    tx(app.db, () => {
      notify(app, { kind: "test.rollback", title: "되돌려질 알림" });
      throw new Error("변경 취소");
    }),
  );
  await settle();
  assert.deepEqual(sent, [], "되돌려진 덩어리의 알림을 배송했다");
  assert.equal(listNotifications(app).length, 0);
});

test("덩어리가 커밋된 뒤에 한 번 배송하고, 덩어리 밖 알림은 바로 배송한다", async () => {
  const app = orgApp();
  sent.length = 0;
  mode = "sent";
  tx(app.db, () => {
    notify(app, { kind: "test.commit", title: "커밋될 알림" });
    assert.deepEqual(sent, [], "커밋 전에 배송했다");
  });
  const outside = notify(app, { kind: "test.plain", title: "덩어리 밖 알림" });
  await settle();
  assert.deepEqual(sent.sort(), ["덩어리 밖 알림", "커밋될 알림"]);
  const n = getNotification(app, outside.notification.id);
  assert.deepEqual(
    n.deliveries.map((d) => [d.channel, d.status]),
    [["t-chan", "sent"]],
  );
});

test("중복 키: 같은 dedupeKey 는 한 번만 남기고 한 번만 배송한다", async () => {
  const app = orgApp();
  sent.length = 0;
  mode = "sent";
  const a = notify(app, { kind: "test.dup", title: "같은 알림", dedupeKey: "k1" });
  const b = notify(app, { kind: "test.dup", title: "같은 알림", dedupeKey: "k1" });
  await settle();
  assert.equal(a.created, true);
  assert.equal(b.created, false);
  assert.equal(b.notification.id, a.notification.id);
  assert.deepEqual(sent, ["같은 알림"]);
});

test("배송 결과: ambiguous 는 그대로 남고, 배송기가 던지면 failed 로 남는다", async () => {
  const app = orgApp();
  mode = "ambiguous";
  const a = notify(app, { kind: "test.amb", title: "받았는지 모름" });
  mode = "throw";
  const b = notify(app, { kind: "test.fail", title: "알림 채널 고장" });
  await settle();
  assert.equal(getNotification(app, a.notification.id).deliveries[0]?.status, "ambiguous");
  assert.equal(getNotification(app, b.notification.id).deliveries[0]?.status, "failed");
  mode = "sent";
});

test("afterCommit: 덩어리 밖이면 바로, 안쪽 덩어리(중첩)는 바깥이 커밋된 뒤, 되돌려지면 버린다", () => {
  const app = orgApp();
  const ran: string[] = [];
  afterCommit(app.db, () => ran.push("밖"));
  tx(app.db, () => {
    tx(app.db, () => afterCommit(app.db, () => ran.push("안쪽")));
    assert.deepEqual(ran, ["밖"], "바깥 덩어리가 끝나기 전에 했다");
  });
  assert.deepEqual(ran, ["밖", "안쪽"]);
  assert.throws(() => tx(app.db, () => (afterCommit(app.db, () => ran.push("버려질 일")), assert.fail("되돌림"))));
  assert.deepEqual(ran, ["밖", "안쪽"]);
});

test("markRead: 하나·전부 읽음 표시, 읽지 않은 것만 거르기", () => {
  const app = orgApp();
  mode = "sent";
  const a = notify(app, { kind: "test.read", title: "하나" });
  notify(app, { kind: "test.read", title: "둘" });
  assert.equal(markRead(app, a.notification.id), 1);
  assert.equal(listNotifications(app, { unread: true }).length, 1);
  assert.equal(markRead(app, "all"), 1);
  assert.equal(listNotifications(app, { unread: true }).length, 0);
});
