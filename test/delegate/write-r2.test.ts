import assert from "node:assert/strict";
import cp from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { existsSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { delegate } from "../../src/delegate/index.ts";
import { removeWorktreeDir } from "../../src/delegate/delegate.ts";
import { git } from "../../src/runner/git.ts";
import { normalizePath } from "../../src/runner/repos.ts";
import { initRepo, tmp } from "../runner/helpers.ts";
import { terminateOffload } from "../../src/web/offload.ts";
import { cleanup, leftoverWorktrees, refOf, runOf, stubAdmissions, world } from "./helpers.ts";

stubAdmissions();
after(async () => { await terminateOffload(); cleanup(); });

test("ORB79-R2 delegate: 브랜치 쓰기 결과가 모름이어도 실제 ref가 후보이면 정상 후보로 남긴다", async () => {
  const w = world();
  const other = initRepo({ "other.txt": "other\n" });
  const original = cp.spawnSync;
  let injected = 0;
  cp.spawnSync = ((file: string, args: string[], opts: cp.SpawnSyncOptions) => {
    const result = original(file, args, opts);
    if (file === "git" && normalizePath(String(opts.cwd)) === normalizePath(w.dir) && args.includes("update-ref")) {
      assert.equal(result.status, 0); injected++; return { ...result, status: null };
    }
    return result;
  }) as typeof cp.spawnSync;
  syncBuiltinESMExports();
  let result;
  try {
    git(other.dir, ["update-ref", "refs/heads/unrelated", other.head]);
    assert.equal(injected, 0, "다른 저장소의 쓰기에 주입했다");
    assert.equal(refOf(other.dir, "refs/heads/unrelated"), other.head);
    result = await delegate(w.app, { workItemId: w.work.id, actor: "person:test", trigger: "human" });
  }
  finally { cp.spawnSync = original; syncBuiltinESMExports(); }
  assert.ok(injected);
  assert.equal(injected, 1);
  assert.equal(result.status, "succeeded", result.outcome);
  const run = runOf(w.app, result.runId);
  assert.equal(refOf(w.dir, `refs/heads/${String(run.refs.branch)}`), run.refs.commit);
  assert.deepEqual(leftoverWorktrees(w), []);
});

test("ORB79-R2 delegate: 폴더가 없어져도 prune 결과가 모르면 등록 정리를 완료로 알리지 않는다", async () => {
  const w = world(), dir = join(tmp("orbit-r2-prune-"), "w");
  git(w.dir, ["worktree", "add", "--detach", "--quiet", dir, w.base]);
  const original = cp.spawnSync;
  cp.spawnSync = ((file: string, args: string[], opts: cp.SpawnSyncOptions) => {
    const at = args.indexOf("worktree"), replace = file === "git" && args[at + 1] === "prune";
    const result = original(file, replace ? ["version"] : args, opts);
    return replace ? { ...result, status: null } : result;
  }) as typeof cp.spawnSync;
  syncBuiltinESMExports();
  try {
    const result = await removeWorktreeDir(w.dir, dir);
    assert.equal(existsSync(dir), false);
    assert.ok(git(w.dir, ["worktree", "list", "--porcelain"]).includes(dir.replaceAll("\\", "/")), "미정리 등록을 재현하지 못했다");
    assert.match(result ?? "", /등록.*확인|모름/);
  } finally { cp.spawnSync = original; syncBuiltinESMExports(); git(w.dir, ["worktree", "prune"]); }
});
