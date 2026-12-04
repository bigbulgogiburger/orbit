import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import test, { after, type TestContext } from "node:test";
import { createBudget } from "../../src/budget/budget.ts";
import { run } from "../../src/core/db.ts";
import { addSource, clearSourceSecret, configureSsh, confirmHost, getSource, injectTool, probeSshSource,
  readSource, removeSource, saveSource, scanHost, setSourceSecret, type SshAuth } from "../../src/observe/index.ts";
import { createAgent } from "../../src/org/agents.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { listRuns } from "../../src/org/runs.ts";
import { createMemoryVault } from "../../src/vault/index.ts";
import { cleanup, memApp } from "../web/helpers.ts";

after(cleanup);

const KEY_A = "AAAAC3NzaC1lZDI1NTE5AAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const KEY_B = KEY_A.slice(0, -3) + "BAA";
const fingerprint = (key: string) => "SHA256:" + createHash("sha256").update(Buffer.from(key, "base64")).digest("base64").replace(/=+$/, "");
const fixtureKey = (name: string) => `-----BEGIN OPENSSH PRIVATE KEY-----\n${Buffer.from(name).toString("base64")}\n-----END OPENSSH PRIVATE KEY-----\n`;
const metrics = { enabled: false, cpuPercent: 90, memoryPercent: 90, diskPercent: 90, durationMinutes: 5 };

