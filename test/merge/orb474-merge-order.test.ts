import assert from "node:assert/strict";
import test, { after } from "node:test";
import { mergeMain } from "../../src/cli/merge.ts";
import type { App } from "../../src/core/app.ts";
import { openApp } from "../../src/daemon/daemon.ts";
import { mergeGate, type GateResult } from "../../src/merge/gate.ts";
import { loadMergeObservations } from "../../src/merge/records.ts";
import { addRepo } from "../../src/org/projects.ts";
import { startRun } from "../../src/org/runs.ts";
import { createWork, transitionWork, updateWork } from "../../src/org/work.ts";
import { commonDir, git, gitSpawns } from "../../src/runner/git.ts";
import { storeFor } from "../../src/runner/store.ts";
import { terminateOffload } from "../../src/web/offload.ts";
import { commit } from "../runner/helpers.ts";
import { cleanup, client, login, serve } from "../web/helpers.ts";
import { decide, gateOf, mergeWorld, oidOf } from "./helpers.ts";

after(async () => { await terminateOffload(); await cleanup(); });

function issues(app: App, projectId: string) {
  const first = createWork(app, { projectId, title: "결제 이슈", kind: "incident" }, "test");
  const work = createWork(app, { projectId, title: "주문 이슈", dependsOn: [first.id] }, "test");
  return { first, work };
}

function record(app: App, projectId: string, workItemId: string, repoRoot: string, head: string) {
  startRun(app, { kind: "delegate", projectId, workItemId, refs: { repoRoot, commit: head } });
}

const waitingRow = (g: GateResult) => g.explain.find((r) => r.code === "ORDER_WAITING");

test("D3 real GET and merge POST enforce ORDER_WAITING and release the original hash when the earlier issue is done", async () => {
  const w = await mergeWorld();
  const root = w.project.repos[0]!.rootCommit;
  const { first, work } = issues(w.app, w.projectId);
  await decide(w);
  const ws = await serve(w.app);
  const c = client(ws, await login(w.app, ws, w.owner.id));
  const path = `/api/projects/${w.projectId}/repos/${root}`;
  const getGate = async () => {
    const res = await c.get(`${path}/merge-gate`);
    assert.equal(res.status, 200, res.text);
    return res.json as GateResult;
  };
  const tryMerge = (gate: GateResult) => c.post(`${path}/merge`, {
    head: gate.head, base: gate.base, target: gate.targetRef, seenGateHash: gate.gateHash,
    orderWaits: { [root]: [] },
  });

  const old = await getGate();
  assert.equal(old.verdict, "PASS", JSON.stringify(old.explain));
  assert.equal(waitingRow(old), undefined);
  const calls: string[][] = [];
  gitSpawns.calls = calls;
  try {
    const direct = await gateOf(w);
    assert.equal(direct.gateHash, old.gateHash);
    assert.ok(!calls.some((args) => args[0] === "cat-file" && args.some((a) => a.startsWith("--batch-check"))));
  } finally {
    gitSpawns.calls = null;
  }

  record(w.app, w.projectId, work.id, root, w.s.head);
  const held = await getGate();
  assert.equal(held.verdict, "HOLD");
  assert.deepEqual(held.reasons, []);
  assert.deepEqual(held.blockers.map((b) => b.code), ["ORDER_WAITING"]);
  assert.deepEqual(waitingRow(held), {
    code: "ORDER_WAITING", text: "먼저 끝나야 할 이슈가 있어요: 결제 이슈",
    detail: { workId: work.id, waiting: [{ id: first.id, title: first.title }] },
  });
  assert.notEqual(held.gateHash, old.gateHash);
  const changed = await tryMerge(old);
  assert.equal(changed.status, 409, changed.text);
  assert.match(changed.text, /GATE_CHANGED/);
  const blocked = await tryMerge(held);
  assert.equal(blocked.status, 409, blocked.text);
  assert.match(blocked.text, /ORDER_WAITING/);
  assert.equal(oidOf(w.path, "refs/heads/main"), old.targetOid);
  assert.deepEqual(loadMergeObservations(storeFor(commonDir(w.path))).items, []);

  const renamed = updateWork(w.app, first.id, first.version, { title: "결제 계약 이슈" }, "test");
  const same = await getGate();
  assert.notEqual(waitingRow(same)?.text, waitingRow(held)?.text);
  assert.equal(waitingRow(same)?.detail?.waiting[0]?.title, renamed.title);
  assert.equal(same.gateHash, held.gateHash);

  transitionWork(w.app, first.id, "done", `person:${w.owner.id}`);
  const released = await getGate();
  assert.equal(released.verdict, "PASS", JSON.stringify(released.explain));
  assert.equal(waitingRow(released), undefined);
  assert.equal(released.gateHash, old.gateHash);
  assert.notEqual(released.gateHash, held.gateHash);
  const merged = await tryMerge(released);
  assert.equal(merged.status, 200, merged.text);
  assert.notEqual(oidOf(w.path, "refs/heads/main"), old.targetOid);
});

