// 실제 훅을 작은 React 대역으로 실행한다. 요청 완료 순서는 시험이 직접 정하고 React·DOM 의존성은 추가하지 않는다.
// ORB-369: 같은 주소의 읽기는 화면 전체에서 나눠 쓰고(요청 1개), 끝나지 않은 요청 위에 새 요청을 쌓지 않는다(진행 중 1 + 다음 1).
// 그래서 "뒤 요청이 앞 요청보다 먼저 끝나는" 순서는 이제 생기지 않는다 - 옛 시험의 그 순서는 "앞 응답 → 뒤 응답" 순서로 바꿔
// 같은 뜻(신호 뒤 요청의 응답으로 끝남 · 옛 응답이 새 응답을 덮지 않음)을 본다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { apiHarness as harness } from "../helpers/use-api-mock.ts";

const source = readFileSync(new URL("../../ui/src/hooks/use-api.ts", import.meta.url), "utf8");

// 나눠 쓰는 요청은 한 번 더 이어서 풀리므로 이번 차례의 일이 다 끝날 때까지 기다린다.
const settle = () => new Promise<void>((r) => setImmediate(r));

test("RF1 B2: 활동 신호는 공유 활동 읽기만 갱신하고 merge 확인용 읽기는 움직이지 않아요", async () => {
  const h = harness();
  const path = "/api/activity";
  const activity = h.mount(), sibling = h.mount();
  const gate = "/api/repos/r/merge-gate";
  activity.render(path); sibling.render(path); h.render(gate);
  assert.deepEqual(h.requests.map(req => req.path), [path, gate]);
  for (const req of h.requests) req.resolve({});
  await settle();
  assert.ok(h.bumpActivity);
  for (let i = 0; i < 20; i++) {
    h.bumpActivity();
    activity.render(path); sibling.render(path); h.render(gate);
    assert.equal(h.render(gate).refreshing, false);
    assert.equal(h.of(gate).length, 1);
    assert.equal(h.of(path).length, i + 2);
    h.requests.at(-1)!.resolve({});
    await settle();
  }
  activity.render(path, 1); sibling.render(path, 1); h.render(gate, 1);
  assert.equal(h.render(gate, 1).refreshing, true);
  assert.equal(h.of(path).length, 22);
  assert.equal(h.of(gate).length, 2);
});

// F5: 8초는 '늦다'를 보이는 때일 뿐 끊지 않는다(대상 하나도 PC 가 바쁘면 6.5~7.1초, #435). 끝은 60초다.
test("F5 배포 대상 읽기가 8초를 넘겨도 오류가 아니라 '읽는 중'이고, 그동안 다시 읽기를 불러도 요청은 1개예요", async () => {
  const h = harness();
  const path = "/api/deploy/targets?projectId=p";
  h.render(path);
  h.advance(7999);
  await settle();
  const early = h.render(path);
  assert.equal(early.loading, true);
  assert.equal(early.slow, false);
  h.advance(1001); // 9초째
  await settle();
  const slow = h.render(path);
  assert.equal(slow.loading, true);
  assert.equal(slow.error, null, "9초는 오류가 아니에요");
  assert.equal(slow.reading, true);
  assert.equal(slow.slow, true);
  slow.reload();
  h.render(path);
  assert.equal(h.of(path).length, 1, "읽는 중에 다시 읽기가 새 요청을 보냈어요");
  h.requests[0]!.resolve({ targets: [{ id: "staging" }] });
  await settle();
  const done = h.render(path);
  assert.equal(done.error, null);
  assert.deepEqual(done.data, { targets: [{ id: "staging" }] });
  assert.equal(done.slow, false);
  // 누른 다시 읽기는 앞 요청이 끝난 뒤 한 번만 나가요(진행 중 1 + 다음 1, ORB-369) - 겹쳐 보내지 않아요.
  assert.equal(h.of(path).length, 2);
  h.requests[1]!.resolve({ targets: [{ id: "staging" }] });
  await settle();
  assert.equal(h.render(path).reading, false);
  assert.equal(h.timers(), 0, "끝난 읽기가 '늦음' 타이머를 남겼어요");
});

