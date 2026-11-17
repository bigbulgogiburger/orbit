import assert from "node:assert/strict";
import test, { after } from "node:test";
import { gitSpawns } from "../../src/runner/git.ts";
import { mergeNow } from "../../src/merge/merge.ts";
import { writeAgents } from "../runner/helpers.ts";
import { cleanup } from "../web/helpers.ts";
import { decide, gateOf, mergeWorld, oidOf, web } from "./helpers.ts";

after(cleanup);

test("ORB-79 R9: 게이트의 마지막 화면용 Git 중 리뷰 지침이 바뀌면 옛 PASS를 내보내지 않는다", async () => {
  const w = await mergeWorld();
  await decide(w);
  const before = await gateOf(w);
  assert.equal(before.verdict, "PASS");
  let changed = false;
  const calls: string[][] = [];
  calls.push = (...items: string[][]): number => {
    if (!changed && items.some((a) => a[0] === "worktree")) { changed = true; writeAgents(w.s.home, "findings"); }
    return Array.prototype.push.apply(calls, items);
  };
  gitSpawns.calls = calls;
  try {
    const after = await gateOf(w);
    assert.equal(changed, true);
    assert.equal(after.verdict, "HOLD");
    assert.ok(after.blockers.some((b) => b.code === "EVIDENCE_CHANGED"));
    assert.notEqual(after.gateHash, before.gateHash);
  } finally { gitSpawns.calls = null; }
});

test("ORB-79 R9: merge의 마지막 작업공간 조회 중 권한을 철회하면 대상 ref 쓰기 전에 멈춘다", async () => {
  const w = await mergeWorld();
  await decide(w);
  const gate = await gateOf(w);
  assert.equal(gate.verdict, "PASS");
  const old = oidOf(w.s.dir, "refs/heads/main");
  let removed = false, lists = 0, changed = false;
  const calls: string[][] = [];
  calls.push = (...items: string[][]): number => {
    for (const a of items) {
      if (a[0] === "worktree" && a[1] === "remove") removed = true;
      if (removed && a[0] === "worktree" && a[1] === "list" && ++lists === 2) {
        changed = true;
        w.app.db.prepare("UPDATE people SET role = 'viewer' WHERE id = ?").run(w.owner.id);
        w.app.db.prepare("DELETE FROM project_members WHERE person_id = ? AND project_id = ?").run(w.owner.id, w.projectId);
      }
    }
    return Array.prototype.push.apply(calls, items);
  };
  gitSpawns.calls = calls;
  try {
    await assert.rejects(mergeNow(w.app, { projectId: w.projectId, path: w.path, person: w.owner, via: web, seenGateHash: gate.gateHash }), (e: unknown) => (e as { code?: string }).code === "FORBIDDEN");
    assert.equal(changed, true);
    assert.equal(oidOf(w.s.dir, "refs/heads/main"), old);
    assert.equal(calls.some(a => a[0] === "update-ref"), false);
  } finally { gitSpawns.calls = null; }
});