test("D3 a follow-up commit and a real rebase still carry the waiting issue", async () => {
  const w = await mergeWorld({ check: "none", review: "none" });
  const root = w.project.repos[0]!.rootCommit;
  const { work } = issues(w.app, w.projectId);
  record(w.app, w.projectId, work.id, root, w.s.head);
  const further = commit(w.path, { "following.txt": "next\n" }, "following");
  const lifted = await gateOf(w, { head: further });
  assert.equal(lifted.verdict, "HOLD");
  assert.equal(waitingRow(lifted)?.detail?.workId, work.id);

  git(w.path, ["switch", "-c", "new-base", "main"]);
  commit(w.path, { "base-new.txt": "base\n" }, "new base");
  git(w.path, ["rebase", "new-base", "feat"]);
  const rebased = await gateOf(w);
  assert.notEqual(rebased.head, further);
  assert.equal(rebased.verdict, "HOLD");
  assert.equal(waitingRow(rebased)?.detail?.workId, work.id);
});

test("D3 ORDER_UNKNOWN holds when the worker snapshot is missing its root or the dependency table cannot be read", async () => {
  const w = await mergeWorld();
  const { work } = issues(w.app, w.projectId);
  record(w.app, w.projectId, work.id, w.project.repos[0]!.rootCommit, w.s.head);
  await decide(w);
  const req = { projectId: w.projectId, path: w.path };
  const missing = await mergeGate(w.app, { ...req, orderWaits: {} });
  w.app.db.exec("DROP TABLE work_deps");
  const unreadable = await mergeGate(w.app, req);
  for (const gate of [missing, unreadable]) {
    assert.equal(gate.verdict, "HOLD");
    assert.deepEqual(gate.blockers.map((b) => b.code), ["ORDER_UNKNOWN"]);
    assert.match(gate.explain[0]?.text ?? "", /다시 판정해 주세요/);
    assert.equal(Object.hasOwn(gate.explain[0]!, "detail"), false);
  }
});

test("D3 orbit merge gate prints the ORDER_WAITING reason from explain", async () => {
  const w = await mergeWorld({ check: "none", review: "none" });
  const app = openApp(w.s.home);
  try {
    const p = addRepo(app, { repoDir: w.path, actor: "test" });
    const { work } = issues(app, p.id);
    record(app, p.id, work.id, p.repos[0]!.rootCommit, w.s.head);
  } finally {
    app.db.close();
  }
  let out = "";
  let err = "";
  const status = await mergeMain("gate", [], { cwd: w.path, env: process.env, out: (s) => { out += s; }, err: (s) => { err += s; } }, w.s.home);
  assert.equal(status, 1, err);
  assert.match(out, /ORDER_WAITING: 먼저 끝나야 할 이슈가 있어요: 결제 이슈/);
});