test("F5 배포 대상 읽기는 60초에 끊고 오류와 다시 읽기를 보여요 - 다시 읽기는 새 요청이고 그동안은 읽는 중이에요", async () => {
  const h = harness();
  const path = "/api/deploy/targets?projectId=p";
  h.render(path);
  h.advance(59_999);
  await settle();
  assert.equal(h.render(path).loading, true);
  assert.equal(h.render(path).error, null);
  h.advance(1);
  await settle();
  const failed = h.render(path);
  assert.equal(failed.loading, false);
  assert.equal(failed.reading, false);
  assert.match(failed.error?.message ?? "", /배포 대상 응답을 60초 기다렸지만 오지 않아 멈췄어요/); // 걷기 8 의 5: 기다리기를 그만뒀다는 것을 말한다
  failed.reload();
  h.render(path); // 이 그리기의 효과가 새 요청을 보낸다
  const retry = h.render(path);
  assert.equal(h.of(path).length, 2);
  assert.equal(retry.reading, true, "오류 뒤 다시 읽는 중인지 알 수 있어요");
  h.requests[1]!.resolve({ targets: [{ id: "staging" }] });
  h.requests[0]!.resolve({ targets: [] });
  await settle();
  assert.equal(h.render(path).error, null);
  assert.deepEqual(h.render(path).data, { targets: [{ id: "staging" }] });
});

// F6 D7-5: 이 가짜 React 는 상태를 바꿔도 다시 그리지 않아요. 그래서 '늦음' 타이머가 몇 개 걸렸고 언제 울렸는지를 직접 봐요.
test("F6 D7-5 배포 대상을 읽는 동안 늦음 타이머는 하나이고, 60초가 아니라 8초째에 울려요", async () => {
  const h = harness();
  const path = "/api/deploy/targets?projectId=p";
  h.render(path); // 이 그리기의 효과가 요청을 보내요
  const reading = h.render(path);
  assert.equal(reading.reading, true);
  assert.equal(reading.slow, false);
  assert.equal(h.timers(), 1, "읽는 동안 늦음 타이머가 하나가 아니에요");
  h.advance(7999);
  assert.equal(h.timers(), 1, "8초 전에 타이머가 울렸어요");
  h.advance(1);
  assert.equal(h.timers(), 0, "8초째에 타이머가 울리지 않았어요");
  const slow = h.render(path);
  assert.equal(slow.slow, true);
  assert.equal(slow.error, null);
  assert.equal(h.timers(), 0, "울린 뒤 같은 읽기에 타이머를 다시 걸었어요");
});

test("F6 D7-5 늦음은 이 화면이 다시 읽기를 부른 때가 아니라 지금 도는 실제 요청의 시작부터 재요", async () => {
  const h = harness();
  const path = "/api/deploy/targets?projectId=p";
  h.render(path); h.render(path);
  h.advance(5000);
  h.render(path).reload(); // 5초째 다시 읽기 - 앞 요청이 도는 중이라 줄만 서요
  h.render(path); h.render(path);
  assert.equal(h.of(path).length, 1);
  assert.equal(h.timers(), 1);
  h.advance(3000); // 앞 요청의 8초째
  assert.equal(h.timers(), 0, "앞 요청의 8초째에 타이머가 울리지 않았어요");
  const slow = h.render(path);
  assert.equal(slow.slow, true, "다시 읽기를 부른 때부터 쟀어요");
  assert.equal(slow.reading, true);
});

test("F5 다른 주소의 읽기는 8초 · 60초와 상관없어요", async () => {
  const h = harness();
  h.render("/card");
  h.advance(61_000);
  await settle();
  const state = h.render("/card");
  assert.equal(state.loading, true);
  assert.equal(state.error, null);
  assert.equal(state.slow, false);
  assert.equal(h.timers(), 0);
});

