// 일꾼 스레드(ORB-48) — 답 한 번 못 한 일꾼이 연달아 죽으면 끝없이 다시 띄우지 않는다. 세 번째에서 이 프로세스는 일꾼을 끄고
// 이 스레드에서 같은 계산을 한다(결과는 같다). 일꾼을 끄는 상태는 프로세스 전체라 이 파일 하나에 따로 둔다.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { cardState } from "../../src/web/gitcards.ts";
import { cardStateOff, offloadEnabled, terminateOffload } from "../../src/web/offload.ts";
import { cardScenario } from "../runner/helpers.ts";
import { cleanup, confirmWorkerStopsOnWindows, memApp } from "./helpers.ts";

after(cleanup);

test("답 못 한 일꾼이 연달아 3번 죽으면 일꾼을 끄고 이 스레드에서 같은 계산을 한다 - 위임한 일은 매번 같은 결과로 끝난다", async (t) => {
  // 확인된 정지 뒤의 복구를 본다. Windows 는 진행 중 git 을 끊으면 모름이라(#176) 일꾼의 정지 확인 답만 흉내 낸다.
  t.after(confirmWorkerStopsOnWindows());
  const s = await cardScenario({ check: "pass", review: "clean" });
  const app = memApp({ home: s.home });
  const want = (await cardState(app, s.dir));
  for (let i = 0; i < 3; i++) {
    assert.equal(offloadEnabled(), true, `${i}번째 전에 일꾼이 꺼졌다`);
    const p = cardStateOff(app, s.dir); // 새 일꾼을 띄운다(앞 일꾼은 죽었다)
    await terminateOffload(); // 답하기 전에 죽인다
    assert.deepEqual(await p, want, "죽은 일꾼에 위임한 일이 같은 결과로 끝나지 않았다");
  }
  assert.equal(offloadEnabled(), false, "답 못 한 일꾼이 3번 죽었는데 계속 다시 띄운다");
  // 이제 이 스레드에서 바로 계산한다 — 약속이 타이머보다 먼저 풀린다(일꾼에 맡겼다면 계산 동안 타이머가 먼저 돈다).
  const order: string[] = [];
  const q = cardStateOff(app, s.dir).then((v) => (order.push("done"), v));
  setTimeout(() => order.push("tick"), 0);
  assert.deepEqual(await q, want);
  assert.deepEqual(order, ["tick", "done"], "일꾼을 끈 뒤에도 일꾼에 맡겼다");
});
