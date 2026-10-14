// run 기록(org/runs) — 한 번만 끝난다(두 번째 endRun 은 false), 회수(reapRuns): 내 실행의 run 은 임대가 끝나야, 다른 실행의 run 은
// 주인 프로세스가 죽었을 때만 failed 로 닫고, 임대가 남았거나 주인이 살아 있으면 건드리지 않는다. 거둔 run 은 나중에 성공으로 바뀌지 않는다.
import assert from "node:assert/strict";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import test, { after } from "node:test";
import { type App, makeApp } from "../../src/core/app.ts";
import { listAudit } from "../../src/core/audit.ts";
import { endRun, getRun, listRuns, pidAlive, reapRuns, startRun, touchRun } from "../../src/org/runs.ts";
import { clock, orgApp, throwsCode } from "./helpers.ts";

const children: ChildProcess[] = [];
after(() => {
  for (const c of children.splice(0)) if (c.exitCode === null && c.signalCode === null) c.kill();
});

/** 이미 끝난 프로세스의 pid(죽은 주인). */
function deadPid(): number {
  const r = spawnSync(process.execPath, ["-e", "0"]);
  assert.ok(typeof r.pid === "number" && r.pid > 0);
  assert.equal(pidAlive(r.pid), false, "끝난 프로세스가 살아 있다고 나온다 — 이 시험의 전제가 깨졌다");
  return r.pid;
}

/** 시험 동안 살아 있는 프로세스(살아 있는 주인). after 에서 끈다. */
function livePid(): number {
  const c = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  children.push(c);
  assert.ok(typeof c.pid === "number");
  return c.pid;
}

/** 같은 DB·같은 시계를 쓰는 다른 실행(bootId 가 다르다) — 데몬을 다시 띄운 것과 같다. */
const nextBoot = (app: App): App => makeApp({ home: app.home, db: app.db, now: app.now });

test("startRun: running 으로 시작하고 임대 끝·실행 id·주인 pid 를 남긴다", () => {
  const c = clock();
  const app = orgApp({ now: c.now });
  const r = startRun(app, { kind: "manual", projectId: "prj-1", leaseSec: 60, refs: { commit: "abc" } });
  assert.equal(r.status, "running");
  assert.equal(r.leaseUntil, new Date(c.now().getTime() + 60_000).toISOString());
  assert.equal(r.bootId, app.bootId);
  assert.equal(r.pid, process.pid);
  assert.deepEqual(r.refs, { commit: "abc" });
  assert.equal(r.endedAt, null);
});

test("endRun: 한 번만 끝난다 — 두 번째는 false 이고 처음 결과·감사 기록이 바뀌지 않는다", () => {
  const app = orgApp();
  const r = startRun(app, { kind: "watch", agentId: "agt-1" });
  assert.equal(endRun(app, r.id, { status: "failed", outcome: "check-failed", summary: "1개 실패", refs: { receiptIds: ["rcp-1"] } }), true);
  assert.equal(endRun(app, r.id, { status: "succeeded", outcome: "ok", summary: "덮어쓰기" }), false);
  const now = getRun(app, r.id);
  assert.equal(now.status, "failed");
  assert.equal(now.outcome, "check-failed");
  assert.equal(now.summary, "1개 실패");
  assert.deepEqual(now.refs, { receiptIds: ["rcp-1"] });
  assert.equal(now.leaseUntil, null);
  assert.ok(now.endedAt !== null);
  const ends = listAudit(app, { subject: r.id }).filter((e) => e.action === "run.end");
  assert.equal(ends.length, 1);
  assert.equal(ends[0]?.actor, "agent:agt-1");
});

test("reject: 없는 run 은 endRun·getRun 모두 NOT_FOUND", () => {
  const app = orgApp();
  throwsCode(() => endRun(app, "run-zz-00000000", { status: "failed", outcome: "x" }), "NOT_FOUND");
  throwsCode(() => getRun(app, "run-zz-00000000"), "NOT_FOUND");
});

