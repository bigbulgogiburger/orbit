// 창구 API 시험(HTTP) - 창구는 이 PC 전체 설정이라 바꾸는 일(추가·수정·삭제·켜기·허용 사용자 매핑·시험 발송)은 전체 owner 만.
// 막혀야 하는 것: approver·viewer·다른 프로젝트 owner 의 모든 변경(403, 아무것도 안 바뀜), 비밀 값 같은 secretEnv, 설정 칸에 비밀 넣기,
// http(s) 아닌 주소·사용자 정보가 든 주소, 메신저 아닌 창구의 허용 사용자. 읽기는 로그인한 사람이면 된다.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { listChannels } from "../../src/gateway/store.ts";
import { addPerson, createProject, setMember } from "../../src/org/projects.ts";
import { cleanup, client, login, memApp, serve } from "../web/helpers.ts";
import { closeMocks, json, mockServer } from "./helpers.ts";

after(async () => {
  await closeMocks();
  await cleanup();
});

type ChannelView = { id: string; name: string; kind: string; enabled: boolean; secretEnv: string | null; secretPresent: boolean; allowList: { telegramUserId: string; personId: string; personName: string | null }[]; today: { nonUrgentSent: number; cap: number }; last: { status: string } | null; testStatus: string | null };

async function world() {
  const app = memApp();
  app.env = { ORBIT_HOOK_SECRET: "api-test-hook-secret" };
  const owner = addPerson(app, { name: "주인" }, "test");
  const approver = addPerson(app, { name: "승인자", role: "approver" }, "test");
  const viewer = addPerson(app, { name: "보는이", role: "viewer" }, "test");
  const projOwner = addPerson(app, { name: "프로젝트주인", role: "approver" }, "test");
  const p = createProject(app, { name: "알파" }, "test");
  setMember(app, p.id, projOwner.id, "owner", "test");
  const ws = await serve(app);
  const o = client(ws, await login(app, ws, owner.id));
  return { app, ws, o, owner, approver, viewer, projOwner };
}

test("owner: 알림 채널을 만들고(기본 꺼짐) 켜고 허용 사용자를 매핑하고 시험 발송한다 - 화면에는 비밀 이름과 있음·없음만", async () => {
  const m = await mockServer((_h, res) => json(res, 200, {}));
  const { o, owner } = await world();
  const r = await o.post("/api/channels", { kind: "webhook", name: "수신기", config: { url: m.url, dailyCap: 5 }, secretEnv: "ORBIT_HOOK_SECRET" });
  assert.equal(r.status, 200, r.text);
  const ch = r.json as ChannelView;
  assert.equal(ch.enabled, false, "기본 꺼짐");
  assert.equal(ch.secretEnv, "ORBIT_HOOK_SECRET");
  assert.equal(ch.secretPresent, true);
  assert.ok(!r.text.includes("api-test-hook-secret"), "비밀 값이 응답에");
  const on = await o.patch(`/api/channels/${ch.id}`, { enabled: true });
  assert.equal(on.status, 200, on.text);
  assert.equal((on.json as ChannelView).enabled, true);
  const t = await o.post(`/api/channels/${ch.id}/test`, {});
  assert.equal(t.status, 200, t.text);
  assert.equal((t.json as { status: string }).status, "sent");
  assert.equal(m.hits.length, 1);
  assert.ok(typeof m.hits[0]!.headers["x-orbit-signature"] === "string");
  const tg = await o.post("/api/channels", { kind: "telegram", name: "텔레", config: { chatId: "42" }, secretEnv: "ORBIT_TG_TOKEN" });
  assert.equal(tg.status, 200, tg.text);
  const tgv = tg.json as ChannelView;
  assert.equal(tgv.secretPresent, false, "환경에 없는 비밀은 없음으로");
  const al = await o.patch(`/api/channels/${tgv.id}`, { allowList: [{ telegramUserId: "777", personId: owner.id }] });
  assert.equal(al.status, 200, al.text);
  assert.deepEqual((al.json as ChannelView).allowList, [{ telegramUserId: "777", personId: owner.id, personName: "주인" }]);
  const list = await o.get("/api/channels");
  assert.equal(list.status, 200);
  assert.equal((list.json as { channels: ChannelView[] }).channels.length, 2);
  const dl = await o.get(`/api/channels/${ch.id}/deliveries`);
  assert.equal(dl.status, 200);
  const del = await o.del(`/api/channels/${tgv.id}`);
  assert.equal(del.status, 200, del.text);
  assert.equal((await o.get(`/api/channels/${tgv.id}`)).status, 404);
});

