import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import test, { after } from "node:test";
import { saveBrain } from "../../src/brains/index.ts";
import { createBudget } from "../../src/budget/budget.ts";
import { openDb } from "../../src/core/db.ts";
import { runTickTasks } from "../../src/core/hooks.ts";
import { startDaemon, type Daemon } from "../../src/daemon/daemon.ts";
import { beginDelegate, type Started } from "../../src/delegate/index.ts";
import { createChannel, updateChannel } from "../../src/gateway/store.ts";
import { enqueueDigest } from "../../src/gateway/store.ts";
import { setGatewaySending } from "../../src/gateway/deliver.ts";
import { getNotification, notify } from "../../src/notify/notify.ts";
import { createAgent } from "../../src/org/agents.ts";
import { addPerson, addRepo, createProject } from "../../src/org/projects.ts";
import { getRun } from "../../src/org/runs.ts";
import { createWork } from "../../src/org/work.ts";
import { addTracker, syncTracker } from "../../src/tracker/tracker.ts";
import { childEnv } from "../../src/runner/secrets.ts";
import { git } from "../../src/runner/git.ts";
import { normalizePath } from "../../src/runner/repos.ts";
import { cleanupAll, initRepo, projectFiles, tapScript, tmp } from "../runner/helpers.ts";
import { closeMocks, json, mockServer } from "../gateway/helpers.ts";

after(async () => { await closeMocks(); cleanupAll(); });
const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
function deferred() { let resolve!: () => void; const promise = new Promise<void>((r) => { resolve = r; }); return { promise, resolve }; }
async function until(pred: () => boolean, ms = 15_000) {
  const end = Date.now() + ms;
  while (!pred()) { if (Date.now() >= end) throw new Error("재현 조건 대기 초과"); await delay(10); }
}

async function delegateWorld(d: Daemon) {
  createBudget(d.app, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
  const { dir } = initRepo(projectFiles(tapScript({ pass: 3 }), undefined, { "README.md": "# fixture\n" }));
  const project = addRepo(d.app, { repoDir: dir, actor: "test" });
  const owner = addPerson(d.app, { name: "owner" }, "test");
  saveBrain(d.app, { name: "r2-slow", kind: "fake", permission: "workspace-write", timeoutSec: 10, inactivitySec: 10, options: { scenario: "slow", delayMs: 6500 } }, "test");
  const agent = createAgent(d.app, { name: "r2-agent", projectId: project.id, role: "lead", brain: "r2-slow" }, "test");
  const work = createWork(d.app, { projectId: project.id, title: "종료 시험", assigneeAgentId: agent.id }, `person:${owner.id}`);
  const started = (await beginDelegate(d.app, { workItemId: work.id, actor: `person:${owner.id}`, trigger: "human" }));
  return { work, started };
}

test("r1 재현: 트래커 응답 보류 중 종료해도 DB 끝 기록을 기다리고 닫힌 DB 접근은 없다", async (t) => {
  const release = deferred();
  const receiver = await mockServer(async (_hit, res) => { await release.promise; json(res, 200, []); });
  const d = await startDaemon({ home: tmp("orbit-r2-tracker-"), port: 0, env: {}, log: () => {} });
  let closed = false;
  let lateDb = 0;
  const prepare = d.app.db.prepare.bind(d.app.db);
  const exec = d.app.db.exec.bind(d.app.db);
  const close = d.app.db.close.bind(d.app.db);
  t.mock.method(d.app.db, "prepare", (sql: string) => { if (closed) lateDb++; return prepare(sql); });
  t.mock.method(d.app.db, "exec", (sql: string) => { if (closed) lateDb++; return exec(sql); });
  t.mock.method(d.app.db, "close", () => { closed = true; close(); });
  // 실제 로컬 HTTP를 쓰되 abort의 끝 처리를 늦춰, 추적이 빠진 사본도 결정적으로 잡는다.
  const fetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: Parameters<typeof fetch>[0], opts: Parameters<typeof fetch>[1]) => {
    try { return await fetch(input, opts); }
    finally { if (opts?.signal?.aborted) await release.promise; }
  });
  try {
    const project = createProject(d.app, { name: "트래커" }, "test");
    const tracker = addTracker(d.app, { projectId: project.id, kind: "gitlab", baseUrl: receiver.url, projectPath: "local/repo" }, "test");
    await runTickTasks(d.app, d.app.now());
    await until(() => receiver.hits.length > 0);
    let stopped = false;
    const stopping = d.stop("시험").then(() => { stopped = true; });
    await delay(30);
    const stoppedEarly = stopped;
    release.resolve();
    await stopping;
    await delay(50);
    t.diagnostic(`tracker stoppedEarly=${stoppedEarly} lateDb=${lateDb}`);
    assert.equal(stoppedEarly, false, "트래커 끝 처리를 기다리지 않았다");
    assert.equal(lateDb, 0, "DB 종료 뒤 트래커가 저장을 시도했다");
    const db = openDb(d.app.home);
    try {
      const row = db.prepare("SELECT last_attempt_at, last_result FROM trackers WHERE id = ?").get(tracker.id)!;
      assert.equal(typeof row.last_attempt_at, "string");
      assert.equal(JSON.parse(String(row.last_result)).status, "failed");
    } finally { db.close(); }
    await assert.rejects(syncTracker(d.app, tracker.id, "test"), /종료 중/);
  } finally {
    release.resolve();
    await d.stop("정리");
    await delay(50);
    await receiver.close();
  }
});