test("touchRun: 진행 중 run 의 임대를 늘리고 refs 를 합친다 — 끝난 run 은 건드리지 않는다", () => {
  const c = clock();
  const app = orgApp({ now: c.now });
  const r = startRun(app, { kind: "delegate", leaseSec: 60, refs: { commit: "abc" } });
  c.advance(30);
  touchRun(app, r.id, { leaseSec: 120, summary: "중간", refs: { worktree: "wt-1" } });
  const t = getRun(app, r.id);
  assert.equal(t.leaseUntil, new Date(c.now().getTime() + 120_000).toISOString());
  assert.equal(t.summary, "중간");
  assert.deepEqual(t.refs, { commit: "abc", worktree: "wt-1" });
  endRun(app, r.id, { status: "succeeded", outcome: "ok" });
  const ended = getRun(app, r.id);
  touchRun(app, r.id, { leaseSec: 999, summary: "끝난 뒤", pid: 1 });
  assert.deepEqual(getRun(app, r.id), ended);
});

// ── 회수(reap) ─────────────────────────────────────────

test("reapRuns: 내 실행의 run 은 임대가 남아 있으면 거두지 않는다", () => {
  const c = clock();
  const app = orgApp({ now: c.now });
  const r = startRun(app, { kind: "watch", leaseSec: 60 });
  c.advance(59);
  assert.deepEqual(reapRuns(app), []);
  assert.equal(getRun(app, r.id).status, "running");
});

test("reapRuns: 내 실행의 run 이라도 임대가 끝나면 failed / lease-expired 로 닫는다", () => {
  const c = clock();
  const app = orgApp({ now: c.now });
  const r = startRun(app, { kind: "watch", leaseSec: 60 });
  touchRun(app, r.id, { pid: deadPid() });
  c.advance(61);
  const reaped = reapRuns(app);
  assert.deepEqual(
    reaped.map((x) => x.id),
    [r.id],
  );
  const now = getRun(app, r.id);
  assert.equal(now.status, "failed");
  assert.equal(now.outcome, "lease-expired");
  assert.equal(now.leaseUntil, null);
  assert.ok(now.error !== null && now.error.length > 0);
  assert.deepEqual(reapRuns(app), [], "두 번 거두지 않는다");
});

test("reapRuns: 다른 실행의 run 은 주인 프로세스가 살아 있으면 임대가 끝났어도 거두지 않는다", () => {
  const c = clock();
  const old = orgApp({ now: c.now });
  const r = startRun(old, { kind: "delegate", leaseSec: 60 });
  touchRun(old, r.id, { pid: livePid() });
  c.advance(3600);
  const fresh = nextBoot(old);
  assert.notEqual(fresh.bootId, old.bootId);
  assert.deepEqual(reapRuns(fresh), []);
  assert.equal(getRun(fresh, r.id).status, "running");
});

test("reapRuns: 다른 실행의 run 은 임대가 끝나고 주인 pid 가 죽었으면 failed 로 닫는다(주인 잃음)", () => {
  const c = clock();
  const old = orgApp({ now: c.now });
  const r = startRun(old, { kind: "delegate", leaseSec: 60 });
  touchRun(old, r.id, { pid: deadPid() });
  c.advance(61);
  const fresh = nextBoot(old);
  assert.deepEqual(
    reapRuns(fresh).map((x) => x.id),
    [r.id],
  );
  const now = getRun(fresh, r.id);
  assert.equal(now.status, "failed");
  assert.equal(now.outcome, "orphaned");
});

test("reapRuns: 다른 실행의 run 은 주인 pid 가 죽었으면 임대가 남아 있어도 orphaned 로 거둔다(데몬은 시작할 때만 거두므로 기다리면 영영 running)", () => {
  const c = clock();
  const old = orgApp({ now: c.now });
  const r = startRun(old, { kind: "delegate", leaseSec: 900 });
  touchRun(old, r.id, { pid: deadPid() });
  c.advance(10);
  const now = reapRuns(nextBoot(old));
  assert.deepEqual(
    now.map((x) => [x.id, x.status, x.outcome]),
    [[r.id, "failed", "orphaned"]],
  );
});

