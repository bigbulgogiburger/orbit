import assert from "node:assert/strict";
import cp from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import test, { after } from "node:test";
import { beginShutdown, runForApp, trackBackground } from "../../src/core/drain.ts";
import { startDaemon } from "../../src/daemon/daemon.ts";
import { mergeNow } from "../../src/merge/merge.ts";
import { loadMergeObservations } from "../../src/merge/records.ts";
import { addPerson, addRepo } from "../../src/org/projects.ts";
import { commonDir } from "../../src/runner/git.ts";
import { normalizePath } from "../../src/runner/repos.ts";
import { storeFor } from "../../src/runner/store.ts";
import { cardScenario, tmp } from "../runner/helpers.ts";
import { cleanup } from "../web/helpers.ts";
import { decide, gateOf, mergeWorld, oidOf, web } from "./helpers.ts";

after(cleanup);

test("ORB79-R3 구조: 최종 ref 쓰기부터 모니터링·감사 기록까지 await가 없다", () => {
  const source = readFileSync(new URL("../../src/merge/merge.ts", import.meta.url), "utf8");
  const start = source.indexOf("req.beforeRef?.();"), end = source.indexOf("return recordMerge(", start);
  assert.ok(start >= 0 && end > start);
  assert.doesNotMatch(source.slice(start, end), /\bawait\b/, "ref 쓰기와 기록 사이에 종료 처리가 끼어들 수 있다");
  assert.doesNotMatch(source, /async function (?:verifyRefWrite|recordMerge)\b/);
});

test("ORB79-R3 종료: 5초 drain을 넘는 쓰기도 ref·모니터링·감사가 DB 종료 전에 함께 남는다", async t => {
  const s = await cardScenario({ check: "pass", review: "clean" });
  const d = await startDaemon({ home: s.home, port: 0, env: {}, log: () => {} });
  const owner = addPerson(d.app, { name: "owner" }, "test"), project = addRepo(d.app, { repoDir: s.dir, actor: "test" });
  const w = { s, app: d.app, owner, project, projectId: project.id, path: s.dir };
  const store = storeFor(commonDir(w.path));
  let stopping: Promise<void> | undefined, requested = 0, auditAtClose = -1;
  const events: string[] = [];
  const close = d.app.db.close.bind(d.app.db);
  d.app.db.close = () => {
    auditAtClose = Number(d.app.db.prepare("SELECT COUNT(*) AS n FROM audit WHERE action = 'merge.run'").get()?.n);
    events.push("db-close"); close();
  };
  const spawn = cp.spawn, spawnSync = cp.spawnSync;
  const select = (file: string, args: string[], cwd: cp.SpawnOptions["cwd"]): boolean => file === "git" && args.includes("update-ref") && normalizePath(String(cwd)) === normalizePath(w.path);
  const requestStop = () => { requested++; events.push("drain-start"); stopping = d.stop("r3: write started"); };
  let pending: Promise<Awaited<ReturnType<typeof mergeNow>>> | undefined;
  try {
    await decide(w);
    const gate = await gateOf(w);
    assert.equal(gate.verdict, "PASS");
    cp.spawnSync = ((file: string, args: string[], opts: cp.SpawnSyncOptions) => {
      if (!select(file, args, opts.cwd)) return spawnSync(file, args, opts);
      requestStop();
      assert.equal(spawnSync(process.execPath, ["-e", "setTimeout(()=>{},6100)"], { windowsHide: true, stdio: "ignore" }).status, 0);
      const result = spawnSync(file, args, opts); events.push("write-return"); return result;
    }) as typeof cp.spawnSync;
    // 수정 전 비동기 경로도 같은 지점에서 멈추게 해 실제 drain 경합을 재현한다.
    cp.spawn = ((file: string, args: string[], opts: cp.SpawnOptions) => {
      if (!select(file, args, opts.cwd)) return spawn(file, args, opts);
      requestStop();
      const script = join(tmp("orbit-r3-delay-"), "write.mjs");
      writeFileSync(script, `import{spawnSync}from'node:child_process';await new Promise(r=>setTimeout(r,6100));const x=spawnSync('git',${JSON.stringify(args)},{cwd:${JSON.stringify(String(opts.cwd))},env:process.env,encoding:'utf8',windowsHide:true});process.stdout.write(x.stdout??'');process.stderr.write(x.stderr??'');process.exitCode=x.status??1;`);
      const child = spawn(process.execPath, [script], opts); child.once("close", () => events.push("write-return")); return child;
    }) as typeof cp.spawn;
    syncBuiltinESMExports();
    pending = trackBackground(d.app, "r3-merge", runForApp(d.app, () => mergeNow(d.app, { projectId: project.id, path: w.path, person: owner, seenGateHash: gate.gateHash, via: web })));
    const outcome = await pending.then(value => ({ value, error: null }), (error: unknown) => ({ value: null, error }));
    await stopping;
    t.diagnostic(`order=${events.join(",")} auditAtClose=${auditAtClose}`);
    assert.ok(requested, "최종 쓰기 장벽에 도달하지 못했다");
    assert.equal(requested, 1);
    assert.equal(outcome.error, null, String(outcome.error));
    assert.equal(oidOf(w.path, "refs/heads/main"), outcome.value?.newOid);
    assert.equal(loadMergeObservations(store).items.length, 1);
    assert.equal(auditAtClose, 1);
    assert.ok(events.indexOf("write-return") < events.indexOf("db-close"));
  } finally {
    cp.spawn = spawn; cp.spawnSync = spawnSync; syncBuiltinESMExports();
    await pending?.catch(() => {}); await d.stop("r3 cleanup");
  }
});

test("ORB79-R3 종료: 쓰기 시작 전에 종료하면 대상 ref와 모니터링이 모두 없다", async () => {
  const w = await mergeWorld(); await decide(w); const gate = await gateOf(w);
  await assert.rejects(runForApp(w.app, () => mergeNow(w.app, { projectId: w.projectId, path: w.path, person: w.owner, seenGateHash: gate.gateHash, via: web, beforeRef: () => beginShutdown(w.app) })), /종료 중/);
  assert.equal(oidOf(w.path, "refs/heads/main"), w.s.base);
  assert.equal(loadMergeObservations(storeFor(commonDir(w.path))).items.length, 0);
});
