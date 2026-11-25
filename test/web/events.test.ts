// SSE /api/events 시험 - 놓친 이벤트를 Last-Event-ID 로 다시 받는지, 다른 프로세스(다른 DB 연결·다른 Bus)가 쓴 이벤트도
// 1초 폴링으로 오는지, 이벤트에 내용(이름·본문)이 실리지 않는지, 세션 없이는 열리지 않는지.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import { makeApp } from "../../src/core/app.ts";
import { Bus } from "../../src/core/bus.ts";
import { openDb } from "../../src/core/db.ts";
import { createProject, addPerson } from "../../src/org/projects.ts";
import { tmp } from "../runner/helpers.ts";
import { call, cleanup, diskApp, login, serve, sse, trackDb } from "./helpers.ts";

after(cleanup);

async function world() {
  const home = tmp("orbit-sse-");
  const app = diskApp(home);
  const owner = addPerson(app, { name: "owner" }, "test");
  const ws = await serve(app);
  const s = await login(app, ws, owner.id);
  return { home, app, ws, s };
}

test("SSE: 세션 없이는 401 이고 스트림을 열지 않는다", async () => {
  const { ws } = await world();
  const r = await call(ws.port, "/api/events");
  assert.equal(r.status, 401);
  assert.doesNotMatch(String(r.headers["content-type"]), /event-stream/);
});

