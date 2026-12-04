import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import test, { after } from "node:test";
import { issueApproval, receiveApproval } from "../../src/approvals/approvals.ts";
import { createBudget } from "../../src/budget/budget.ts";
import { run, tx } from "../../src/core/db.ts";
import { proposeDelegateStart } from "../../src/delegate/start-card.ts";
import { addSource, clearSourceSecret, configureSsh, confirmHost, getSource, injectTool, readSource, removeSource, scanHost,
  setSourceSecret, type Source, type SshAuth } from "../../src/observe/index.ts";
import { createAgent } from "../../src/org/agents.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { endRun, listRuns, startRun, type Run, type RunRefs } from "../../src/org/runs.ts";
import { createMemoryVault } from "../../src/vault/index.ts";
import { attention } from "../../src/web/attention.ts";
import { cleanup as cleanupDelegate, world as delegateWorld } from "../delegate/helpers.ts";
import { tmp } from "../runner/helpers.ts";
import { cleanup, clock, diskApp, memApp } from "./helpers.ts";

after(cleanup);
after(cleanupDelegate);

const KEY_A = "AAAAC3NzaC1lZDI1NTE5AAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const KEY_B = KEY_A.slice(0, -3) + "BAA";
const fingerprint = (key: string) => "SHA256:" + createHash("sha256").update(Buffer.from(key, "base64")).digest("base64").replace(/=+$/, "");