test("RVE-3 공유 GET의 읽기 순서는 예약이나 완료 시점이 아닌 실제 요청 시작이에요", async () => {
  const h = harness();
  const sibling = h.mount();
  h.render(); sibling.render(); h.render("/card", 1);
  const otherRead = h.nextReadOrder();
  h.requests[0]!.resolve("ahead"); await settle();
  const first = h.render("/card", 1).readOrder!;
  assert.ok(first < otherRead);
  assert.equal(sibling.render("/card", 0).readOrder, first);
  h.requests[1]!.resolve("after"); await settle();
  assert.ok(h.render("/card", 1).readOrder! > otherRead);
});

test("activity background rechecks share one request and failure retains the last successful read time", async () => {
  const h = harness();
  const sibling = h.mount();
  const path = "/api/activity";
  h.render(path);
  sibling.render(path);
  h.requests[0]!.resolve({ runs: [] });
  await settle();
  const first = h.render(path);
  const other = sibling.render(path);
  assert.equal(typeof first.readAt, "number");
  assert.equal(first.readAt, other.readAt);
  h.advance(1000);
  first.recheck();
  other.recheck();
  h.render(path);
  sibling.render(path);
  assert.equal(h.requests.length, 2);
  h.requests[1]!.reject(new Error("background read failed"));
  await settle();
  assert.equal(h.render(path).readAt, first.readAt);
  assert.equal(sibling.render(path).error?.message, "background read failed");
  assert.equal(h.render(path).attemptAt, first.readAt! + 1000);
  assert.equal(sibling.render(path).readAt, first.readAt);
});

test("같은 path: 뒤 신호가 대기 중이어도 앞 요청의 새 응답을 적용하고, 끝나면 신호 뒤 요청의 응답으로 바꾼다", async () => {
  const h = harness();
  h.render(); h.render("/card", 1);
  assert.equal(h.requests.length, 1, "끝나지 않은 요청 위에 새 요청을 쌓았다");
  h.requests[0]!.resolve("new card"); await settle();
  assert.equal(h.render().data, "new card");
  assert.equal(h.requests.length, 2, "신호 뒤 다시 읽지 않았다");
  h.requests[1]!.resolve("newer card"); await settle();
  assert.equal(h.render().data, "newer card");
});

test("같은 path: 수동 reload 뒤에도 먼저 시작한 새 응답을 적용하고, 진행 중이면 끝난 뒤 한 번 더 읽는다", async () => {
  const h = harness();
  h.render().reload(); h.render();
  assert.equal(h.requests.length, 1, "누른 reload 가 진행 중 요청 위에 쌓였다");
  h.requests[0]!.resolve("new card"); await settle();
  assert.equal(h.render().data, "new card");
  assert.equal(h.requests.length, 2, "누른 reload 를 버렸다(진행 중 요청에 그냥 끼웠다)");
  h.requests[1]!.resolve("after reload"); await settle();
  assert.equal(h.render().data, "after reload");
});

test("같은 path: 진행 중에 신호가 3번 와도 뒤 요청은 1번, 화면은 신호 뒤에 시작한 그 요청의 응답으로 끝난다(옛 응답이 덮지 않음)", async () => {
  const h = harness();
  h.render(); h.render("/card", 1); h.render("/card", 2); h.render("/card", 3);
  assert.equal(h.requests.length, 1);
  assert.equal(h.render("/card", 3).refreshing, false, "처음 읽기는 refreshing 이 아니다");
  h.requests[0]!.resolve("old card"); await settle();
  assert.equal(h.requests.length, 2, "뒤 요청이 한 번이 아니다");
  const during = h.render("/card", 3);
  assert.equal(during.data, "old card");
  assert.equal(during.refreshing, true, "뒤 요청을 기다리는 동안 다시 읽는 중이 아니다");
  h.requests[1]!.resolve("new card"); await settle();
  const after = h.render("/card", 3);
  assert.equal(after.data, "new card");
  assert.equal(after.refreshing, false);
  assert.equal(h.requests.length, 2);
});

