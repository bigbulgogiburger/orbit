// ORB-435 - 배포 대상 목록 읽기는 요청 하나에 금고 호출 한 번(getMany). 가짜 금고로 호출 수를 세고,
// 일부 실패 · 가리기 · 토큰 바꾸기와 겹침 · 끊긴 요청(clientGone)을 확인한다. 값은 모두 가짜.
import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import type { Socket } from "node:net";
import { after, test } from "node:test";
import { run } from "../../src/core/db.ts";
import { secretRef, setSecret } from "../../src/deploy/credentials.ts";
import { ensureDeploy } from "../../src/deploy/store.ts";
import type { Target } from "../../src/deploy/types.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { createMemoryVault, type Vault } from "../../src/vault/index.ts";
import { cleanup, client, login, memApp, serve } from "../web/helpers.ts";

after(cleanup);

type Listed = { targets: (Target & { secrets: { token: boolean | null; username: boolean | null } })[] };

async function world(n: number) {
  const memory = createMemoryVault();
  const log: string[] = [];
  const many: string[][] = [];
  let singles = 0;
  let fail: ((refs: readonly string[]) => (string | null | undefined)[] | "throw") | null = null;
  let gate: Promise<void> | null = null;
  let entered = () => {};
  const vault: Vault = {
    ...memory,
    get: async (ref) => { singles++; return memory.get(ref); },
    getMany: async (refs) => {
      many.push([...refs]);
      log.push("many:start");
      if (gate) { const g = gate; gate = null; entered(); await g; }
      const forced = fail?.(refs);
      if (forced === "throw") throw new Error("fake-vault-failure " + refs.join(","));
      const out = forced ?? await Promise.all(refs.map((r) => memory.get(r)));
      log.push("many:end");
      return out;
    },
    set: async (ref, value) => { log.push("set:" + ref); return memory.set(ref, value); },
  };
  const app = memApp({ vault });
  const owner = addPerson(app, { name: "owner" }, "test");
  const project = createProject(app, { name: "fixture" }, "test");
  const ws = await serve(app);
  const session = await login(app, ws, owner.id);
  const api = client(ws, session);
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const created = await api.post("/api/deploy/targets", { name: `t${i}`, projectId: project.id, endpoint: "https://jenkins.example.invalid", job: `job-${i}`, transport: { kind: "https" }, parameters: { CHANNEL: { kind: "fixed", value: "stable" } } });
    assert.equal(created.status, 200, created.text);
    const id = (created.json as Target).id;
    ids.push(id);
    await memory.set(secretRef(id, "username"), "fixture-user");
    await memory.set(secretRef(id, "token"), `fake-token-${i}-0123456789abcdef`);
  }
  const path = `/api/deploy/targets?projectId=${project.id}`;
  const reset = () => { many.length = 0; singles = 0; log.length = 0; };
  reset();
  return {
    app, ws, api, session, ids, path, memory, owner, many, log, reset,
    get singles() { return singles; },
    failWith: (f: typeof fail) => { fail = f; },
    hold: () => { let release = () => {}; gate = new Promise<void>((r) => { release = r; }); const inside = new Promise<void>((r) => { entered = r; }); return { release, inside }; },
  };
}

for (const n of [1, 2, 4]) {
  test(`ORB-435 대상 ${n}개 목록 읽기는 금고 호출 한 번(항목 ${2 * n}개) - 하나씩 읽기 0`, async () => {
    const w = await world(n);
    const listed = await w.api.get(w.path);
    assert.equal(listed.status, 200, listed.text);
    const targets = (listed.json as Listed).targets;
    assert.deepEqual(targets.map((t) => t.id), w.ids);
    for (const t of targets) assert.deepEqual(t.secrets, { token: true, username: true });
    assert.equal(w.many.length, 1, "요청 하나에 금고 호출 한 번");
    assert.equal(w.many[0]!.length, 2 * n);
    assert.equal(w.singles, 0);
    assert.equal(listed.text.includes("fake-token-"), false, "토큰 값은 응답에 없어요");
  });
}

test("ORB-435 한 대상의 토큰만 못 읽으면 그 칸만 확인 불가(null) - 없음(false)으로 바꾸지 않고 나머지는 읽은 대로", async () => {
  const w = await world(3);
  const broken = secretRef(w.ids[1]!, "token");
  w.failWith((refs) => refs.map((r) => r === broken ? undefined : r.endsWith("/token") ? "fake-token-x-0123456789abcdef" : "fixture-user"));
  const listed = await w.api.get(w.path);
  assert.equal(listed.status, 200, listed.text);
  const byId = new Map((listed.json as Listed).targets.map((t) => [t.id, t.secrets]));
  assert.deepEqual(byId.get(w.ids[0]!), { token: true, username: true });
  assert.deepEqual(byId.get(w.ids[1]!), { token: null, username: true });
  assert.deepEqual(byId.get(w.ids[2]!), { token: true, username: true });
});