test("reject: approver·viewer·다른 프로젝트 owner 의 알림 채널 추가·수정·켜기·매핑·시험·삭제는 403 이고 아무것도 바뀌지 않는다 - 읽기는 된다", async () => {
  const m = await mockServer((_h, res) => json(res, 200, {}));
  const { app, ws, o, owner, approver, viewer, projOwner } = await world();
  const base = (await o.post("/api/channels", { kind: "webhook", name: "기존", config: { url: m.url } })).json as ChannelView;
  const tg = (await o.post("/api/channels", { kind: "telegram", name: "텔레", config: { chatId: "42", apiBase: m.url }, secretEnv: "ORBIT_TG_TOKEN" })).json as ChannelView;
  for (const p of [approver, viewer, projOwner]) {
    const c = client(ws, await login(app, ws, p.id));
    const tries = [
      await c.post("/api/channels", { kind: "webhook", name: `${p.name}의 알림 채널`, config: { url: m.url } }),
      await c.patch(`/api/channels/${base.id}`, { enabled: true }),
      await c.patch(`/api/channels/${base.id}`, { name: "바꿈", config: { url: `${m.url}/x` } }),
      await c.patch(`/api/channels/${tg.id}`, { allowList: [{ telegramUserId: "666", personId: p.id }] }),
      await c.post(`/api/channels/${base.id}/test`, {}),
      await c.del(`/api/channels/${base.id}`),
    ];
    for (const r of tries) assert.equal(r.status, 403, `${p.name}: ${r.status} ${r.text}`);
    const read = await c.get("/api/channels");
    assert.equal(read.status, 200, `${p.name} 이 목록을 못 읽는다`);
  }
  assert.equal(m.hits.length, 0, "403 인데 시험 발송이 나갔다");
  const chans = listChannels(app);
  assert.deepEqual(chans.map((c) => c.name).sort(), ["기존", "텔레"]);
  const b = chans.find((c) => c.id === base.id)!;
  assert.equal(b.enabled, false);
  assert.equal(b.config.url, m.url);
  assert.deepEqual(chans.find((c) => c.id === tg.id)!.allowList, []);
  assert.ok(owner.role === "owner");
});

test("reject: 비밀 값을 이름 칸에·설정 칸에 넣거나, http(s) 아닌·사용자 정보 든 주소, 메신저 아닌 알림 채널의 허용 사용자는 400", async () => {
  const { o, owner } = await world();
  const bad = [
    { kind: "telegram", name: "a", config: { chatId: "1" }, secretEnv: "123456:ABC-real-token-value" },
    { kind: "telegram", name: "b", config: { chatId: "1" }, secretEnv: "TELEGRAM_TOKEN" },
    { kind: "telegram", name: "c", config: { chatId: "1", token: "123456:ABC" }, secretEnv: "ORBIT_TG" },
    { kind: "slack", name: "d", config: { url: "https://hooks.slack.com/services/x" }, secretEnv: "ORBIT_SLACK" },
    { kind: "slack", name: "e" },
    { kind: "webhook", name: "f", config: { url: "ftp://example.com/x" } },
    { kind: "webhook", name: "g", config: { url: "javascript:alert(1)" } },
    { kind: "webhook", name: "h", config: { url: "https://user:pass@example.com/x" } },
    { kind: "webhook", name: "i", config: { url: "https://example.com/x" }, allowList: [{ telegramUserId: "1", personId: owner.id }] },
    { kind: "telegram", name: "j", config: { chatId: "not a chat" }, secretEnv: "ORBIT_TG" },
    { kind: "telegram", name: "k", config: { chatId: "1" }, secretEnv: "ORBIT_TG", allowList: [{ telegramUserId: "abc", personId: owner.id }] },
    { kind: "webhook", name: "l", config: { url: "https://example.com/x", dailyCap: -1 } },
    { kind: "carrier-pigeon", name: "m" },
  ];
  for (const b of bad) {
    const r = await o.post("/api/channels", b);
    assert.equal(r.status, 400, `${JSON.stringify(b)} → ${r.status} ${r.text}`);
  }
  const people = await o.post("/api/channels", { kind: "telegram", name: "n", config: { chatId: "1" }, secretEnv: "ORBIT_TG", allowList: [{ telegramUserId: "1", personId: "psn-nobody-00000000" }] });
  assert.equal(people.status, 404, people.text);
  assert.equal(((await o.get("/api/channels")).json as { channels: unknown[] }).channels.length, 0);
});