test("오류도 순서대로: 옛 오류 뒤에 온 새 데이터가 오류를 지우고, 옛 성공 뒤에 온 새 오류가 그대로 남는다", async () => {
  const h = harness();
  h.render(); h.render("/card", 1);
  h.requests[0]!.reject(new Error("old error")); await settle();
  h.requests[1]!.resolve("new card"); await settle();
  assert.equal(h.render().error, null);
  assert.equal(h.render().data, "new card");
  h.render("/card", 2); h.render("/card", 3);
  assert.equal(h.requests.length, 3);
  const currentError = new Error("new error");
  h.requests[2]!.resolve("old success"); await settle();
  h.requests[3]!.reject(currentError); await settle();
  assert.equal(h.render().error, currentError);
  assert.equal(h.render().data, "old success");
});

test("뒤 요청이 대기 중인 오류도 적용하고 다음 성공이 오류를 지운다", async () => {
  const h = harness();
  h.render(); h.render("/card", 1);
  h.requests[0]!.reject("first error"); await settle();
  assert.equal(h.render().error?.message, "first error");
  h.requests[1]!.resolve("recovered"); await settle();
  assert.equal(h.render().error, null);
  assert.equal(h.render().data, "recovered");
});

for (const path of ["/other", null]) {
  test(`path 변경 첫 렌더(${path}): 이전 데이터·오류를 반환하지 않는다`, async () => {
    const h = harness();
    h.render(); h.requests[0]!.resolve("A card"); await settle();
    assert.equal(h.render().data, "A card");
    h.render("/card", 1);
    const error = new Error("A error");
    h.requests[1]!.reject(error); await settle();
    assert.equal(h.render().error, error);
    const first = h.render(path);
    assert.equal(first.data, undefined);
    assert.equal(first.error, null);
    assert.equal(first.loading, path !== null);
  });
}

test("path 변경은 데이터를 비우고, 같은 path 로 돌아와도 옛 세대의 성공·오류를 버린다", async () => {
  const h = harness();
  h.render(); h.requests[0]!.resolve("A"); await settle();
  h.render("/card", 1); h.render("/card", 2); // 1 은 진행 중, 2 는 그 뒤 한 번 더
  const firstOther = h.render("/other");
  assert.equal(firstOther.data, undefined);
  assert.equal(firstOther.error, null);
  assert.equal(firstOther.loading, true);
  assert.equal(h.render("/other").data, undefined);
  const firstBack = h.render("/card");
  assert.equal(firstBack.data, undefined);
  assert.equal(firstBack.error, null);
  assert.equal(firstBack.loading, true);
  // 옛 세대의 /card 성공과 떠난 /other 의 오류는 버린다
  h.of("/card")[1]!.resolve("old A"); h.of("/other")[0]!.reject(new Error("old other error")); await settle();
  assert.equal(h.render().data, undefined);
  assert.equal(h.render().error, null);
  // 돌아온 세대는 신호 2 뒤에 시작한 한 번 더(돌아온 뒤 시작)의 응답을 받는다 - 새 요청을 또 쌓지 않는다
  assert.equal(h.of("/card").length, 3);
  h.of("/card")[2]!.resolve("current A"); await settle();
  assert.equal(h.render().data, "current A");
});

test("null path 는 데이터·오류를 비우고 진행 중 응답을 버린다", async () => {
  const h = harness();
  h.render(); h.requests[0]!.resolve("A"); await settle();
  h.render("/card", 1); h.requests[1]!.reject(new Error("error")); await settle();
  h.render("/card", 2);
  const firstNull = h.render(null);
  assert.equal(firstNull.data, undefined);
  assert.equal(firstNull.error, null);
  assert.equal(firstNull.loading, false);
  h.requests[2]!.resolve("old A"); await settle();
  assert.equal(h.render(null).data, undefined);
  assert.equal(h.render(null).error, null);
  assert.equal(h.render(null).loading, false);
  assert.equal(h.requests.length, 3);
});