test("ORB-435 금고 호출이 통째로 실패하면 모든 칸이 확인 불가 - 목록은 오되 오류 글 · 응답에 값이 없어요", async () => {
  const w = await world(2);
  w.failWith(() => "throw");
  const listed = await w.api.get(w.path);
  assert.equal(listed.status, 200, listed.text);
  for (const t of (listed.json as Listed).targets) assert.deepEqual(t.secrets, { token: null, username: null });
  assert.equal(listed.text.includes("fake-vault-failure"), false);
  assert.equal(listed.text.includes("fake-token-"), false);
  // 금고가 줄 수를 틀리게 돌려줘도 확인 불가
  w.failWith((refs) => refs.slice(1).map(() => "fixture-user"));
  for (const t of ((await w.api.get(w.path)).json as Listed).targets) assert.deepEqual(t.secrets, { token: null, username: null });
});

test("ORB-435 한 번에 읽어도 토큰과 같은 매개변수 값은 그대로 가려요", async () => {
  const w = await world(2);
  const token = "fake-token-1-0123456789abcdef";
  run(w.app.db, "UPDATE deploy_targets SET data = json_set(data, '$.parameters', json(?)) WHERE id = ?", JSON.stringify({ CHANNEL: { kind: "enum", values: ["stable", token] } }), w.ids[1]!);
  const listed = await w.api.get(w.path);
  assert.equal(listed.status, 200, listed.text);
  assert.equal(listed.text.includes(token), false);
  assert.deepEqual((listed.json as Listed).targets[1]!.parameters.CHANNEL, { kind: "enum", values: ["stable", "***"] });
});

test("ORB-435 목록이 금고를 읽는 동안 토큰을 바꿔도 옛 토큰이 가려지지 않은 채 나가지 않아요(대상 줄을 잡아 둠)", async () => {
  const w = await world(1);
  const id = w.ids[0]!;
  const oldToken = "d4".repeat(16); // 생김새만으로는 토큰인지 모르는 옛 꼴
  await w.memory.set(secretRef(id, "token"), oldToken);
  // 잠긴 대상(결과 모름 배포)의 규칙에 옛 토큰이 남은 상태 - 바꾸면 그 자리를 '옛 토큰'으로 기록하고 새 토큰을 넣는다
  run(w.app.db, "UPDATE deploy_targets SET data = json_set(data, '$.parameters', json(?)) WHERE id = ?", JSON.stringify({ CHANNEL: { kind: "enum", values: ["stable", oldToken] } }), id);
  ensureDeploy(w.app);
  run(w.app.db, "INSERT INTO deployments VALUES (?,?,?,?,?,1,?)", "dpl-fixture", "apv-fixture", "card-fixture", 1, id, JSON.stringify({ jobIdentity: "fixture", transportIdentity: "fixture" }));
  const { release, inside } = w.hold();
  const listing = w.api.get(w.path);
  await inside; // 목록의 금고 읽기가 옛 토큰을 읽기 직전에 멈춰 있다
  const changing = setSecret(w.app, id, "token", "fake-replacement-token", w.owner.id);
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  release();
  const listed = await listing;
  await changing;
  assert.equal(listed.status, 200, listed.text);
  assert.equal(listed.text.includes(oldToken), false, "옛 토큰이 응답에 나갔어요");
  assert.deepEqual((listed.json as Listed).targets[0]!.parameters.CHANNEL, { kind: "enum", values: ["stable", "***"] });
  assert.deepEqual(w.log.slice(0, 2), ["many:start", "many:end"], `토큰 바꾸기가 목록의 금고 읽기 사이에 끼었어요: ${w.log.join(" ")}`);
  assert.equal(await w.memory.get(secretRef(id, "token")), "fake-replacement-token");
  // 바꾼 뒤 목록도 옛 토큰을 가려요(기록한 자리)
  const after = await w.api.get(w.path);
  assert.equal(after.text.includes(oldToken), false);
});

test("ORB-435 같은 대상 줄에서 기다리다 끊긴 요청은 차례가 와도 금고를 부르지 않아요(한 번에 읽기 길)", async () => {
  const w = await world(3);
  const { release, inside } = w.hold();
  const first = w.api.get(w.path); // 앞 요청(A)이 금고 읽기 안에서 멈춰 있다
  await inside;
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
  release();
  const a = await first;
  assert.equal(a.status, 200, a.text);
  assert.equal((a.json as Listed).targets.length, 3);
  await w.ws.close();
  assert.equal(w.many.length, 1, `끊긴 요청이 금고를 불렀어요: ${w.many.length}`);
});

test("ORB-435 금고 읽기가 시작된 뒤 끊긴 요청은 그 읽기만 끝내고 금고를 더 부르지 않아요", async () => {
  const w = await world(3);
  const { release, inside } = w.hold();
  const accepted = once(w.ws.server, "connection") as Promise<[Socket]>;
  const request = http.request({ host: "127.0.0.1", port: w.ws.port, path: w.path, headers: { cookie: w.session.cookie }, agent: false });
  request.on("error", () => {});
  request.end();
  const [socket] = await accepted;
  await inside;
  const closed = once(socket, "close");
  request.destroy();
  await closed;
  release();
  await w.ws.close();
  assert.equal(w.many.length, 1);
  assert.deepEqual(w.log, ["many:start", "many:end"]);
});