test("r1 재현: 6.5초짜리 위임은 종료 신호로 DB의 run·일감·checkout까지 마감한다", async (t) => {
  const d = await startDaemon({ home: tmp("orbit-r2-delegate-"), port: 0, env: { ORBIT_DEV: "1" }, log: () => {} });
  let first: Started | undefined;
  try {
    const w = (await delegateWorld(d));
    first = w.started;
    assert.equal(first.status, "running");
    await until(() => getRun(d.app, first!.runId).refs.stage === "brain");
    await delay(30);
    await d.stop("시험");
    const db = openDb(d.app.home);
    try {
      const run = db.prepare("SELECT status FROM runs WHERE id = ?").get(first.runId)!;
      const work = db.prepare("SELECT status, checkout_run_id FROM work_items WHERE id = ?").get(w.work.id)!;
      t.diagnostic(`delegate storedRun=${run.status} work=${work.status} checkout=${work.checkout_run_id !== null}`);
      assert.equal(run.status, "cancelled");
      assert.deepEqual({ ...work }, { status: "todo", checkout_run_id: null });
      assert.equal((await first.done).status, run.status, "반환값과 저장 상태가 다르다");
    } finally { db.close(); }
  } finally {
    await d.stop("정리");
    await first?.done;
  }
});

test("r1 재현: Slack 429 Retry-After 6초 중 종료하면 두 번째 POST는 없고 sent로 남지 않는다", async (t) => {
  const receiver = await mockServer((_hit, res) => {
    if (receiver.hits.length === 1) res.writeHead(429, { "retry-after": "6" }).end("rate_limited");
    else res.writeHead(200).end("ok");
  });
  const d = await startDaemon({ home: tmp("orbit-r2-retry-"), port: 0, env: { ORBIT_R2_SLACK_URL: receiver.url }, log: () => {} });
  try {
    const owner = addPerson(d.app, { name: "owner" }, "test");
    const actor = `person:${owner.id}`;
    const ch = createChannel(d.app, { kind: "slack", name: "종료 시험", config: {}, secretEnv: "ORBIT_R2_SLACK_URL" }, actor);
    updateChannel(d.app, ch.id, { enabled: true }, actor);
    const n = notify(d.app, { kind: "test.retry", title: "429" }).notification;
    await until(() => receiver.hits.length > 0);
    await delay(40);
    const firstAt = Date.now();
    await d.stop("시험");
    await delay(Math.max(0, firstAt + 6200 - Date.now()));
    t.diagnostic(`Slack postsAfterStop=${receiver.hits.length}`);
    assert.equal(receiver.hits.length, 1, "종료 뒤 재시도 POST가 나갔다");
    const db = openDb(d.app.home);
    try { assert.equal(db.prepare("SELECT status FROM notification_deliveries WHERE notification_id = ? AND channel = ?").get(n.id, ch.id), undefined, "미배송은 다음 기동에서 다시 가져갈 수 있어야 한다"); }
    finally { db.close(); }
    const next = await startDaemon({ home: d.app.home, port: 0, env: { ORBIT_R2_SLACK_URL: receiver.url }, log: () => {} });
    try {
      await runTickTasks(next.app, next.app.now());
      await until(() => getNotification(next.app, n.id).deliveries.some((x) => x.channel === ch.id && x.status === "sent"));
      assert.equal(receiver.hits.length, 2, "재기동 뒤에만 미배송을 한 번 다시 보낸다");
    } finally { await next.stop("정리"); }
  } finally { await d.stop("정리"); await receiver.close(); }
});