test("화면 종료 뒤 응답은 버린다", async () => {
  const h = harness();
  h.render(); h.unmount();
  h.requests[0]!.resolve("unmounted"); await settle();
  assert.equal(h.render().data, undefined);
});

test("StrictMode 의 효과 재시작은 이전 세대를 버리고, 새 세대는 같은 요청을 나눠 써(요청 1개) 그 응답을 적용한다", async () => {
  const h = harness();
  h.render(); h.restartEffects();
  assert.equal(h.requests.length, 1, "효과 재시작마다 같은 주소를 또 요청했다");
  h.requests[0]!.resolve("current mount"); await settle();
  assert.equal(h.render().data, "current mount");
});

test("401 은 기존처럼 화면 오류로 적용하지 않는다", async () => {
  const h = harness();
  h.render(); h.requests[0]!.reject(new h.ApiError(401)); await settle();
  assert.equal(h.render().error, null);
  assert.equal(h.render().data, undefined);
});

test("묶음 1 옛 탭: 다른 탭에서 로그인이 바뀐 띠가 뜬 동안은 다시 읽은 결과(권한이 다른 새 사람의 값·403)를 넣지 않고 마지막 값을 그대로 둔다", async () => {
  const h = harness();
  h.render(); h.requests[0]!.resolve({ canConfigure: true }); await settle();
  assert.deepEqual(h.render().data, { canConfigure: true });
  h.changed.current = { name: "결재자", samePerson: false }; // 띠가 떴다
  h.render("/card", 1); h.requests[1]!.resolve({ canConfigure: false }); await settle();
  assert.deepEqual(h.render("/card", 1).data, { canConfigure: true }, "옛 탭이 새 사람의 권한 값으로 바뀌어 폼이 사라진다");
  h.render("/card", 2); h.requests[2]!.reject(new h.ApiError(403)); await settle();
  const after = h.render("/card", 2);
  assert.equal(after.error, null, "새 쿠키의 403 이 옛 탭 화면을 오류로 덮었다");
  assert.deepEqual(after.data, { canConfigure: true });
  h.changed.current = null; // 띠가 없으면 평소처럼 바꿔 끼운다
  h.render("/card", 3); h.requests[3]!.resolve({ canConfigure: false }); await settle();
  assert.deepEqual(h.render("/card", 3).data, { canConfigure: false });
});

// ── ORB-369 나눠 쓰기 ──

test("ORB-369 같은 주소를 두 화면(사이드바·홈)이 함께 읽으면 요청 1개, 둘 다 같은 응답 - 다른 주소는 따로", async () => {
  const h = harness();
  const side = h.mount();
  h.render("/api/attention"); side.render("/api/attention"); side.render("/api/other");
  assert.equal(h.of("/api/attention").length, 1, "같은 주소를 두 번 요청했다");
  assert.equal(h.of("/api/other").length, 1);
  h.of("/api/attention")[0]!.resolve("지금 할 일"); await settle();
  assert.equal(h.render("/api/attention").data, "지금 할 일");
  // 신호가 오면 두 화면이 함께 다시 읽어도 요청 1개
  h.render("/api/attention", 1); side.render("/api/attention", 1);
  assert.equal(h.of("/api/attention").length, 2);
  h.of("/api/attention")[1]!.resolve("새 할 일"); await settle();
  assert.equal(h.render("/api/attention", 1).data, "새 할 일");
  assert.equal(side.render("/api/attention", 1).data, "새 할 일");
});

