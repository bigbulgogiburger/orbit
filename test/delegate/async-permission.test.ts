import assert from "node:assert/strict";
import test, { after } from "node:test";
import { listRuns } from "../../src/org/runs.ts";
import { getWork } from "../../src/org/work.ts";
import { gitSpawns } from "../../src/runner/git.ts";
import { client, cleanup as cleanupWeb, login, serve } from "../web/helpers.ts";
import { cleanup, world } from "./helpers.ts";

after(async () => { await cleanupWeb(); cleanup(); });

test("ORB-79 R9: 위임 HTTP 시작 준비 중 권한 철회는 동기 입장 tx에서 다시 거절한다", async () => {
  const w = world();
  const server = await serve(w.app);
  const c = client(server, await login(w.app, server, w.owner.id));
  const calls: string[][] = [];
  let revoked = false;
  calls.push = (...items: string[][]): number => {
    if (!revoked && items.some((a) => a[0] === "rev-parse")) {
      revoked = true;
      w.app.db.prepare("UPDATE people SET role = 'viewer' WHERE id = ?").run(w.owner.id);
      w.app.db.prepare("DELETE FROM project_members WHERE person_id = ? AND project_id = ?").run(w.owner.id, w.project.id);
    }
    return Array.prototype.push.apply(calls, items);
  };
  gitSpawns.calls = calls;
  try {
    const response = await c.post(`/api/work/${w.work.id}/delegate`, {});
    assert.equal(revoked, true);
    assert.equal(response.status, 403);
    assert.equal(listRuns(w.app).length, 0);
    assert.equal(getWork(w.app, w.work.id).checkoutRunId, null);
  } finally { gitSpawns.calls = null; }
});
