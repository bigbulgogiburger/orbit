// 로컬 머지 게이트(ORB-15) - 새 head·대상 이동·CAS·충돌·작업 폴더. 원래 gate.test.ts 의 시험 본문을 그대로 나눴다.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { mergeGate } from "../../src/merge/gate.ts";
import { mergeNow } from "../../src/merge/merge.ts";
import { loadMergeObservations } from "../../src/merge/records.ts";
import { addPerson, addRepo } from "../../src/org/projects.ts";
import { runCheck } from "../../src/runner/check.ts";
import { commonDir, git } from "../../src/runner/git.ts";
import { approveRepo } from "../../src/runner/repos.ts";
import { runReview } from "../../src/runner/review.ts";
import { storeFor } from "../../src/runner/store.ts";
import { commit, initRepo, policyText, projectFiles, tapScript, tmp, writeAgents } from "../runner/helpers.ts";
import { cleanup, memApp } from "../web/helpers.ts";
import { type World, decide, mergeWorld, moveMain, oidOf, gateOf, throwsCode, web } from "./helpers.ts";

after(cleanup);

test("FX 2: 같은 저장소에서 서로 다른 branch의 merge도 동시에 실행할 수 없다", async () => {
  const w = await mergeWorld();
  await decide(w);
  git(w.path, ["branch", "other", "main"]);
  const request = { projectId: w.projectId, path: w.path, person: w.owner, via: web };
  const targets = ["refs/heads/main", "refs/heads/other"];
  const gates = await Promise.all(targets.map((targetRef) => mergeGate(w.app, { ...request, targetRef })));
  assert.deepEqual(gates.map((gate) => gate.verdict), ["PASS", "PASS"]);
  const results = await Promise.allSettled(gates.map((gate) => mergeNow(w.app, {
    ...request, targetRef: gate.targetRef, seenGateHash: gate.gateHash,
  })));
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  const refused = results.findIndex((r) => r.status === "rejected");
  const outcome = results[refused];
  assert.ok(outcome?.status === "rejected");
  assert.equal(outcome.reason.code, "CONFLICT");
  assert.match(outcome.reason.message, /MERGE_IN_PROGRESS/);
  const targetRef = targets[refused]!;
  assert.equal(oidOf(w.path, targetRef), gates[refused]!.targetOid);
  const retry = await mergeGate(w.app, { ...request, targetRef });
  assert.equal(retry.verdict, "PASS");
  assert.ok((await mergeNow(w.app, { ...request, targetRef, seenGateHash: retry.gateHash })).newOid);
});

test("ORB-79 R9: 체크아웃된 대상이 마지막 확인 전에 빨리 감겨도 옛 tip으로 merge 하지 않는다", async () => {
  const w = await mergeWorld();
  await decide(w);
  const wt = join(tmp("orbit-mainwt-race-"), "m");
  git(w.path, ["worktree", "add", "-q", wt, "main"]);
  const gate = await gateOf(w);
  assert.equal(gate.verdict, "PASS");
  let moved = false;
  await throwsCode(() => mergeNow(w.app, { projectId: w.projectId, path: w.path, person: w.owner, seenGateHash: gate.gateHash, via: web, beforeRef: () => {
    moved = true;
    git(wt, ["merge", "--ff-only", "--quiet", w.s.head]);
  } }), "CONFLICT", /TARGET_MOVED/);
  assert.equal(moved, true);
  assert.equal(oidOf(w.path, "refs/heads/main"), w.s.head);
  assert.deepEqual(loadMergeObservations(storeFor(commonDir(w.path))).items, []);
});

test("reject: 새 커밋이 오면 옛 답은 효력이 없다 - 새 head 판정은 HOLD(STALE), 옛 판정 해시로 merge 하면 409", async () => {
  const w = await mergeWorld();
  (await decide(w));
  const g = (await gateOf(w));
  assert.equal(g.verdict, "PASS");
  commit(w.path, { "later.txt": "later\n" }, "later");
  const g2 = (await gateOf(w));
  assert.equal(g2.verdict, "HOLD");
  assert.ok(g2.reasons.includes("STALE"), g2.reasons.join(","));
  assert.ok(g2.reasons.includes("NO_EVIDENCE"), "새 tree 에 검사 기록이 없는데 통과로 봤다");
  assert.notEqual(g2.gateHash, g.gateHash);
  (await throwsCode(async () => (await mergeNow(w.app, { projectId: w.projectId, path: w.path, person: w.owner, seenGateHash: g.gateHash, via: web })), "CONFLICT", /GATE_CHANGED/));
  assert.equal(oidOf(w.path, "refs/heads/main"), w.s.base);
});

test("reject: 대상 branch 가 판정 뒤 움직이면 TARGET_MOVED(HOLD) - 옛 해시는 409", async () => {
  const w = await mergeWorld();
  (await decide(w));
  const g = (await gateOf(w));
  assert.equal(g.verdict, "PASS");
  const moved = moveMain(w.path);
  const g2 = (await gateOf(w, { base: w.s.base }));
  assert.equal(g2.verdict, "HOLD");
  assert.ok(g2.reasons.includes("TARGET_MOVED"), g2.reasons.join(","));
  (await throwsCode(async () => (await mergeNow(w.app, { projectId: w.projectId, path: w.path, person: w.owner, seenGateHash: g.gateHash, via: web })), "CONFLICT", /GATE_CHANGED/));
  assert.equal(oidOf(w.path, "refs/heads/main"), moved);
});