test("ORB-369 신호가 온 뒤 새로 뜬 화면은 신호 전에 시작한 요청에 끼지 않는다 - 끝난 뒤 한 번 더 읽은 응답으로 끝난다", async () => {
  const h = harness();
  h.render("/x"); h.unmount(); // 요청 0 은 아직 진행 중인데 화면은 떠났다
  const late = h.mount();
  late.render("/x", 1); // 그 사이 신호가 왔고, 새 화면이 떴다
  assert.equal(h.of("/x").length, 1);
  h.of("/x")[0]!.resolve("신호 전"); await settle();
  assert.equal(late.render("/x", 1).data, undefined, "신호 전에 시작한 요청의 응답을 받았다");
  assert.equal(h.of("/x").length, 2);
  h.of("/x")[1]!.resolve("신호 뒤"); await settle();
  assert.equal(late.render("/x", 1).data, "신호 뒤");
});

test("ORB-369 화면이 숨겨진 동안 온 신호는 모아 두었다가 다시 보일 때 한 번만 읽는다 - 처음 보이기는 숨겨져도 읽는다", async () => {
  const h = harness(source, { doc: true });
  h.doc.hidden = true;
  h.render();
  assert.equal(h.requests.length, 1, "숨겨진 탭의 처음 읽기를 미뤘다");
  h.requests[0]!.resolve("A"); await settle();
  h.render("/card", 1); h.render("/card", 2); h.render("/card", 3);
  await settle();
  assert.equal(h.requests.length, 1, "숨겨진 탭이 신호마다 다시 읽었다");
  h.show();
  assert.equal(h.requests.length, 2, "다시 보였는데 읽지 않았다(신호를 버렸다)");
  h.requests[1]!.resolve("B"); await settle();
  assert.equal(h.render("/card", 3).data, "B");
  h.show();
  assert.equal(h.requests.length, 2, "모인 신호가 없는데 또 읽었다");
});

test("ORB-369 숨겨진 동안에도 사람이 누른 다시 읽기는 기다리지 않는다", async () => {
  const h = harness(source, { doc: true });
  h.render(); h.requests[0]!.resolve("A"); await settle();
  h.doc.hidden = true;
  h.render().reload(); h.render();
  assert.equal(h.requests.length, 2);
});

// ── #436 나 · 걷기 8 덧붙임: 배포 대상 목록은 화면 전체가 주소마다 한 상태를 같이 쓰고, 그 목록을 바꿀 수 있는 알림에만 다시 읽는다 ──
const TP = "/api/deploy/targets?projectId=p", TQ = "/api/deploy/targets?projectId=q";
const TLIST = { targets: [{ id: "staging" }], canApprove: true };

test("#436 걷기 8 의 2: 같은 목록을 읽는 두 자리는 한 상태 - 한쪽 「다시 읽기」 한 번(요청 한 번)으로 두 자리의 오류가 같이 풀려요", async () => {
  const h = harness();
  const a = h.mount(), b = h.mount();
  a.render(TP); b.render(TP);
  assert.equal(h.of(TP).length, 1);
  h.advance(60_000); await settle();
  assert.ok(a.render(TP).error, "첫 자리에 오류가 없어요");
  assert.ok(b.render(TP).error, "둘째 자리에 오류가 없어요");
  b.render(TP).reload();
  b.render(TP); a.render(TP);
  assert.equal(h.of(TP).length, 2, "다시 읽기 한 번에 요청 한 번");
  assert.equal(a.render(TP).reloading, true, "누르지 않은 자리도 다시 읽는 중이에요");
  assert.equal(a.render(TP).error !== null && !a.render(TP).reloading, false);
  h.of(TP)[1]!.resolve(TLIST); await settle();
  for (const x of [a, b]) {
    const r = x.render(TP);
    assert.equal(r.error, null);
    assert.deepEqual(r.data, TLIST);
    assert.equal(r.reading, false);
  }
});