test("FX9 SSE: 잘못된 change 데이터도 공통 다시 읽기를 예약한다", async (t) => {
  const listeners = new Map<string, (event: { data: string }) => void>();
  const timers = new Map<number, () => void>();
  const runChanges: { id: string | null; projectId: string | null; order: number }[] = [];
  let timerId = 0;
  let order = 0;
  let reads = 0;
  const noop = () => {};
  const main = readFileSync(new URL("../../ui/src/main.tsx", import.meta.url), "utf8");
  runInNewContext(transformSync(main, { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx" }).code, {
    jsx: noop,
    location: { pathname: "/" },
    document: { getElementById: noop, addEventListener: noop },
    window: { addEventListener: noop },
    EventSource: class {
      constructor(path: string) { assert.equal(path, "/api/events"); }
      addEventListener(name: string, fn: (event: { data: string }) => void) { listeners.set(name, fn); }
    },
    setTimeout: (fn: () => void, delay: number) => {
      assert.equal(delay, 250);
      timers.set(++timerId, fn);
      return timerId;
    },
    clearTimeout: (id: number) => { timers.delete(id); },
    require(name: string) {
      if (name === "react-dom/client") return { createRoot: () => ({ render: noop }) };
      if (name === "./hooks/use-api") return { nextReadOrder: () => ++order };
      if (name === "./lib/login-text") return { isLoginPath: () => false };
      if (name === "./lib/required-hint") return { installRequiredHint: noop };
      if (name === "./lib/api") return {
        get: async () => ({ csrf: "fixture" }), setCsrf: noop, setMutationBlock: noop,
        setOnSessionChanged: noop, setOnUnauthed: noop, setReaderBlock: noop,
      };
      if (name === "./lib/store") return {
        applyTheme: noop, sessionStore: { set: noop },
        bumpChange: () => { reads++; }, runChangeStore: { set: (change: typeof runChanges[number]) => runChanges.push({ ...change }) },
      };
      return {};
    },
  });
  await new Promise((done) => setImmediate(done));
  const onChange = listeners.get("change");
  assert.ok(onChange, "the entry point must register the change listener");
  for (const [name, data] of [["invalid JSON", "{"], ["wrong shape", '{"topic":7}'], ["non-run topic", '{"topic":"work"}'], ["null", "null"]] as const) {
    await t.test(name, () => {
      const before = reads;
      const previousId = timerId;
      onChange({ data });
      assert.deepEqual([...timers.keys()], [previousId + 1]);
      onChange({ data });
      assert.deepEqual([...timers.keys()], [previousId + 1], "the second signal must not postpone the first refresh");
      assert.equal(timerId, previousId + 1, "a burst schedules one refresh");
      assert.equal(reads, before);
      const callback = timers.get(timerId)!;
      timers.delete(timerId);
      callback();
      assert.equal(reads, before + 1);
      assert.deepEqual(runChanges.splice(0), []);
    });
  }
  await t.test("run events carry the known project and keep unknown projects", () => {
    const previousOrder = order;
    onChange({ data: '{"topic":"run","id":"run-known","projectId":"p-1"}' });
    onChange({ data: '{"topic":"run","id":"run-unknown"}' });
    assert.deepEqual(runChanges, [
      { id: "run-known", projectId: "p-1", order: previousOrder + 1 },
      { id: "run-unknown", projectId: null, order: previousOrder + 2 },
    ]);
  });
});

test("SSE: Last-Event-ID 를 주면 그 다음 이벤트부터 다시 받고, 그 앞(포함)의 이벤트는 다시 오지 않는다", async () => {
  const { app, ws, s } = await world();
  app.bus.emit("work", { id: "w-1" });
  const first = app.bus.lastSeq();
  app.bus.emit("work", { id: "w-2" });
  const second = app.bus.lastSeq();
  app.bus.emit("goal", { id: "g-3" });
  const third = app.bus.lastSeq();
  const st = await sse(ws.port, { cookie: s.cookie, "last-event-id": String(first) });
  assert.equal(st.status, 200);
  await st.waitFor((es) => es.some((e) => e.id === third), 3000);
  const ids = st.events.map((e) => e.id);
  assert.ok(ids.every((id) => id > first), `Last-Event-ID ${first} 이하가 다시 왔다: ${ids.join(",")}`);
  assert.deepEqual(
    st.events.filter((e) => e.id === second || e.id === third).map((e) => [e.id, e.event, e.data.topic, e.data.id]),
    [
      [second, "change", "work", "w-2"],
      [third, "change", "goal", "g-3"],
    ],
  );
  assert.match(st.raw(), /^retry: 3000\n\n/);
});

test("SSE: 다른 연결의 다른 Bus 가 같은 DB 에 쓴 이벤트도(이 서버의 듣는 쪽이 모름) 1초 폴링으로 온다", async () => {
  const { home, ws, s } = await world();
  const st = await sse(ws.port, { cookie: s.cookie });
  // CLI 같은 다른 프로세스 흉내: 같은 DB 파일을 따로 열고 따로 Bus 를 만든다.
  const db2 = trackDb(openDb(home));
  const other = makeApp({ home, db: db2, bus: new Bus(db2) });
  const p = createProject(other, { name: "비밀-프로젝트-이름" }, "cli:test");
  const seq = other.bus.lastSeq();
  // 이 서버의 Bus 는 이 이벤트를 모른다 - 폴링(1초)이 없으면 영영 오지 않는다.
  await st.waitFor((es) => es.some((e) => e.id === seq), 5000);
  const e = st.events.find((x) => x.id === seq);
  assert.deepEqual(e?.data, { topic: "project", id: p.id, projectId: p.id });
  // 이벤트에는 내용이 실리지 않는다(화면이 API 로 다시 읽는다).
  assert.doesNotMatch(st.raw(), /비밀-프로젝트-이름/);
});

test("SSE: Last-Event-ID 없이(또는 숫자가 아니거나 음수면) 지난 이벤트를 다시 보내지 않고 새 이벤트만 바로 보낸다", async () => {
  const { app, ws, s } = await world();
  app.bus.emit("work", { id: "old-1" });
  app.bus.emit("work", { id: "old-2" });
  const before = app.bus.lastSeq();
  const variants: Record<string, string>[] = [{}, { "last-event-id": "abc" }, { "last-event-id": "-1" }, { "last-event-id": "1.5" }];
  for (const h of variants) {
    const st = await sse(ws.port, { cookie: s.cookie, ...h });
    app.bus.emit("agent", { id: `new-${JSON.stringify(h)}` });
    const seq = app.bus.lastSeq();
    await st.waitFor((es) => es.some((e) => e.id === seq), 3000);
    const old = st.events.filter((e) => e.id <= before);
    assert.deepEqual(old, [], `머리 ${JSON.stringify(h)} 로 지난 이벤트가 다시 왔다`);
    st.close();
  }
});

test("SSE(#65): 열자마자 데이터 없는 id 줄로 지금 위치를 알린다 - 아무 변경도 받기 전에 끊겨도 그 id 로 다시 붙으면 끊긴 동안의 변경(다른 프로세스 것 포함)을 받는다", async () => {
  const { home, app, ws, s } = await world();
  app.bus.emit("work", { id: "before-open" });
  const at = app.bus.lastSeq();
  const st = await sse(ws.port, { cookie: s.cookie });
  const until = Date.now() + 3000;
  while (!st.raw().includes(`id: ${at}\n\n`) && Date.now() < until) await new Promise((d) => setTimeout(d, 20));
  assert.match(st.raw(), new RegExp(`^retry: 3000\\n\\nid: ${at}\\n\\n`), `지금 위치 id 줄이 없다: ${JSON.stringify(st.raw().slice(0, 80))}`);
  assert.deepEqual(st.events, [], "데이터 없는 id 줄을 변경으로 셌다");
  st.close();
  // 끊긴 동안: 이 서버의 Bus 와 다른 프로세스(같은 DB 의 다른 Bus)가 각각 바꿈
  app.bus.emit("work", { id: "while-away" });
  const db2 = trackDb(openDb(home));
  const other = makeApp({ home, db: db2, bus: new Bus(db2) });
  other.bus.emit("goal", { id: "cli-while-away" });
  const end = other.bus.lastSeq();
  const back = await sse(ws.port, { cookie: s.cookie, "last-event-id": String(at) });
  await back.waitFor((es) => es.some((e) => e.id === end), 4000);
  assert.deepEqual(
    back.events.filter((e) => e.id > at).map((e) => e.data.id),
    ["while-away", "cli-while-away"],
  );
  back.close();
});

test("SSE: Last-Event-ID 0 이면 남아 있는 이벤트 전부를 순서대로(200개 넘게도) 받는다", async () => {
  const { app, ws, s } = await world();
  for (let i = 0; i < 250; i++) app.bus.emit("work", { id: `bulk-${i}` });
  const last = app.bus.lastSeq();
  const st = await sse(ws.port, { cookie: s.cookie, "last-event-id": "0" });
  await st.waitFor((es) => es.some((e) => e.id === last), 4000);
  const ids = st.events.map((e) => e.id);
  assert.deepEqual(ids, [...ids].sort((a, b) => a - b), "순서가 뒤섞였다");
  assert.equal(new Set(ids).size, ids.length, "같은 이벤트가 두 번 왔다");
  assert.equal(st.events.filter((e) => String(e.data.id).startsWith("bulk-")).length, 250);
});

test("reject: 스트림이 열린 채 DB 가 닫혀도(데몬 종료 중) 1초 폴링이 프로세스를 죽이지 않고 그 흐름만 끝낸다", async () => {
  const { app, ws, s } = await world();
  const st = await sse(ws.port, { cookie: s.cookie });
  assert.equal(st.status, 200);
  const crashes: unknown[] = [];
  const onCrash = (e: unknown): void => {
    crashes.push(e);
  };
  process.on("uncaughtException", onCrash);
  try {
    app.db.close();
    const until = Date.now() + 5000;
    while (!st.ended() && Date.now() < until) await new Promise((d) => setTimeout(d, 50));
    assert.equal(st.ended(), true, "DB 가 닫혔는데 흐름이 끝나지 않았다");
    assert.deepEqual(crashes.map(String), [], "닫힌 DB 를 읽다 처리되지 않은 오류가 났다");
  } finally {
    process.off("uncaughtException", onCrash);
  }
});