async function world(auth: SshAuth = { kind: "agent" }, sharedApp?: ReturnType<typeof diskApp>) {
  const time = clock(new Date("2026-12-04T00:00:00Z"));
  const vault = createMemoryVault();
  const app = sharedApp ?? memApp({ now: time.now, vault });
  app.now = time.now;
  app.vault = vault;
  const owner = addPerson(app, { name: "owner" }, "test");
  const project = createProject(app, { name: "fixture" }, "test");
  const agent = createAgent(app, { name: "monitor", role: "ops", projectId: project.id }, "test");
  createBudget(app, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
  const target = { host: "127.0.0.1", port: 22, user: "operator", auth };
  const { id } = await addSource(app, { name: "source", projectId: project.id, agentId: agent.id,
    metrics: { enabled: false, cpuPercent: 90, memoryPercent: 90, diskPercent: 90, durationMinutes: 5 },
    connection: { kind: "ssh", target, log: { kind: "tail", path: "/var/log/app", lines: 5 } } }, owner.id);
  let hostKey = KEY_A;
  injectTool(app, async cli => {
    const stdout = cli === "ssh-keyscan" ? `fixture ssh-ed25519 ${hostKey}\n` : "INFO fixture\n";
    return { started: true, exitCode: 0, stdout, stderr: "", timedOut: false, truncated: false, bytes: Buffer.from(stdout) };
  });
  await scanHost(app, id, owner.id, fingerprint(KEY_A));
  const refs: RunRefs = { observe: true, sourceId: id, connection: "ssh", operation: "probe", trigger: "human" };
  const record = (status: "succeeded" | "failed", extra: RunRefs, gap = 1000) => {
    time.advance(gap);
    const r = startRun(app, { projectId: project.id, agentId: agent.id, kind: extra.trigger === "auto" ? "routine" : "manual", refs: { ...refs, ...extra } });
    time.advance(1000);
    endRun(app, r.id, { status, outcome: status === "failed" ? "unreadable" : "observe-probed" });
    return r.id;
  };
  return { app, id, owner,
    fail: (extra: RunRefs = {}) => record("failed", extra),
    success: (extra: RunRefs = {}, gap?: number) => record("succeeded", { connGen: getSource(app, id).connGen ?? 0, probeRead: true, ...extra }, gap),
    alerts: async () => (await attention(app, owner)).items.filter(i => i.kind === "alert" && i.run !== undefined),
    move: () => configureSsh(app, id, { target: { ...target, host: "localhost" } }, owner.id),
    changeKey: () => setSourceSecret(app, id, "key", "-----BEGIN OPENSSH PRIVATE KEY-----\nZml4dHVyZQ==\n-----END OPENSSH PRIVATE KEY-----\n", owner.id),
    newHost: async (confirm: boolean) => {
      hostKey = KEY_B;
      await scanHost(app, id, owner.id);
      if (confirm) confirmHost(app, id, fingerprint(KEY_B), owner.id);
    },
    read: (trigger: "auto" | "human", probe = false) => { time.advance(1000); return readSource(app, id, probe, trigger); },
  };
}

test("D2 같은 세대의 실패 뒤 읽기까지 성공하면 경보 0건", async () => {
  const w = await world();
  w.fail();
  assert.equal((await w.alerts()).length, 1);
  w.success();
  assert.equal((await w.alerts()).length, 0);
});

for (const change of ["로그 속성 순서", "sudo 기본값 생략"] as const) {
  test(`3차 리뷰 ${change} 차이만 있으면 세대가 유지되고 경보 0건`, async () => {
    const w = await world();
    w.fail(); w.success();
    assert.equal((await w.alerts()).length, 0);
    const gen = getSource(w.app, w.id).connGen;
    if (change === "로그 속성 순서") {
      await configureSsh(w.app, w.id, { log: { lines: 5, path: "/var/log/app", kind: "tail" } }, w.owner.id);
    } else {
      run(w.app.db, "UPDATE observe_sources SET data = json_remove(data, '$.connection.sudo') WHERE id = ?", w.id);
      assert.equal((await w.read("human", true)).status, "ok");
    }
    assert.equal((await w.alerts()).length, 0);
    assert.equal(getSource(w.app, w.id).connGen, gen);
  });
}

test("D2 성공 시작이 실패 종료보다 이르면 경보 1건", async () => {
  const w = await world();
  w.success(); w.fail();
  assert.equal((await w.alerts()).length, 1);
});

test("D2 성공 시작이 실패 종료와 같으면 경보 1건", async () => {
  const w = await world();
  w.fail(); w.success({}, 0);
  assert.equal((await w.alerts()).length, 1);
});

const edits: [string, (w: Awaited<ReturnType<typeof world>>) => Promise<unknown>, SshAuth?][] = [
  ["configureSsh 대상 변경", w => w.move()],
  ["setSourceSecret 키 교체", w => w.changeKey(), { kind: "key-content", passphrase: false }],
  ["새 지문 confirmHost", w => w.newHost(true)],
  ["scanHost로 대기 지문 수신", w => w.newHost(false)],
  ["소스 삭제", w => removeSource(w.app, w.id, w.owner.id)],
];
for (const [name, edit, auth] of edits) {
  test(`D2 실패·성공 뒤 ${name} 시 경보 1건`, async () => {
    const w = await world(auth);
    w.fail(); w.success();
    assert.equal((await w.alerts()).length, 0);
    await edit(w);
    assert.equal((await w.alerts()).length, 1);
  });
}

test("D2 read: false 성공 뒤에도 경보 1건", async () => {
  const w = await world();
  w.fail(); w.success({ probeRead: undefined });
  assert.equal((await w.alerts()).length, 1);
});

for (const trigger of ["auto", "human"] as const) {
  test(`D2 ${trigger === "auto" ? "정기 읽기" : "지금 읽기"} 성공 뒤에도 경보 1건`, async () => {
    const w = await world();
    w.fail();
    assert.equal((await w.read(trigger)).status, "ok");
    assert.equal(listRuns(w.app, { limit: 1 })[0]?.status, "succeeded");
    assert.equal((await w.alerts()).length, 1);
  });
}

test("D2 정기 읽기 실패 뒤 읽기까지 연결 확인에 성공해도 경보 1건", async () => {
  const w = await world();
  w.fail({ operation: "read", trigger: "auto" });
  assert.equal((await w.read("human", true)).status, "ok");
  assert.equal((await w.alerts()).length, 1);
});

test("D2 실패 뒤 키를 바꾸고 새 세대에서 성공하면 경보 0건", async () => {
  const w = await world({ kind: "key-content", passphrase: false });
  w.fail();
  await w.changeKey();
  assert.equal((await w.alerts()).length, 1);
  assert.equal((await w.read("human", true)).status, "ok");
  assert.equal((await w.alerts()).length, 0);
});

test("다른 앱이 키 교체 중 옛 키로 연결 확인에 성공해도 교체 도중과 완료 뒤 경보 1건", async () => {
  const home = tmp("orbit-518-shared-db-");
  const w = await world({ kind: "key-content", passphrase: false }, diskApp(home));
  const cli = diskApp(home);
  assert.notEqual(cli.db, w.app.db);
  cli.now = w.app.now;
  const vault = w.app.vault;
  const fixtureKey = (name: string) => `-----BEGIN OPENSSH PRIVATE KEY-----\n${Buffer.from(name).toString("base64")}\n-----END OPENSSH PRIVATE KEY-----\n`;
  const oldKey = fixtureKey("old fixture");
  const newKey = fixtureKey("new fixture");
  cli.vault = vault;
  await setSourceSecret(cli, w.id, "key", oldKey, w.owner.id);
  w.fail();
  assert.equal((await w.alerts()).length, 1);

  const oldKeyReads: boolean[] = [];
  w.app.vault = { ...vault, get: async ref => {
    const key = await vault.get(ref);
    oldKeyReads.push(key === oldKey);
    return key;
  } };
  let probe: Run | undefined;
  let alertsDuring: number | undefined;
  let pendingDuring: true | undefined;
  let writersDuring: Source["secretWriters"];
  const before = getSource(w.app, w.id).connGen ?? 0;
  const writeStartedAt = cli.now().getTime();
  cli.vault = { ...vault, set: async (ref, value) => {
    await w.read("human", true);
    probe = listRuns(w.app, { limit: 1 })[0];
    await vault.set(ref, value);
    alertsDuring = (await w.alerts()).length;
    ({ secretWritePending: pendingDuring, secretWriters: writersDuring } = getSource(w.app, w.id));
  } };
  await setSourceSecret(cli, w.id, "key", newKey, w.owner.id);
  assert.ok(oldKeyReads.includes(true));
  assert.equal(probe?.status, "succeeded");
  assert.equal(probe.refs.connGen, before + 1);
  assert.equal(alertsDuring, 1);
  assert.equal(pendingDuring, true);
  assert.deepEqual(writersDuring, [{ pid: process.pid, startedAt: writeStartedAt, connGen: before + 1 }]);
  assert.equal(Object.hasOwn(probe.refs, "probeRead"), false);
  assert.equal((await w.alerts()).length, 1);
  assert.equal(getSource(w.app, w.id).connGen, before + 2);
  assert.equal(getSource(w.app, w.id).secretWritePending, undefined);
});

for (const recover of ["configureSsh", "setSourceSecret"] as const) {
  test(`금고 쓰기 표지가 만료되면 경보 1건이고 ${recover} 뒤 새 확인을 기다린다`, async () => {
    const w = await world({ kind: "key-content", passphrase: false });
    w.fail();
    // 첫 세대 증가만 커밋되고 finally가 실행되지 않은 상태에 당시 성공 기록을 남긴다.
    const source = getSource(w.app, w.id);
    const connGen = (source.connGen ?? 0) + 1;
    const secretWriters = [{ pid: process.pid, startedAt: w.app.now().getTime() - 300_001, connGen }];
    const data = { ...source, connGen, secretWritePending: true, secretWriters };
    run(w.app.db, "UPDATE observe_sources SET data = ? WHERE id = ?", JSON.stringify(data), w.id);
    w.success();
    assert.equal((await w.alerts()).length, 1);
    if (recover === "configureSsh") await configureSsh(w.app, w.id, {}, w.owner.id);
    else await w.changeKey();
    assert.equal(getSource(w.app, w.id).secretWritePending, undefined);
    assert.equal(getSource(w.app, w.id).secretWriters, undefined);
    assert.equal((await w.alerts()).length, 1);
    w.success();
    assert.equal((await w.alerts()).length, 0);
  });
}

test("다른 앱의 비밀 삭제와 설정 저장이 끝나도 진행 중인 키 교체 표지는 남는다", async () => {
  const home = tmp("orbit-518-overlapping-writes-");
  const w = await world({ kind: "key-content", passphrase: false }, diskApp(home));
  const cli = diskApp(home);
  cli.now = w.app.now;
  const vault = w.app.vault;
  await w.changeKey();
  let pendingAfterDelete: true | undefined;
  let pendingAfterConfigure: true | undefined;
  cli.vault = { ...vault, set: async (ref, value) => {
    await clearSourceSecret(w.app, w.id, "key", w.owner.id);
    pendingAfterDelete = getSource(w.app, w.id).secretWritePending;
    pendingAfterConfigure = (await configureSsh(w.app, w.id, {}, w.owner.id)).secretWritePending;
    await vault.set(ref, value);
  } };
  const key = "-----BEGIN OPENSSH PRIVATE KEY-----\ncmVwbGFjZW1lbnQ=\n-----END OPENSSH PRIVATE KEY-----\n";
  await setSourceSecret(cli, w.id, "key", key, w.owner.id);
  assert.equal(pendingAfterDelete, true);
  assert.equal(pendingAfterConfigure, true);
  assert.equal(getSource(w.app, w.id).secretWritePending, undefined);
});

test("같은 프로젝트의 무관한 성공 run에서 refs가 깨져도 해소된 경보는 0건", async () => {
  const w = await world();
  w.fail();
  w.success();
  const unrelated = w.success({ sourceId: "other-source", operation: undefined });
  assert.equal((await w.alerts()).length, 0);
  run(w.app.db, "UPDATE runs SET refs = ? WHERE id = ?", "{", unrelated);
  assert.equal((await w.alerts()).length, 0);
});

for (const status of ["종료된 PID", "5분이 지난 PID"] as const) {
  test(`3차 리뷰 ${status}의 금고 쓰기 표지는 연결 확인 한 번으로 복구한다`, async () => {
    const w = await world();
    let pid = process.pid;
    const now = w.app.now().getTime();
    if (status === "종료된 PID") {
      const writer = spawn(process.execPath, ["-e", ""], { stdio: "ignore", windowsHide: true });
      assert.ok(writer.pid);
      pid = writer.pid;
      assert.deepEqual(await once(writer, "exit"), [0, null]);
    }
    w.fail();
    const source = getSource(w.app, w.id);
    const connGen = (source.connGen ?? 0) + 1;
    const startedAt = status === "종료된 PID" ? now : now - 300_001;
    const data = { ...source, connGen, secretWritePending: true, secretWriters: [{ pid, startedAt, connGen }] };
    run(w.app.db, "UPDATE observe_sources SET data = ? WHERE id = ?", JSON.stringify(data), w.id);
    w.success();
    assert.equal((await w.alerts()).length, 1);
    assert.equal((await w.read("human", true)).status, "ok");
    assert.equal((await w.alerts()).length, 0);
    const updated = getSource(w.app, w.id);
    assert.equal(updated.connGen, connGen + 1);
    assert.equal(updated.secretWritePending, undefined);
    const proof = listRuns(w.app, { limit: 1 })[0];
    assert.equal(proof?.refs.probeRead, true);
    assert.equal(proof.refs.connGen, connGen + 1);
  });
}

test("3차 리뷰 소스 100개와 실행 이력 14만 건에서도 성공 근거 질의는 프로젝트당 한 번", async t => {
  const w = await world();
  const source = getSource(w.app, w.id);
  const otherProject = createProject(w.app, { name: "other fixture" }, "test");
  const now = w.app.now().toISOString();
  tx(w.app.db, () => {
    run(w.app.db, `WITH RECURSIVE n(i) AS (VALUES (1) UNION ALL SELECT i + 1 FROM n WHERE i < 143700)
      INSERT INTO runs (id, project_id, kind, status, started_at, ended_at)
      SELECT 'routine-' || i, ?, 'routine', 'succeeded', ?, ? FROM n`, source.projectId, now, now);
    for (let i = 0; i < 100; i++) {
      const id = `fixture-source-${i}`;
      run(w.app.db, "INSERT INTO observe_sources (id, project_id, data) VALUES (?, ?, ?)", id, source.projectId, JSON.stringify({ ...source, id }));
      w.fail({ sourceId: id });
      if (i % 2 === 0) w.success({ sourceId: id });
    }
    const id = "fixture-other-source";
    run(w.app.db, "INSERT INTO observe_sources (id, project_id, data) VALUES (?, ?, ?)", id, otherProject.id,
      JSON.stringify({ ...source, id, projectId: otherProject.id }));
    const failed = w.fail({ sourceId: id });
    const succeeded = w.success({ sourceId: id });
    run(w.app.db, "UPDATE runs SET project_id = ? WHERE id IN (?, ?)", otherProject.id, failed, succeeded);
  });
  const prepare = w.app.db.prepare.bind(w.app.db);
  const reads = t.mock.method(w.app.db, "prepare", (sql: string) => prepare(sql));
  const alerts = await w.alerts();
  assert.deepEqual(alerts.map(item => item.run?.refs.sourceId).sort(),
    Array.from({ length: 50 }, (_, i) => `fixture-source-${2 * i + 1}`).sort());
  const lookups = reads.mock.calls.filter(({ arguments: [sql] }) =>
    sql.includes("kind = 'manual' AND status = 'succeeded'") && sql.includes("json_extract(refs, '$.operation') = 'probe'"));
  assert.equal(lookups.length, 2);
});

for (const refs of [null, 42, []]) {
  test(`D2 refs가 ${JSON.stringify(refs)}인 실패 run도 경보 1건`, async () => {
    const w = await world();
    const id = w.fail();
    w.success();
    run(w.app.db, "UPDATE runs SET refs = ? WHERE id = ?", JSON.stringify(refs), id);
    const alerts = await w.alerts();
    assert.equal(alerts.length, 1);
    assert.deepEqual(alerts[0]?.run?.refs, refs);
  });
}

test("D2 세대 없는 옛 성공 run 뒤에도 경보 1건", async () => {
  const w = await world();
  w.fail(); w.success({ connGen: undefined, probeRead: undefined });
  assert.equal((await w.alerts()).length, 1);
});

test("D2 같은 소스에서 성공 앞의 실패만 빠지고 성공 뒤의 실패는 남는다", async () => {
  const w = await world();
  w.fail(); w.success();
  w.fail({ fixtureCase: "latest" });
  assert.deepEqual((await w.alerts()).map(i => i.run?.refs.fixtureCase), ["latest"]);
});

test("D2 같은 소스가 아니거나 저장 소스를 읽지 못하면 경보를 남긴다", async () => {
  const w = await world();
  w.fail(); w.success({ sourceId: "other-source" });
  assert.equal((await w.alerts()).length, 1);
  w.success();
  run(w.app.db, "UPDATE observe_sources SET data = ? WHERE id = ?", "{", w.id);
  assert.equal((await w.alerts()).length, 1);
});

test("K1 시작 카드의 열린 줄과 답한 줄에서 제목 및 이슈 구간을 함께 가린다", async () => {
  const w = delegateWorld();
  const original = proposeDelegateStart(w.app, { workItemId: w.work.id, actor: "test" }).approval!;
  const prefix = "프로젝트: '";
  const fixture = "A".repeat(20); // 로그인 값 모양만 가진 시험 문자열
  const issue = { start: prefix.length, text: `모니터링: /login?t=${fixture} … …` };
  const shown = "모니터링: /login?t=*** … …";
  const input = { ...original, quiet: true, title: `${prefix}${issue.text}'`, display: { issue } };
  const card = issueApproval(w.app, input);
  const { display: _display, ...legacy } = input;
  const old = issueApproval(w.app, { ...legacy, subjectKey: `${original.subjectKey}-old` });
  const rows = async () => (await attention(w.app, w.owner)).items;
  for (const kind of ["decide", "apply"] as const) {
    const items = await rows();
    const row = items.find(i => i.href === `#/approvals/${card.id}`);
    const oldRow = items.find(i => i.href === `#/approvals/${old.id}`);
    assert.equal(row?.kind, kind);
    assert.equal(row?.title, `${prefix}${shown}'`);
    assert.deepEqual(row?.titleIssue, { start: prefix.length, text: shown });
    assert.equal(oldRow?.kind, kind);
    assert.equal(oldRow?.title, `${prefix}${shown}'`);
    assert.equal(Object.hasOwn(oldRow!, "titleIssue"), false);
    if (kind === "decide") for (const a of [card, old]) {
      receiveApproval(w.app, { id: a.id, answer: "hold", personId: w.owner.id, seenViewHash: a.viewHash, channel: "web", identityVerified: true });
    }
  }
});