test("reapRuns: 주인 pid 가 비어 있는(null) 다른 실행의 run 은 주인이 없는 것으로 보고 거둔다", () => {
  const c = clock();
  const old = orgApp({ now: c.now });
  const r = startRun(old, { kind: "routine", leaseSec: 60 });
  touchRun(old, r.id, { pid: null });
  c.advance(61);
  assert.deepEqual(
    reapRuns(nextBoot(old)).map((x) => x.id),
    [r.id],
  );
});

test("reapRuns: 다른 실행의 run 이 지금 이 프로세스 pid 를 가리키면(pid 재사용) 살아 있어도 주인으로 보지 않고 거둔다", () => {
  const c = clock();
  const old = orgApp({ now: c.now });
  const r = startRun(old, { kind: "manual", leaseSec: 60 });
  assert.equal(r.pid, process.pid);
  c.advance(61);
  assert.deepEqual(
    reapRuns(nextBoot(old)).map((x) => x.id),
    [r.id],
  );
});

test("reapRuns: 끝난 run 은 다시 거두지 않고, 거둔 run 은 늦게 온 성공 보고로 바뀌지 않는다", () => {
  const c = clock();
  const app = orgApp({ now: c.now });
  const done = startRun(app, { kind: "watch", leaseSec: 60 });
  endRun(app, done.id, { status: "succeeded", outcome: "ok" });
  const lost = startRun(app, { kind: "watch", leaseSec: 60 });
  c.advance(61);
  assert.deepEqual(
    reapRuns(app).map((x) => x.id),
    [lost.id],
  );
  assert.equal(getRun(app, done.id).status, "succeeded");
  assert.equal(endRun(app, lost.id, { status: "succeeded", outcome: "ok", summary: "늦은 성공" }), false);
  const now = getRun(app, lost.id);
  assert.equal(now.status, "failed");
  assert.equal(now.outcome, "lease-expired");
});

test("pidAlive: 이 프로세스·살아 있는 자식은 true, 끝난 자식·null·0·음수·소수는 false", () => {
  assert.equal(pidAlive(process.pid), true);
  assert.equal(pidAlive(livePid()), true);
  assert.equal(pidAlive(deadPid()), false);
  for (const p of [null, 0, -1, 1.5, Number.NaN]) assert.equal(pidAlive(p), false, String(p));
});

// ── 목록 ───────────────────────────────────────────────

test("listRuns: 최근 시작한 것부터, 프로젝트·에이전트·상태로 거르고 한도를 1~1000 으로 자른다", () => {
  const c = clock();
  const app = orgApp({ now: c.now });
  const ids: string[] = [];
  for (const [projectId, agentId] of [
    ["prj-a", "agt-1"],
    ["prj-a", "agt-2"],
    ["prj-b", "agt-1"],
  ] as const) {
    ids.push(startRun(app, { kind: "watch", projectId, agentId }).id);
    c.advance(1);
  }
  endRun(app, ids[0] ?? "", { status: "succeeded", outcome: "ok" });
  assert.deepEqual(
    listRuns(app).map((r) => r.id),
    [...ids].reverse(),
  );
  assert.deepEqual(
    listRuns(app, { projectId: "prj-a" }).map((r) => r.id),
    [ids[1], ids[0]],
  );
  assert.deepEqual(
    listRuns(app, { agentId: "agt-1" }).map((r) => r.id),
    [ids[2], ids[0]],
  );
  assert.deepEqual(
    listRuns(app, { status: "running", projectId: "prj-a" }).map((r) => r.id),
    [ids[1]],
  );
  assert.deepEqual(listRuns(app, { projectId: "prj-a' OR '1'='1" }), []);
  assert.equal(listRuns(app, { limit: 1 }).length, 1);
  assert.equal(listRuns(app, { limit: 0 }).length, 1);
  assert.equal(listRuns(app, { limit: 99_999 }).length, 3);
});
