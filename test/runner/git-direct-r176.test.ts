// ORB-176 - 데몬 문맥(작업 신호)의 git 읽기는 git 하나만 띄운다.
// #79 는 Windows 에서 읽기마다 작업 개체 보조(PowerShell)와 node 실행기를 더 띄워, 실제 데몬의 카드·출처·게이트가 두 배 가까이 느려졌다(UAT40 7회차).
import assert from "node:assert/strict";
import cp from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import test, { after } from "node:test";
import { beginShutdown, runForApp, shutdownSignal } from "../../src/core/drain.ts";
import { gitStopConfirmed, tryGitAsync } from "../../src/runner/git.ts";
import { cleanup, memApp } from "../web/helpers.ts";
import { initRepo } from "./helpers.ts";

after(cleanup);

test("ORB176 Git: 작업 신호 안의 git 읽기는 git 만 띄운다 - 작업 개체 보조(PowerShell)·node 실행기 0, 결과·확인은 그대로", async () => {
  const { dir, head } = initRepo({ "x.txt": "fixture\n" }), app = memApp();
  const original = cp.spawn, spawned: string[] = [];
  cp.spawn = ((file: string, args: string[], opts: cp.SpawnOptions) => { spawned.push(String(file)); return original(file, args, opts); }) as typeof cp.spawn;
  syncBuiltinESMExports();
  try {
    for (let i = 0; i < 3; i++) {
      const r = await runForApp(app, () => tryGitAsync(dir, ["rev-parse", "HEAD"]));
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout.trim(), head);
    }
    const missing = await runForApp(app, () => tryGitAsync(dir, ["rev-parse", "--verify", "--quiet", "missing-ref"]));
    assert.equal(missing.status, 1, "정상 종료한 git 의 종료 코드를 바꿨다");
    assert.deepEqual(spawned, ["git", "git", "git", "git"], "git 읽기마다 다른 프로세스(작업 개체 보조·실행기)를 더 띄웠다");
    assert.equal(gitStopConfirmed(shutdownSignal(app)), true, "취소하지 않은 읽기를 모름으로 남겼다");
  } finally {
    cp.spawn = original;
    syncBuiltinESMExports();
    beginShutdown(app);
  }
});
