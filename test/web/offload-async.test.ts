import assert from "node:assert/strict";
import { Worker } from "node:worker_threads";
import test, { after } from "node:test";
import { readContext } from "../../src/runner/context.ts";
import { type Reply } from "../../src/web/offload.ts";
import { cardScenario } from "../runner/helpers.ts";
import { cleanup } from "./helpers.ts";

after(cleanup);

test("ORB-79 R7: worker는 미완료 Promise가 아닌 실제 context를 reply에 넣는다", async () => {
  const s = await cardScenario({ check: "none" });
  const opts = { repoDir: s.dir, home: s.home, includeDiff: true };
  const want = await readContext(opts);
  const worker = new Worker(new URL("../../src/web/offload-worker.ts", import.meta.url));
  try {
    const reply = await new Promise<Reply | { ok: false; name: string }>((done) => {
      worker.once("message", done);
      worker.once("error", (e) => done({ ok: false, name: e instanceof Error ? e.name : "worker error" }));
      worker.once("exit", () => done({ ok: false, name: "worker exited" }));
      worker.postMessage({ id: 1, kind: "context", opts, home: s.home, nowMs: 0 });
    });
    assert.equal(reply.ok, true, "worker가 값을 await하지 않았다(대체 계산으로 숨기지 않는다)");
    assert.ok(reply.ok);
    assert.deepEqual(reply.value, want);
  } finally {
    await worker.terminate();
  }
});