test("reject: 전체 owner 가 아니면 webhook 주소의 경로·쿼리(자격 증명일 수 있음)를 보지 못한다 - 호스트만, owner 는 전체", async () => {
  const { app, ws, o, approver, viewer, projOwner } = await world();
  const url = "https://hooks.example.test/services/T000/B000/secretpath?token=abc";
  const ch = (await o.post("/api/channels", { kind: "webhook", name: "경로 비밀", config: { url } })).json as ChannelView;
  assert.equal(((await o.get(`/api/channels/${ch.id}`)).json as { config: { url?: string } }).config.url, url, "owner 가 전체 주소를 못 본다");
  // telegram 의 API 기준 주소(apiBase)도 주소다 - 경로에 비밀을 넣는 프록시가 있다(4단 리뷰 r1).
  const apiBase = "https://tg-proxy.example.test/private-proxy-token-4321";
  const tg = (await o.post("/api/channels", { kind: "telegram", name: "프록시", config: { chatId: "42", apiBase }, secretEnv: "ORBIT_TG_TOKEN" })).json as ChannelView;
  assert.equal(((await o.get(`/api/channels/${tg.id}`)).json as { config: { apiBase?: string } }).config.apiBase, apiBase, "owner 가 전체 API 주소를 못 본다");
  for (const p of [approver, viewer, projOwner]) {
    const c = client(ws, await login(app, ws, p.id));
    const one = JSON.stringify((await c.get(`/api/channels/${ch.id}`)).json);
    const two = JSON.stringify((await c.get(`/api/channels/${tg.id}`)).json);
    const list = JSON.stringify((await c.get("/api/channels")).json);
    for (const t of [one, list]) {
      assert.doesNotMatch(t, /secretpath|token=abc/, `${p.name} 이 webhook 주소의 경로·쿼리를 봤다`);
      assert.match(t, /hooks\.example\.test/, "호스트는 보인다");
    }
    for (const t of [two, list]) {
      assert.doesNotMatch(t, /private-proxy-token-4321/, `${p.name} 이 telegram API 주소의 경로를 봤다`);
      assert.match(t, /tg-proxy\.example\.test/, "호스트는 보인다");
    }
  }
});

test("reject: URL 파서가 주소로 받는 다른 표기(https:/host·https:host)의 API 주소도 전체 owner 가 아니면 호스트만 - 글자 모양으로만 주소를 고르지 않는다", async () => {
  const { app, ws, o, approver, viewer, projOwner } = await world();
  const spelled = ["https:/tg-proxy.example.test/private-proxy-token-5555", "https:tg-proxy.example.test/private-proxy-token-6666", "  HTTPS://tg-proxy.example.test/private-proxy-token-7777"];
  const ids: string[] = [];
  for (const [i, apiBase] of spelled.entries()) {
    const r = await o.post("/api/channels", { kind: "telegram", name: `표기 ${i}`, config: { chatId: "42", apiBase }, secretEnv: "ORBIT_TG_TOKEN" });
    assert.equal(r.status, 200, `표기 ${i} 를 저장하지 못했다: ${JSON.stringify(r.json)}`);
    ids.push((r.json as ChannelView).id);
  }
  for (const p of [approver, viewer, projOwner]) {
    const c = client(ws, await login(app, ws, p.id));
    const list = JSON.stringify((await c.get("/api/channels")).json);
    const ones = await Promise.all(ids.map(async (id) => JSON.stringify((await c.get(`/api/channels/${id}`)).json)));
    for (const t of [list, ...ones]) {
      assert.doesNotMatch(t, /private-proxy-token-\d+/, `${p.name} 이 다른 표기의 API 주소 경로를 봤다`);
      assert.match(t, /tg-proxy\.example\.test/, "호스트는 보인다");
    }
  }
});