test("#436 걷기 8 의 1: 첫 읽기가 끊긴 뒤 아래 칸의 「다시 읽기」로 「이어서 배포」 자리도 같이 돌아와요 - 늦게 붙은 자리는 이미 읽은 목록을 같이 써요(요청 없음)", async () => {
  const h = harness();
  const panel = h.mount();
  panel.render(TP);
  h.advance(60_000); await settle();
  const follow = h.mount();
  assert.ok(follow.render(TP).error, "늦게 붙은 자리도 같은 실패를 봐요");
  assert.equal(h.of(TP).length, 1, "늦게 붙은 자리가 새로 읽었어요");
  panel.render(TP).reload(); panel.render(TP);
  h.of(TP)[1]!.resolve(TLIST); await settle();
  assert.deepEqual(follow.render(TP).data, TLIST, "아래 칸의 다시 읽기가 이어서 배포 자리에 닿지 않았어요");
  const late = h.mount();
  assert.deepEqual(late.render(TP).data, TLIST);
  assert.equal(late.render(TP).reading, false);
  assert.equal(h.of(TP).length, 2);
});

test("#436 D7-3: 실행 진행처럼 배포 대상을 바꿀 수 없는 알림에는 다시 읽지 않고, 바꿀 수 있는 알림은 도는 읽기를 끊지 않고 끝난 뒤 한 번만 더 읽어요", async () => {
  const h = harness();
  const a = h.mount();
  a.render(TP); h.of(TP)[0]!.resolve(TLIST); await settle();
  // 읽기 한 번보다 자주 오는 조용한 알림 - 전체 신호만 오르고 배포 대상 신호는 그대로
  for (let tick = 1; tick <= 5; tick++) a.render(TP, tick, 0);
  assert.equal(h.of(TP).length, 1, "조용한 알림에 배포 대상을 다시 읽었어요");
  assert.equal(a.render(TP).reading, false, "다시 읽는 중이 끝나지 않아요");
  // 배포 대상을 바꿀 수 있는 알림 - 한 번 읽어요. 도는 동안 더 와도 줄은 하나
  a.render(TP, 6, 1);
  assert.equal(h.of(TP).length, 2);
  a.render(TP, 7, 2); a.render(TP, 8, 3);
  assert.equal(h.of(TP).length, 2, "도는 읽기를 새 알림이 끊고 다시 시작했어요");
  h.of(TP)[1]!.resolve(TLIST); await settle();
  assert.equal(h.of(TP).length, 3, "끝난 뒤 한 번 더 읽지 않았어요");
  h.of(TP)[2]!.resolve(TLIST); await settle();
  assert.equal(a.render(TP).reading, false);
  assert.equal(h.of(TP).length, 3);
});

test("#436 D8-1(R2): P 에서 누른 다시 읽기가 도는 중에 Q 로 옮기면 Q 는 '사람이 누른 다시 읽기'가 아니고, P 로 돌아와도 새 세대예요 - Q 의 60초 실패는 오류로 보여요", async () => {
  const h = harness();
  const a = h.mount();
  a.render(TP); h.of(TP)[0]!.resolve(TLIST); await settle();
  a.render(TP).reload(); a.render(TP);
  assert.equal(a.render(TP).reloading, true, "P 에서 누른 다시 읽기가 돌아요");
  assert.equal(a.render(TQ).reloading, false, "R2 q 첫 그리기: 다시 읽기 표시가 옮겨 왔어요");
  assert.equal(a.render(TQ).reloading, false);
  assert.equal(a.render(TP).reloading, false, "P 로 돌아왔는데 옛 다시 읽기 표시가 남았어요");
  a.render(TQ); a.render(TQ);
  h.advance(60_000); await settle();
  const q = a.render(TQ);
  assert.match(q.error?.message ?? "", /60초 기다렸지만/);
  assert.equal(q.reloading, false, "Q 의 실패가 '다시 읽는 중'으로 가려졌어요");
});

