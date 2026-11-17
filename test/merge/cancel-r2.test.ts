import assert from "node:assert/strict";
import cp from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import test, { after } from "node:test";
import { beginShutdown, runForApp } from "../../src/core/drain.ts";
import { mergeNow } from "../../src/merge/merge.ts";
import { loadMergeObservations } from "../../src/merge/records.ts";
import { commonDir, git, gitSpawns } from "../../src/runner/git.ts";
import { normalizePath } from "../../src/runner/repos.ts";
import { storeFor } from "../../src/runner/store.ts";
import { cleanup } from "../web/helpers.ts";
import { cardScenario } from "../runner/helpers.ts";
import { decide, gateOf, IDENTITY, mergeWorld, moveMain, oidOf, throwsCode, web } from "./helpers.ts";

after(cleanup);
type Mode = "normal" | "cancel" | "unknown-new" | "unknown-old" | "unknown-other";

async function attempt(mode: Mode, checkedOut = false) {
  const w = await mergeWorld();
  await decide(w);
  if (checkedOut) git(w.path, ["checkout", "-q", "main"]);
  const req = { projectId: w.projectId, path: w.path, head: w.s.head, base: w.s.base };
  const gate = await gateOf(w, req);
  assert.equal(gate.verdict, "PASS");
  const third = mode === "unknown-other" ? git(w.path, ["commit-tree", `${w.s.base}^{tree}`, "-p", w.s.base, "-m", "third"], { configs: IDENTITY }).trim() : "";
  const original = cp.spawnSync;
  const other = await cardScenario({ check: "none" });
  let injected = 0;
  cp.spawnSync = ((file: string, args: string[], opts: cp.SpawnSyncOptions) => {
    const at = args.indexOf("update-ref");
    const selected = file === "git" && normalizePath(String(opts.cwd)) === normalizePath(w.path) && (at !== -1 || (checkedOut && args.includes("--ff-only")));
    const argv = [...args];
    if (selected && at !== -1) {
      if (mode === "unknown-old") argv[at + 4] = argv[at + 5]!;
      if (mode === "unknown-other") argv[at + 4] = third;
    }
    const result = original(file, argv, opts);
    if (selected && mode !== "normal") {
      assert.equal(result.status, 0); injected++;
      if (mode === "cancel") beginShutdown(w.app);
      else return { ...result, status: null };
    }
    return result;
  }) as typeof cp.spawnSync;
  syncBuiltinESMExports();
  const calls: string[][] = [];
  gitSpawns.calls = calls;
  let value: Awaited<ReturnType<typeof mergeNow>> | null = null, error: unknown = null;
  try {
    git(other.dir, ["update-ref", "refs/heads/unrelated", other.head]);
    assert.equal(injected, 0, "다른 저장소의 쓰기에 주입했다");
    assert.equal(oidOf(other.dir, "refs/heads/unrelated"), other.head);
    value = await runForApp(w.app, () => mergeNow(w.app, { ...req, person: w.owner, seenGateHash: gate.gateHash, via: web }));
  }
  catch (e) { error = e; }
  finally { cp.spawnSync = original; syncBuiltinESMExports(); gitSpawns.calls = null; }
  assert.equal(injected, mode === "normal" ? 0 : 1);
  return { w, value, error, calls: calls.length, tip: oidOf(w.path, "refs/heads/main"), observations: loadMergeObservations(storeFor(commonDir(w.path))).items, third };
}

test("ORB79-R2 merge: 정상 merge의 Git 실행 수와 모니터링 1건", async t => {
  const r = await attempt("normal");
  t.diagnostic(`normal-merge-git-calls=${r.calls}`);
  assert.equal(r.error, null);
  assert.equal(r.observations.length, 1);
  assert.equal(r.tip, r.value?.newOid);
});

test("ORB79-R2 merge: update-ref 완료 직후 취소되어도 성공과 모니터링 1건을 남긴다", async t => {
  const r = await attempt("cancel");
  t.diagnostic(`cancel-after-write-git-calls=${r.calls}`);
  assert.equal(r.error, null, String(r.error));
  assert.equal(r.observations.length, 1);
  assert.equal(r.tip, r.value?.newOid);
});

test("ORB79-R2 merge: 종료 결과가 모름이어도 ref가 새 커밋이면 성공으로 기록한다", async t => {
  const r = await attempt("unknown-new");
  t.diagnostic(`uncertain-merge-git-calls=${r.calls}`);
  assert.equal(r.error, null, String(r.error));
  assert.equal(r.observations.length, 1);
  assert.equal(r.tip, r.value?.newOid);
});

test("ORB79-R2 merge: 모르는 종료 뒤 ref가 옛 값이면 TARGET_MOVED이고 기록하지 않는다", async () => {
  const r = await attempt("unknown-old");
  assert.match(String(r.error), /TARGET_MOVED/);
  assert.equal(r.tip, r.w.s.base);
  assert.equal(r.observations.length, 0);
});

test("ORB79-R2 merge: 모르는 종료 뒤 ref가 다른 값이면 HOLD이고 미변경을 주장하지 않는다", async () => {
  const r = await attempt("unknown-other");
  assert.equal((r.error as { code: string })?.code, "HOLD");
  assert.doesNotMatch(String(r.error), /바꾸지 않았다|그대로다/);
  assert.equal(r.tip, r.third);
  assert.equal(r.observations.length, 0);
});

test("ORB79-R2 merge: 확실한 CAS 비교 실패는 TARGET_MOVED를 유지한다", async () => {
  const w = await mergeWorld(); await decide(w);
  const gate = await gateOf(w);
  let moved = "";
  await throwsCode(() => mergeNow(w.app, { projectId: w.projectId, path: w.path, person: w.owner, seenGateHash: gate.gateHash, via: web, beforeRef: () => { moved = moveMain(w.path); } }), "CONFLICT", /TARGET_MOVED/);
  assert.equal(oidOf(w.path, "refs/heads/main"), moved);
});

test("ORB79-R2 merge: 체크아웃한 가지의 빨리 감기 직후 취소되어도 성공으로 기록한다", async () => {
  const r = await attempt("cancel", true);
  assert.equal(r.error, null, String(r.error));
  assert.equal(r.observations.length, 1);
  assert.equal(r.tip, r.value?.newOid);
});
