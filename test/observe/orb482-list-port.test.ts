// #482 목록 「연결 시험」(POST /connect · /scan-host)도 붙이기 화면처럼 포트부터 가른다 - 닫힌 포트를 지문 단계 시간 초과로 말하지 않는다.
import assert from "node:assert/strict";
import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import test, { after, type TestContext } from "node:test";
import { createBudget } from "../../src/budget/budget.ts";
import { getSource, injectTool } from "../../src/observe/index.ts";
import { saveSource } from "../../src/observe/store.ts";
import { createAgent } from "../../src/org/agents.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { cleanup, client, login, memApp, serve } from "../web/helpers.ts";

after(cleanup);

type Failure = { error?: { code?: string; message?: string; detail?: { reason?: string; next?: string } } };

/** 127.0.0.1 의 안 쓰는 포트 - 열어 둔 채(말 없는 listener) 또는 열었다 닫아서(닫힌 포트). 바깥 네트워크는 쓰지 않는다. */
async function fixture(t: TestContext, closed: boolean) {
  const app = memApp();
  const owner = addPerson(app, { name: "owner" }, "test");
  const project = createProject(app, { name: "fixture" }, "test");
  const agent = createAgent(app, { name: "monitor", role: "ops", projectId: project.id }, "test");
  createBudget(app, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
  const tcp = createServer(() => {}); // 붙기는 받지만 아무것도 보내지 않는다
  tcp.listen(0, "127.0.0.1");
  await once(tcp, "listening");
  const { port } = tcp.address() as { port: number };
  const sockets = new Set<Socket>();
  const stop = () => new Promise<void>(resolve => { tcp.close(() => resolve()); for (const c of sockets) c.destroy(); });
  let connections = 0;
  tcp.on("connection", c => { connections++; sockets.add(c); c.on("close", () => sockets.delete(c)); });
  if (closed) await stop();
  else t.after(stop);
  const keyPath = join(app.home, "probe.pem");
  await writeFile(keyPath, "-----BEGIN OPENSSH PRIVATE KEY-----\nZml4dHVyZQ==\n-----END OPENSSH PRIVATE KEY-----\n");
  const ws = await serve(app);
  const api = client(ws, await login(app, ws, owner.id));
  const saved = await api.post("/api/observe/sources", { projectId: project.id, agentId: agent.id, name: "server", connection: {
    kind: "ssh", target: { host: "127.0.0.1", user: "operator", port, auth: { kind: "key-file", path: keyPath, passphrase: false } },
    log: { kind: "tail", path: "/var/log/app", lines: 5 },
  } });
  assert.equal(saved.status, 200, saved.text);
  const id = (saved.json as { id: string }).id;
  // Windows ssh-keyscan 은 닫힌 포트에서도 -T 만큼 기다린 뒤 키 없이 끝난다(UAT48 W-16) - 그 모양을 그대로 흉내 낸다.
  const scans: number[] = [];
  // quick: 시간 초과 없이 바로 키 없이 끝남(exit 1 · 출력 없음) - 닫힌 포트에서 ssh-keyscan 이 이렇게 끝나는 판도 있다(리뷰 F1).
  const keyscan = { truncated: false, quick: false, during: () => {} };
  injectTool(app, async (cli, args) => {
    assert.equal(cli, "ssh-keyscan");
    scans.push(Number(args[args.indexOf("-T") + 1]));
    keyscan.during();
    if (keyscan.quick) return { started: true, exitCode: 1, stdout: "", stderr: "", timedOut: false, truncated: false, bytes: Buffer.alloc(0) };
    return { started: true, exitCode: "unknown", stdout: "", stderr: "", timedOut: true, truncated: keyscan.truncated, bytes: Buffer.alloc(0) };
  });
  return { app, api, id, path: `/api/observe/sources/${id}`, scans, keyscan, port, connections: () => connections };
}

test("#482 닫힌 포트는 목록 연결 시험·지문 다시 받기에서 포트 막힘(tcp-failed · connection)으로, 지문 시간 초과가 아니다", async t => {
  const w = await fixture(t, true);
  for (const route of ["/connect", "/scan-host"]) {
    w.scans.length = 0;
    const reply = await w.api.post(w.path + route, route === "/connect" ? { read: false } : {});
    assert.equal(reply.status, 409, reply.text);
    const error = (reply.json as Failure).error;
    assert.equal(error?.code, "HOLD", route);
    assert.equal(error?.detail?.reason, "tcp-failed", route);
    assert.equal(error?.detail?.next, "connection", route);
    assert.match(error?.message ?? "", /SSH 포트에 닿지 않았어요/, route);
    assert.doesNotMatch(reply.text, /hostkey-timeout|시간이 다 됐어요/, route);
    // 포트가 닫힌 걸 알았으면 20초짜리 두 번째 지문 받기를 하지 않는다
    assert.deepEqual(w.scans, [5], route);
    assert.equal(getSource(w.app, w.id).hostKey, null);
    assert.equal(getSource(w.app, w.id).pendingHost, null);
  }
});

test("#482 다시 받지 않는 지문 시간 초과도 포트가 닫혔으면 포트 막힘으로 가른다", async t => {
  const w = await fixture(t, true);
  w.keyscan.truncated = true; // 출력이 잘린 시간 초과는 다시 받지 않는다(canRetry false)
  const reply = await w.api.post(w.path + "/connect", { read: false });
  assert.equal(reply.status, 409, reply.text);
  assert.equal((reply.json as Failure).error?.detail?.reason, "tcp-failed");
  assert.equal((reply.json as Failure).error?.detail?.next, "connection");
  assert.deepEqual(w.scans, [5]);
});

test("#482 포트는 열렸는데 지문을 못 받으면 지금처럼 hostkey-timeout", async t => {
  const w = await fixture(t, false);
  const reply = await w.api.post(w.path + "/connect", { read: false });
  assert.equal(reply.status, 409, reply.text);
  const error = (reply.json as Failure).error;
  assert.equal(error?.detail?.reason, "hostkey-timeout");
  assert.equal(error?.detail?.next, "retry");
  assert.equal(w.scans.length, 2); // 열린 포트면 두 번째 지문 받기까지 간다
  assert.equal(getSource(w.app, w.id).hostKey, null);
});

test("#482 리뷰 F1-2 닫힌 포트에서 ssh-keyscan 이 시간 초과 없이 바로 키 없이 끝나도 포트 막힘(tcp-failed · connection)으로 가른다", async t => {
  const w = await fixture(t, true);
  w.keyscan.quick = true;
  for (const route of ["/connect", "/scan-host"]) {
    w.scans.length = 0;
    const reply = await w.api.post(w.path + route, route === "/connect" ? { read: false } : {});
    assert.equal(reply.status, 409, reply.text);
    const error = (reply.json as Failure).error;
    assert.equal(error?.code, "HOLD", route);
    assert.equal(error?.detail?.reason, "tcp-failed", route);
    assert.equal(error?.detail?.next, "connection", route);
    assert.doesNotMatch(error?.message ?? "", /연결·권한·명령·출력 상한/, route);
    assert.deepEqual(w.scans, [5], route);
    assert.equal(getSource(w.app, w.id).pendingHost, null);
  }
});

test("#482 리뷰 F1-2 포트가 열렸는데 바로 키 없이 끝나면 지금처럼 설정 확인(settings)으로 - 포트 확인은 한 번", async t => {
  const w = await fixture(t, false);
  w.keyscan.quick = true;
  const reply = await w.api.post(w.path + "/connect", { read: false });
  assert.equal(reply.status, 409, reply.text);
  const error = (reply.json as Failure).error;
  assert.equal(error?.detail?.next, "settings");
  assert.match(error?.message ?? "", /연결·권한·명령·출력 상한을 확인하세요/);
  assert.deepEqual(w.scans, [5]);
  assert.equal(w.connections(), 1);
});

test("#482 리뷰 F1-1 지문을 받는 사이 주소(포트)가 바뀌면 옛 주소로 포트를 두드리지 않고 주소 변경 충돌로", async t => {
  for (const mode of ["quick", "truncated", "retry"] as const) {
    const w = await fixture(t, false); // 옛 포트는 열려 있다 - 두드리면 connections 가 는다
    w.keyscan.quick = mode === "quick";
    w.keyscan.truncated = mode === "truncated";
    w.keyscan.during = () => {
      const s = getSource(w.app, w.id);
      if (s.connection.kind !== "ssh" || "alias" in s.connection.target) throw new Error("fixture");
      s.connection.target.port = w.port === 65535 ? 65534 : w.port + 1;
      saveSource(w.app, s);
    };
    const reply = await w.api.post(w.path + "/connect", { read: false });
    assert.equal(reply.status, 409, reply.text);
    const error = (reply.json as Failure).error;
    assert.equal(error?.code, "CONFLICT", `${mode}: ${reply.text}`);
    assert.match(error?.message ?? "", /지문을 받는 동안 서버 주소가 바뀌었어요/, mode);
    assert.equal(w.connections(), 0, `${mode}: 옛 포트로 포트 확인을 했다`);
    assert.deepEqual(w.scans, [5], mode);
    assert.equal(getSource(w.app, w.id).pendingHost, null);
  }
});

test("#482 리뷰 F1 델타 첫 받기 뒤 포트를 확인한 다음 두 번째 받기 중에 주소가 바뀌어도 지금 설정 탓이 아니라 주소 변경 충돌로", async t => {
  for (const second of ["quick", "timeout"] as const) {
    const w = await fixture(t, false); // 열린 포트 - 첫 받기 시간 초과 뒤 포트 확인은 통과하고 두 번째 받기로 간다
    w.keyscan.during = () => {
      if (w.scans.length !== 2) return;
      const s = getSource(w.app, w.id);
      if (s.connection.kind !== "ssh" || "alias" in s.connection.target) throw new Error("fixture");
      s.connection.target.port = w.port === 65535 ? 65534 : w.port + 1;
      saveSource(w.app, s);
      w.keyscan.quick = second === "quick";
    };
    const reply = await w.api.post(w.path + "/connect", { read: false });
    assert.equal(reply.status, 409, reply.text);
    const error = (reply.json as Failure).error;
    assert.equal(error?.code, "CONFLICT", `${second}: ${reply.text}`);
    assert.match(error?.message ?? "", /지문을 받는 동안 서버 주소가 바뀌었어요/, second);
    assert.notEqual(error?.detail?.next, "settings", second);
    assert.deepEqual(w.scans, [5, 20], second);
    assert.equal(w.connections(), 1, `${second}: 포트 확인은 주소가 바뀌기 전 한 번만`);
    assert.equal(getSource(w.app, w.id).pendingHost, null);
  }
});