test("#436 배포 대상 공유 읽기도 화면 종료 · 401 · 다른 탭 로그인 규칙은 다른 주소와 같아요", async () => {
  const h = harness();
  h.render(TP); h.unmount();
  h.of(TP)[0]!.resolve(TLIST); await settle();
  assert.equal(h.mount().render(TP).data, undefined, "떠난 자리의 응답이 남았어요");
  const h2 = harness();
  h2.render(TP); h2.of(TP)[0]!.reject(new h2.ApiError(401)); await settle();
  assert.equal(h2.render(TP).error, null);
  const h3 = harness();
  h3.render(TP); h3.of(TP)[0]!.resolve(TLIST); await settle();
  h3.changed.current = { personId: "other" };
  h3.render(TP).reload(); h3.render(TP);
  h3.of(TP)[1]!.resolve({ targets: [] }); await settle();
  assert.deepEqual(h3.render(TP).data, TLIST, "다른 탭에서 로그인이 바뀐 뒤 새 결과를 넣었어요");
});

test("#436 걷기 8 의 2: 나눠 쓰는 목록이 바뀌면 누르지 않은 자리에도 알림이 가요(실제 React 는 이 알림으로만 다시 그려요) - 마지막 자리가 떠난 뒤에는 알림도 결과도 없어요", async () => {
  const h = harness();
  const a = h.mount(), b = h.mount();
  a.render(TP); b.render(TP);
  h.of(TP)[0]!.resolve(TLIST); await settle();
  const afterFirst = b.notified();
  assert.ok(afterFirst > 0, "첫 읽기 결과가 둘째 자리에 알려지지 않았어요");
  a.render(TP).reload(); a.render(TP);
  const onStart = b.notified();
  assert.ok(onStart > afterFirst, "다시 읽기를 시작해도 누르지 않은 자리에 알림이 없어요");
  h.of(TP)[1]!.resolve({ ...TLIST, targets: [] }); await settle();
  assert.ok(b.notified() > onStart, "다시 읽은 결과가 누르지 않은 자리에 알려지지 않았어요");
  // 둘 다 떠난 뒤 도는 읽기가 끝나도 아무 자리에도 알리지 않아요
  a.render(TP).reload(); a.render(TP);
  a.unmount(); b.unmount();
  const gone = { a: a.notified(), b: b.notified() };
  h.of(TP)[2]!.resolve(TLIST); await settle();
  assert.deepEqual({ a: a.notified(), b: b.notified() }, gone);
  assert.equal(h.mount().render(TP).data, undefined, "떠난 뒤 끝난 읽기가 남았어요");
});

// ORB-434: 일반 「배포 카드 받기」의 커밋 읽기(head)는 전체 신호로 돈다. 화면은 읽은 값이 있어야 제출을 켜므로, 알림이 잦아도 첫 읽기가 끝나면 값이 오고 다시 읽는 동안에도 값을 지녀야 한다(D7-3 처럼 계속 꺼지지 않게).
// 다시 읽어 값이 바뀌면 화면은 처음 본 커밋을 지닌 채 「바뀌었어요(앞 → 뒤)」로 제출을 끈다(리뷰 C 중간 1, bm-da-deploy) - 다시 읽기는 바뀐 것을 알아채는 길이다.
test("ORB-434 커밋 읽기(head)는 알림이 잦아도 첫 읽기가 끝나면 값을 주고, 그 뒤 다시 읽는 동안에도 값을 지녀요", async () => {
  const h = harness();
  const HP = "/api/deploy/targets/t/head?root=root&branch=main&remote=origin";
  const head = { commit: "a".repeat(40), tree: "b".repeat(40) };
  h.render(HP);
  for (let tick = 1; tick <= 5; tick++) h.render(HP, tick);
  assert.equal(h.of(HP).length, 1, "끝나지 않은 읽기 위에 새 읽기를 쌓았어요");
  h.of(HP)[0]!.resolve(head); await settle();
  const after = h.render(HP, 5);
  assert.deepEqual(after.data, head, "알림이 잦아 첫 커밋 읽기가 값을 주지 못했어요");
  for (let tick = 6; tick <= 10; tick++) assert.deepEqual(h.render(HP, tick).data, head, "다시 읽는 동안 커밋이 비었어요");
  assert.ok(h.of(HP).length <= 3, `알림마다 새 읽기를 쌓았어요(${h.of(HP).length})`);
});