test("상한 초과: 신호를 무시한 위임은 같은 home 재기동 때 orphaned·todo·checkout 해제·작업공간 정리", async () => {
  const home = tmp("orbit-r2-recovery-");
  const fixture = fileURLToPath(new URL("./fixtures/shutdown-stubborn.ts", import.meta.url));
  const output = await new Promise<string>((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", fixture, home], { cwd: fileURLToPath(new URL("../../", import.meta.url)), env: childEnv(process.env), windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (x: Buffer) => { out += x.toString(); });
    child.stderr.on("data", (x: Buffer) => { err += x.toString(); });
    const watchdog = setTimeout(() => { child.kill(); reject(new Error("종료 fixture 시간 초과")); }, 25_000);
    child.on("error", (e) => { clearTimeout(watchdog); reject(e); });
    child.on("close", (code) => { clearTimeout(watchdog); code === 0 ? resolve(out) : reject(new Error(`fixture ${code}: ${err}`)); });
  });
  const saved = JSON.parse(output.trim()) as { runId: string; workId: string; worktree: string; status: string };
  assert.equal(saved.status, "running", "시험 전제: 상한에서 아직 끝나지 않은 위임");
  assert.equal(existsSync(saved.worktree), true);
  const before = openDb(home);
  try {
    assert.equal(before.prepare("SELECT status FROM runs WHERE id = ?").get(saved.runId)?.status, "running");
    const work = before.prepare("SELECT status, checkout_run_id FROM work_items WHERE id = ?").get(saved.workId)!;
    assert.deepEqual({ ...work }, { status: "in_progress", checkout_run_id: saved.runId });
  } finally { before.close(); }
  const d = await startDaemon({ home, port: 0, env: {}, log: () => {} });
  try {
    const run = getRun(d.app, saved.runId);
    assert.equal(run.status, "failed");
    assert.equal(run.outcome, "orphaned");
    const work = d.app.db.prepare("SELECT status, checkout_run_id FROM work_items WHERE id = ?").get(saved.workId)!;
    assert.deepEqual({ ...work }, { status: "todo", checkout_run_id: null });
    const target = normalizePath(saved.worktree);
    const registrations = () => git(home + "/fixture-repo", ["worktree", "list", "--porcelain"]).split(/\r?\n/)
      .filter((line) => line.startsWith("worktree ") && normalizePath(line.slice(9)) === target).length;
    await runTickTasks(d.app, d.app.now());
    assert.equal(existsSync(saved.worktree), process.platform !== "win32");
    assert.equal(registrations(), process.platform === "win32" ? 0 : 1);
    const audits = () => d.app.db.prepare("SELECT detail FROM audit WHERE action = 'delegate.cleanup' AND subject = ?").all(saved.runId)
      .map((row) => JSON.parse(String(row.detail)) as { removed: boolean; why: string });
    assert.equal(audits().length, 1);
    assert.equal(audits()[0]!.removed, process.platform === "win32");
    if (process.platform !== "win32") assert.match(audits()[0]!.why, /확인할 길이 없어 지우지 않는다/);
    const beforeAudit = audits();
    await runTickTasks(d.app, d.app.now());
    assert.deepEqual(audits(), beforeAudit, "같은 미확인 작업공간을 거짓 정리 완료로 기록했다");
  } finally { await d.stop("정리"); }
});

test("429 묶음: 종료 중 재시도를 멈추고 묶음 대기열·하루 표식을 되돌려 다음 기동에서 한 번 보낸다", async () => {
  const receiver = await mockServer((_hit, res) => {
    if (receiver.hits.length === 1) res.writeHead(429, { "retry-after": "1" }).end("rate_limited");
    else res.writeHead(200).end("ok");
  });
  const d = await startDaemon({ home: tmp("orbit-r2-digest-"), port: 0, env: { ORBIT_R2_SLACK_URL: receiver.url }, log: () => {} });
  try {
    const owner = addPerson(d.app, { name: "owner" }, "test");
    const actor = `person:${owner.id}`;
    const ch = createChannel(d.app, { kind: "slack", name: "묶음", config: {}, secretEnv: "ORBIT_R2_SLACK_URL" }, actor);
    updateChannel(d.app, ch.id, { enabled: true }, actor);
    setGatewaySending(false);
    const n = notify(d.app, { kind: "test.digest", title: "묶음" }).notification;
    enqueueDigest(d.app, ch.id, n.id);
    setGatewaySending(true);
    await runTickTasks(d.app, d.app.now());
    await until(() => receiver.hits.length > 0);
    await delay(40);
    await d.stop("시험");
    await delay(1200);
    assert.equal(receiver.hits.length, 1);
    const db = openDb(d.app.home);
    try {
      assert.equal(db.prepare("SELECT notification_id FROM channel_digest WHERE channel_id = ?").get(ch.id)?.notification_id, n.id);
      assert.equal(db.prepare("SELECT digest_at FROM attention WHERE channel_id = ?").get(ch.id)?.digest_at, null);
      assert.equal(db.prepare("SELECT status FROM notification_deliveries WHERE notification_id = ? AND channel = ?").get(n.id, ch.id), undefined);
    } finally { db.close(); }
    const next = await startDaemon({ home: d.app.home, port: 0, env: { ORBIT_R2_SLACK_URL: receiver.url }, log: () => {} });
    try {
      await runTickTasks(next.app, next.app.now());
      await until(() => getNotification(next.app, n.id).deliveries.some((x) => x.channel === ch.id && x.status === "sent"));
      assert.equal(receiver.hits.length, 2);
    } finally { await next.stop("정리"); }
  } finally { await d.stop("정리"); await receiver.close(); }
});
