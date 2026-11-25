// FIN5: 배포 대상 목록을 읽는 중에 요청한 쪽이 끊기면(브라우저가 60초 한도로 끊거나 화면을 떠남) 남은 대상의 금고를 읽지 않는다.
// 이미 시작한 대상 하나의 읽기(token · username)는 끝나게 둔다. 가짜 금고로 읽기를 세고, 첫 읽기는 시험이 문을 열 때까지 붙잡아 둔다.
import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import type { Socket } from "node:net";
import { after, test } from "node:test";
import type { Target } from "../../src/deploy/types.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { createMemoryVault } from "../../src/vault/index.ts";
import { cleanup, client, login, memApp, serve } from "../web/helpers.ts";

after(cleanup);

async function world() {
  const memory = createMemoryVault();
  const reads: string[] = [];
  let holding = false;
  let release = () => {};
  let seen = () => {};
  const gate = new Promise<void>((done) => { release = done; });
  const firstRead = new Promise<void>((done) => { seen = done; });
  const vault = { ...memory, get: async (ref: string) => {
    reads.push(ref);
    if (holding && reads.length === 1) { seen(); await gate; }
    return memory.get(ref);
  } };
  const app = memApp({ vault });
  const owner = addPerson(app, { name: "owner" }, "test");
  const project = createProject(app, { name: "fixture" }, "test");
  const ws = await serve(app);
  const session = await login(app, ws, owner.id);
  const api = client(ws, session);
  const ids: string[] = [];
  for (const name of ["staging", "canary", "prod"]) {
    const created = await api.post("/api/deploy/targets", { name, projectId: project.id, endpoint: "https://jenkins.example.invalid", job: name, transport: { kind: "https" } });
    assert.equal(created.status, 200, created.text);
    ids.push((created.json as Target).id);
  }
  const path = `/api/deploy/targets?projectId=${project.id}`;
  return { ws, api, session, ids, reads, path, firstRead, release, hold() { holding = true; reads.length = 0; } };
}

const targetOf = (ref: string) => /^deploy\/([^/]+)\//.exec(ref)?.[1];

test("FIN5 끊지 않은 목록 읽기는 대상마다 금고를 두 번(token · username) 읽고 목록을 다 돌려줘요", async () => {
  const w = await world();
  w.reads.length = 0;
  const listed = await w.api.get(w.path);
  assert.equal(listed.status, 200, listed.text);
  assert.deepEqual((listed.json as { targets: { id: string }[] }).targets.map((t) => t.id).sort(), [...w.ids].sort());
  assert.equal(w.reads.length, 6);
  assert.deepEqual([...new Set(w.reads.map(targetOf))].sort(), [...w.ids].sort());
});

test("FIN5 요청한 쪽이 끊기면 남은 대상의 금고 읽기를 시작하지 않아요", async () => {
  const w = await world();
  w.hold();
  // 이 요청이 쓰는 서버 쪽 연결 - 끊김이 서버에 닿은 것을 잠으로 짐작하지 않고 그 연결이 닫히는 것으로 확인한다.
  const accepted = once(w.ws.server, "connection") as Promise<[Socket]>;
  const request = http.request({ host: "127.0.0.1", port: w.ws.port, path: w.path, headers: { cookie: w.session.cookie }, agent: false });
  request.on("error", () => {}); // 시험이 끊는다
  request.end();
  const [socket] = await accepted;
  await w.firstRead; // 첫 대상의 token 읽기가 금고 안에서 기다리는 중
  const closed = once(socket, "close");
  request.destroy();
  await closed;
  w.release();
  await w.ws.close(); // 서버가 그 요청의 처리를 끝낼 때까지 기다린다
  const first = targetOf(w.reads[0]!);
  assert.ok(first && w.ids.includes(first));
  assert.equal(w.reads.length, 2, `읽은 것: ${w.reads.join(", ")}`);
  assert.deepEqual(w.reads.map(targetOf), [first, first], "이미 시작한 대상의 읽기만 끝나요");
});

test("FIN5 같은 대상 줄에서 기다리던 요청이 끊기면 차례가 와도 금고를 읽지 않아요", async () => {
  const w = await world();
  w.hold();
  // 앞 요청(A)이 첫 대상의 금고 읽기를 붙잡고 있다
  const listing = w.api.get(w.path);
  await w.firstRead;
  // 뒤 요청(B)은 같은 대상 줄(serialTarget)에 선다. 'request' 는 서버 처리 함수가 동기로 줄에 선 뒤에 우리 귀에 닿는다.
  const accepted = once(w.ws.server, "connection") as Promise<[Socket]>;
  const entered = once(w.ws.server, "request");
  const request = http.request({ host: "127.0.0.1", port: w.ws.port, path: w.path, headers: { cookie: w.session.cookie }, agent: false });
  request.on("error", () => {});
  request.end();
  const [socket] = await accepted;
  await entered;
  const closed = once(socket, "close");
  request.destroy();
  await closed;
  w.release();
  const a = await listing;
  assert.equal(a.status, 200, a.text);
  assert.equal((a.json as { targets: unknown[] }).targets.length, 3, "끊기지 않은 앞 요청은 목록을 다 받아요");
  await w.ws.close();
  assert.equal(w.reads.length, 6, `앞 요청의 6번만 읽어야 해요: ${w.reads.join(", ")}`);
});
