// ORB-329 덧붙임 3 — 일감 담당 칸이 '앞 일감 X 다음 차례예요'만 말해 바로 다음처럼 읽혔다. 앞에 몇 개인지 같은 순서(nextPickup)로 센다.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { pickupAhead, pickupStatus } from "../../src/heartbeat/pickup-scope.ts";
import { createWork, getWork } from "../../src/org/work.ts";
import { cleanup, clock } from "../web/helpers.ts";
import { world } from "./helpers.ts";

after(cleanup);

test("ORB-329 덧붙임 3: 앞에 할 일이 셋이면 담당 칸에 앞 일감 수(3)를 싣고, 하나면 싣지 않는다", () => {
  const c = clock();
  const w = world({ now: c.now, agent: { autoPickup: true, brain: "fake" } });
  const a = createWork(w.app, { projectId: w.project.id, title: "앞 1", priority: "P1" }, "test");
  const b = createWork(w.app, { projectId: w.project.id, title: "앞 2", priority: "P1" }, "test");
  const d = createWork(w.app, { projectId: w.project.id, title: "앞 3", priority: "P1" }, "test");
  const last = createWork(w.app, { projectId: w.project.id, title: "맨 뒤", priority: "P3" }, "test");
  assert.equal(pickupAhead(w.app, w.project.id, w.lead, last.id), 3);
  const s = pickupStatus(w.app, getWork(w.app, last.id));
  assert.equal(s?.after?.ahead, 3, "앞에 여럿인데 몇 개인지 말하지 않는다");
  assert.ok([a.id, b.id, d.id].includes(s!.after!.id));
  // 바로 다음(앞에 하나)이면 예전 꼴 그대로 — ahead 없음
  const second = [a, b, d].find((x) => x.id !== s!.after!.id && pickupAhead(w.app, w.project.id, w.lead, x.id) === 1)!;
  assert.equal(pickupStatus(w.app, getWork(w.app, second.id))?.after?.ahead, undefined);
});
