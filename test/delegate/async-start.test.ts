import assert from "node:assert/strict";
import test, { after } from "node:test";
import { beginShutdown } from "../../src/core/drain.ts";
import { OrbitError } from "../../src/core/errors.ts";
import { beginDelegate } from "../../src/delegate/index.ts";
import { listRuns } from "../../src/org/runs.ts";
import { getWork } from "../../src/org/work.ts";
import { cleanup, stubAdmissions, world } from "./helpers.ts";

after(cleanup);
stubAdmissions();

test("ORB-79 R9: 시작 준비의 await 동안 종료되면 입장 tx·run·체크아웃 전에 멈춘다", async () => {
  const w = world();
  const pending = beginDelegate(w.app, { workItemId: w.work.id, trigger: "human", actor: "test" });
  beginShutdown(w.app);
  await assert.rejects(pending, (e: unknown) => e instanceof OrbitError && e.code === "HOLD");
  assert.equal(listRuns(w.app).length, 0);
  assert.equal(getWork(w.app, w.work.id).checkoutRunId, null);
});

test("ORB-79 R9: 시작 준비의 await 동안 일감 version이 바뀌면 run을 만들지 않는다", async () => {
  const w = world();
  const pending = beginDelegate(w.app, { workItemId: w.work.id, seenVersion: w.work.version, trigger: "human", actor: "test" });
  w.app.db.prepare("UPDATE work_items SET version = version + 1 WHERE id = ?").run(w.work.id);
  await assert.rejects(pending, (e: unknown) => e instanceof OrbitError && e.code === "CONFLICT");
  assert.equal(listRuns(w.app).length, 0);
  assert.equal(getWork(w.app, w.work.id).checkoutRunId, null);
});