test("reject: merge 커밋을 만든 뒤 대상 ref 가 움직이면 CAS 로 거절 - main 은 남이 옮긴 그대로", async () => {
  const w = await mergeWorld();
  (await decide(w));
  const g = (await gateOf(w));
  let moved = "";
  (await throwsCode(
    async () => (await mergeNow(w.app, { projectId: w.projectId, path: w.path, person: w.owner, seenGateHash: g.gateHash, via: web, beforeRef: () => void (moved = moveMain(w.path)) })),
    "CONFLICT",
    /TARGET_MOVED/,
  ));
  assert.equal(oidOf(w.path, "refs/heads/main"), moved, "CAS 가 남이 옮긴 main 을 덮어썼다");
  assert.deepEqual(loadMergeObservations(storeFor(commonDir(w.path))).items, [], "실패한 merge 가 모니터링으로 남았다");
});

test("reject: 충돌하는 변경은 HOLD(CONFLICT, 합친 결과 모름) - merge도 보류", async () => {
  const { dir } = initRepo(projectFiles(tapScript({ pass: 3 }), policyText(), { "a.txt": "1\n" }));
  git(dir, ["checkout", "-q", "-b", "feat"]);
  const head = commit(dir, { "a.txt": "feat\n" }, "feat");
  git(dir, ["checkout", "-q", "main"]);
  const tip = commit(dir, { "a.txt": "main\n" }, "main");
  git(dir, ["checkout", "-q", "feat"]);
  const home = tmp("orbit-home-");
  approveRepo({ home, repoDir: dir, now: new Date() });
  writeAgents(home, "clean");
  await runCheck({ repoDir: dir, home, env: process.env, base: tip, head });
  const app = memApp({ home });
  const owner = addPerson(app, { name: "주인" }, "test");
  const project = addRepo(app, { repoDir: dir, actor: "test" });
  for (const base of [undefined, tip]) {
    const g = (await mergeGate(app, { projectId: project.id, path: dir, base }));
    assert.equal(g.verdict, "HOLD");
    assert.ok(g.blockers.some((b) => b.code === "CONFLICT"), JSON.stringify(g.blockers));
    assert.equal(g.resultTree, null);
    if (base === undefined) assert.ok(g.reasons.includes("TARGET_MOVED"), "base 가 대상 끝이 아닌데 TARGET_MOVED 가 없다");
    (await throwsCode(async () => (await mergeNow(app, { projectId: project.id, path: dir, base, person: owner, seenGateHash: g.gateHash, via: web })), "HOLD"));
  }
  assert.equal(oidOf(dir, "refs/heads/main"), tip);
});

test("reject: 대상이 head 에 없는 커밋을 가졌으면 합친 결과 tree 가 검사한 tree 와 달라 HOLD(OTHER_TREE·RECHECK_REQUIRED) - 승인이 살아 있어도", async () => {
  const { dir, head: a } = initRepo(projectFiles(tapScript({ pass: 3 })));
  git(dir, ["checkout", "-q", "-b", "feat"]);
  const head = commit(dir, { "feature.txt": "f\n" }, "feature");
  git(dir, ["checkout", "-q", "main"]);
  const tip = commit(dir, { "other.txt": "o\n" }, "other");
  git(dir, ["checkout", "-q", "feat"]);
  assert.notEqual(tip, a);
  const home = tmp("orbit-home-");
  approveRepo({ home, repoDir: dir, now: new Date() });
  writeAgents(home, "clean");
  await runCheck({ repoDir: dir, home, env: process.env, base: tip, head });
  await runReview({ repoDir: dir, home, env: process.env, base: tip, head });
  const app = memApp({ home });
  const owner = addPerson(app, { name: "주인" }, "test");
  const project = addRepo(app, { repoDir: dir, actor: "test" });
  const w = { s: { dir, home, base: tip, head }, app, owner, project, projectId: project.id, path: dir } as World;
  (await decide(w));
  const g = (await gateOf(w, { base: tip }));
  assert.equal(g.verdict, "HOLD");
  assert.notEqual(g.resultTree, g.headTree);
  assert.ok(g.reasons.includes("OTHER_TREE") && g.reasons.includes("RECHECK_REQUIRED"), g.reasons.join(","));
});

test("대상 branch 가 다른 작업 폴더에 체크아웃돼 있으면: 깨끗하면 빨리 감기로 맞추고, 더러우면 손대지 않고 거절", async () => {
  const w = await mergeWorld();
  (await decide(w));
  const wt = join(tmp("orbit-mainwt-"), "m");
  git(w.path, ["worktree", "add", "-q", wt, "main"]);
  writeFileSync(join(wt, ".orbit", "policy.json"), "더러움\n");
  const g = (await gateOf(w));
  assert.equal(g.verdict, "PASS");
  assert.equal(g.checkedOut?.clean, false);
  (await throwsCode(async () => (await mergeNow(w.app, { projectId: w.projectId, path: w.path, person: w.owner, seenGateHash: g.gateHash, via: web })), "CONFLICT", /커밋 안 한 변경/));
  assert.equal(oidOf(w.path, "refs/heads/main"), w.s.base);
  assert.equal(readFileSync(join(wt, ".orbit", "policy.json"), "utf8"), "더러움\n", "더러운 작업 폴더를 건드렸다");

  git(wt, ["checkout", "--", "."]);
  const g2 = (await gateOf(w));
  assert.equal(g2.checkedOut?.clean, true);
  const r = (await mergeNow(w.app, { projectId: w.projectId, path: w.path, person: w.owner, seenGateHash: g2.gateHash, via: web }));
  assert.notEqual(r.syncedWorktree, null);
  assert.equal(oidOf(wt, "HEAD"), r.newOid);
  assert.ok(existsSync(join(wt, "feature.txt")), "작업 폴더가 merge 결과로 맞춰지지 않았다");
  assert.equal(git(wt, ["status", "--porcelain"]).trim(), "");
});