async function world(t: TestContext, auth: SshAuth = { kind: "agent" }, staged = false) {
  const vault = createMemoryVault();
  const app = memApp({ vault });
  const owner = addPerson(app, { name: "owner" }, "test");
  const project = createProject(app, { name: "fixture" }, "test");
  const agent = createAgent(app, { name: "monitor", role: "ops", projectId: project.id }, "test");
  createBudget(app, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
  let port = 22;
  if (staged) {
    const tcp = createServer(socket => socket.end());
    tcp.listen(0, "127.0.0.1");
    await once(tcp, "listening");
    port = (tcp.address() as { port: number }).port;
    t.after(() => new Promise<void>(resolve => tcp.close(() => resolve())));
  }
  const target = { host: "127.0.0.1", port, user: "operator", auth };
  const input = { projectId: project.id, agentId: agent.id, name: "source", metrics,
    connection: { kind: "ssh", target, log: { kind: "tail", path: "/var/log/app", lines: 5 } } };
  const topics: string[] = [];
  app.bus.on(e => { if (e.topic.startsWith("observe")) topics.push(e.topic); });
  const { id } = await addSource(app, input, owner.id);
  const fake = { key: KEY_A, beforeRead: async () => {}, beforeScan: async () => {} };
  injectTool(app, async (cli, args) => {
    if (cli === "ssh-keyscan") await fake.beforeScan();
    if (cli === "ssh" && args.at(-1)?.startsWith("'tail'")) await fake.beforeRead();
    const stdout = cli === "ssh-keyscan" ? `fixture ssh-ed25519 ${fake.key}\n` : "INFO fixture\n";
    return { started: true, exitCode: 0, stdout, stderr: "", timedOut: false, truncated: false, bytes: Buffer.from(stdout) };
  });
  return { app, id, owner, vault, target, topics, fake, source: () => getSource(app, id),
    configure: (patch: Record<string, unknown>) => configureSsh(app, id, patch, owner.id),
    scan: (expected?: string) => scanHost(app, id, owner.id, expected),
    confirm: (key: string) => confirmHost(app, id, fingerprint(key), owner.id),
    probe: (read: boolean, expected?: string) => probeSshSource(app, id, owner.id, { read, ...(expected && { expectedFingerprint: expected }) }),
    lastRun: () => listRuns(app, { limit: 1 })[0]!,
  };
}

test("D1 소스 추가와 삭제는 observe.connection 신호를 내고 새 세대는 0이다", async t => {
  const w = await world(t);
  assert.equal(w.source().connGen, 0);
  assert.deepEqual(w.topics, ["observe", "observe.connection"]);
  w.topics.length = 0;
  await removeSource(w.app, w.id, w.owner.id);
  assert.deepEqual(w.topics, ["observe", "observe.connection"]);
});

test("D1 configureSsh의 주소·사용자·키 경로·sudo·로그 변경은 각각 +1, 수치만 변경하면 그대로", async t => {
  const w = await world(t);
  const keyA = join(w.app.home, "a.pem"), keyB = join(w.app.home, "b.pem");
  for (const path of [keyA, keyB]) writeFileSync(path, fixtureKey("file fixture"));
  const target = { ...w.target, host: "localhost", auth: { kind: "key-file", path: keyA, passphrase: false } };
  await w.configure({ target: { ...w.target, auth: target.auth } });
  assert.equal(w.source().connGen, 1);
  const edits = [
    { target },
    { target: { ...target, user: "other" } },
    { target: { ...target, user: "other", auth: { ...target.auth, path: keyB } } },
    { sudo: true },
    { log: { kind: "tail", path: "/var/log/other", lines: 5 } },
  ];
  for (const [i, patch] of edits.entries()) {
    w.topics.length = 0;
    assert.equal((await w.configure(patch)).connGen, i + 2);
    assert.deepEqual(w.topics, ["observe", "observe.connection"]);
  }
  w.topics.length = 0;
  assert.equal((await w.configure({ metrics: { ...metrics, cpuPercent: 80 } })).connGen, 6);
  assert.deepEqual(w.topics, ["observe"]);
});

test("D1 scanHost의 대기 지문만 바뀌면 신호만 나고, confirmHost에서 다른 키를 확정하면 +1", async t => {
  const w = await world(t);
  w.topics.length = 0;
  const pending = await w.scan();
  assert.equal(pending.pendingHost?.fingerprint, fingerprint(KEY_A));
  assert.equal(pending.hostKey, null);
  assert.equal(pending.connGen, 0);
  assert.deepEqual(w.topics, ["observe", "observe.connection"]);
  assert.equal(w.confirm(KEY_A).connGen, 1);
  w.fake.key = KEY_B;
  assert.equal((await w.scan()).connGen, 1);
  assert.equal(w.confirm(KEY_B).connGen, 2);
  assert.equal((await w.scan()).connGen, 2);
  assert.equal(w.confirm(KEY_B).connGen, 2);
});

test("D1 붙여 넣은 지문이 scanHost에서 맞으면 다른 키만 +1", async t => {
  const w = await world(t);
  assert.equal((await w.scan(fingerprint(KEY_A))).connGen, 1);
  w.fake.key = KEY_B;
  assert.equal((await w.scan(fingerprint(KEY_B))).connGen, 2);
  assert.equal((await w.scan(fingerprint(KEY_B))).connGen, 2);
});

test("D1 세대 칸 없는 옛 소스에서 saveSource가 연결 변경을 찾아 1을 저장한다", async t => {
  const w = await world(t);
  run(w.app.db, "UPDATE observe_sources SET data = json_remove(data, '$.connGen') WHERE id = ?", w.id);
  const copy = w.source();
  assert.equal(copy.connGen, undefined);
  assert.equal(copy.connection.kind, "ssh");
  copy.connection.target = { ...w.target, host: "localhost" };
  saveSource(w.app, copy);
  assert.equal(w.source().connGen, 1);
});

test("D1 낮은 세대의 사본을 저장하면 저장값보다 1 높아진다", async t => {
  const w = await world(t);
  const stale = w.source();
  await w.configure({ sudo: true });
  await w.configure({ sudo: false });
  assert.equal(w.source().connGen, 2);
  stale.connection = w.source().connection; // 연결은 같아서 사본의 세대만으로 판단한다.
  saveSource(w.app, stale);
  assert.equal(w.source().connGen, 3);
});

test("D1 비밀 저장과 삭제는 금고 쓰기 앞뒤에 각각 +1, 금고 쓰기가 실패해도 같다", async t => {
  const w = await world(t, { kind: "key-content", passphrase: false });
  const setKey = () => setSourceSecret(w.app, w.id, "key", fixtureKey("vault fixture"), w.owner.id);
  const clearKey = () => clearSourceSecret(w.app, w.id, "key", w.owner.id);
  await setKey();
  assert.equal(w.source().connGen, 2);
  assert.equal(w.source().secretWritePending, undefined);
  await clearKey();
  assert.equal(w.source().connGen, 4);
  assert.equal(w.source().secretWritePending, undefined);
  let atSet: number | undefined, atDelete: number | undefined;
  let pendingAtSet: true | undefined, pendingAtDelete: true | undefined;
  t.mock.method(w.vault, "set", async () => {
    ({ connGen: atSet, secretWritePending: pendingAtSet } = w.source());
    throw new Error("fixture");
  });
  t.mock.method(w.vault, "delete", async () => {
    ({ connGen: atDelete, secretWritePending: pendingAtDelete } = w.source());
    throw new Error("fixture");
  });
  await assert.rejects(setKey(), { code: "HOLD" });
  assert.equal(atSet, 5);
  assert.equal(pendingAtSet, true);
  assert.equal(w.source().connGen, 6);
  assert.equal(w.source().secretWritePending, undefined);
  await assert.rejects(clearKey(), { code: "HOLD" });
  assert.equal(atDelete, 7);
  assert.equal(pendingAtDelete, true);
  assert.equal(w.source().connGen, 8);
  assert.equal(w.source().secretWritePending, undefined);
});

test("3차 리뷰 연결 세대와 같은 숫자 암호 문구를 저장할 수 있다", async t => {
  const w = await world(t, { kind: "key-content", passphrase: true });
  const passphrase = "87354264";
  const setPassphrase = () => setSourceSecret(w.app, w.id, "passphrase", passphrase, w.owner.id);
  assert.equal((await setPassphrase()).present, true);
  run(w.app.db, "UPDATE observe_sources SET data = json_set(data, '$.connGen', ?) WHERE id = ?", Number(passphrase), w.id);
  assert.equal((await setPassphrase()).present, true);
  await assert.rejects(setSourceSecret(w.app, w.id, "passphrase", w.source().name, w.owner.id), { code: "BAD_INPUT" });
});

test("오래된 소스 사본을 저장해도 금고 쓰기 표지는 최신 DB 값을 따른다", async t => {
  const w = await world(t);
  const beforeWrite = w.source();
  const connGen = (beforeWrite.connGen ?? 0) + 1;
  const secretWriters = [{ pid: process.pid, startedAt: w.app.now().getTime() - 300_001, connGen }];
  const data = { ...beforeWrite, connGen, secretWritePending: true, secretWriters };
  run(w.app.db, "UPDATE observe_sources SET data = ? WHERE id = ?", JSON.stringify(data), w.id);
  saveSource(w.app, beforeWrite);
  const duringWrite = w.source();
  assert.equal(duringWrite.secretWritePending, true);
  assert.deepEqual(duringWrite.secretWriters, secretWriters);
  await w.configure({});
  assert.equal(w.source().secretWritePending, undefined);
  assert.equal(w.source().secretWriters, undefined);
  saveSource(w.app, duringWrite);
  assert.equal(w.source().secretWritePending, undefined);
  assert.equal(w.source().secretWriters, undefined);
});

test("D1 정기 읽기가 저장될 때 observe 신호만 나간다", async t => {
  const w = await world(t);
  await w.scan(fingerprint(KEY_A));
  w.topics.length = 0;
  const result = await readSource(w.app, w.id, false, "auto");
  assert.equal(result.status, "ok");
  assert.equal(result.connGen, 1);
  assert.ok(w.topics.length > 0);
  assert.deepEqual([...new Set(w.topics)], ["observe"]);
});

for (const read of [true, false]) {
  test(`D1 단계 확인 read: ${read} 성공의 실행 근거`, async t => {
    const w = await world(t, undefined, true);
    await w.scan(fingerprint(KEY_A));
    const { steps } = await w.probe(read);
    assert.equal(steps[4]?.state, read ? "ok" : "skipped");
    const { status, refs } = w.lastRun();
    assert.equal(status, "succeeded");
    assert.deepEqual(refs, { observe: true, operation: "probe", sourceId: w.id, trigger: "human", connection: "ssh", connGen: 1,
      ...(read ? { probeRead: true } : {}) });
  });
}

test("D1 단계 확인에서 직접 지문을 확정하면 확정 뒤 세대로 기록한다", async t => {
  const w = await world(t, undefined, true);
  assert.equal((await w.probe(true, fingerprint(KEY_A))).steps[4]?.state, "ok");
  assert.equal(w.source().connGen, 1);
  assert.equal(w.lastRun().status, "succeeded");
  assert.deepEqual([w.lastRun().refs.connGen, w.lastRun().refs.probeRead], [1, true]);
});

test("D1 단계 없는 확인도 읽기 성공에 현재 세대를 기록한다", async t => {
  const w = await world(t);
  await w.scan(fingerprint(KEY_A));
  assert.equal((await readSource(w.app, w.id, true)).status, "ok");
  assert.deepEqual([w.lastRun().refs.connGen, w.lastRun().refs.probeRead], [1, true]);
});

test("단계 확인이 읽기에 성공해도 금고 쓰기 표지가 남아 있으면 probeRead가 없다", async t => {
  const w = await world(t, undefined, true);
  await w.scan(fingerprint(KEY_A));
  const source = w.source();
  const connGen = (source.connGen ?? 0) + 1;
  const secretWriters = [{ pid: process.pid, startedAt: w.app.now().getTime(), connGen }];
  const data = { ...source, connGen, secretWritePending: true, secretWriters };
  run(w.app.db, "UPDATE observe_sources SET data = ? WHERE id = ?", JSON.stringify(data), w.id);
  assert.equal((await w.probe(true)).steps[4]?.state, "ok");
  const { status, refs } = w.lastRun();
  assert.equal(status, "succeeded");
  assert.equal(Object.hasOwn(refs, "probeRead"), false);
  assert.equal(w.source().secretWritePending, true);
  assert.deepEqual(w.source().secretWriters, secretWriters);
});

for (const changedAt of ["scan", "read"] as const) {
  test(`D1 단계 확인의 ${changedAt} 중간에 키를 바꾸면 성공해도 probeRead가 없다`, async t => {
    const w = await world(t, { kind: "key-content", passphrase: false }, true);
    const setKey = (name: string) => setSourceSecret(w.app, w.id, "key", fixtureKey(name), w.owner.id);
    await setKey("initial fixture");
    if (changedAt === "read") await w.scan(fingerprint(KEY_A));
    w.fake[changedAt === "scan" ? "beforeScan" : "beforeRead"] = async () => { await setKey("replacement fixture"); };
    assert.equal((await w.probe(true, fingerprint(KEY_A))).steps[4]?.state, "ok");
    assert.equal(w.source().connGen, 5);
    const { refs, status } = w.lastRun();
    assert.equal(status, "succeeded");
    assert.equal(refs.connGen, changedAt === "scan" ? 2 : 3);
    assert.equal(Object.hasOwn(refs, "probeRead"), false);
  });
}
