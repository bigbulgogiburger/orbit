// 창구 평문 http 시험(6단 #41) — https 가 기본, 이 PC 안(loopback) http 는 그냥 된다, 그 밖 http 는 창구 설정 allowPlainHttp 가 있어야 보낸다.
// 막아야 하는 것: 허락 없이 이 PC 밖 http 주소로 토큰·알림 보내기(이미 저장된 항목 포함 — 그때는 조용히 막지 않고 이유를 남긴다),
// owner 아닌 사람이 허용 켜기. 시험 주소: ::ffff:127.0.0.1 은 규칙상 loopback 이 아니지만(엄격) 실제로는 이 PC 의 모의 서버로 간다.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { listAudit } from "../../src/core/audit.ts";
import { isLoopbackHost, plainHttpOfText, sendBlockReason } from "../../src/core/url.ts";
import { deliverToChannel, testChannel } from "../../src/gateway/deliver.ts";
import { channelPlainHttp, createChannel, getChannel, updateChannel } from "../../src/gateway/store.ts";
import { notify } from "../../src/notify/notify.ts";
import { addPerson, createProject, setMember } from "../../src/org/projects.ts";
import { throwsCode } from "../org/helpers.ts";
import { cleanup, client, clock, login, memApp, serve } from "../web/helpers.ts";
import { closeMocks, json, mockServer, telegramMock } from "./helpers.ts";

after(async () => {
  await closeMocks();
  await cleanup();
});

const outside = (u: string): string => u.replace("://127.0.0.1:", "://[::ffff:127.0.0.1]:");
let seq = 0;

function world(env: Record<string, string> = {}) {
  const app = memApp({ now: clock(new Date("2026-10-15T09:00:00.000Z")).now });
  app.env = { ...env };
  const owner = addPerson(app, { name: "주인" }, "test");
  return { app, owner, actor: `person:${owner.id}` };
}
const note = (app: ReturnType<typeof memApp>, title: string) => notify(app, { kind: "test.note", title, dedupeKey: `ph-${++seq}` }).notification;

test("주소 규칙(core/url.ts): https 는 그냥, loopback(127.0.0.0/8·::1·localhost) http 는 그냥, 그 밖 http 는 허용이 있어야 - 다른 스킴은 주소가 아니다", () => {
  for (const h of ["localhost", "LOCALHOST", "[::1]", "127.0.0.1", "127.255.255.254"]) assert.equal(isLoopbackHost(h), true, h);
  for (const h of ["localhost.", "127.0.0.1.nip.io", "[::ffff:7f00:1]", "10.0.0.5", "0.0.0.0", "128.0.0.1", "127.0.0.256"]) assert.equal(isLoopbackHost(h), false, h);
  assert.equal(plainHttpOfText("https://gitlab.example.test", false), "https");
  assert.equal(plainHttpOfText("http://127.1:8080/x", false), "loopback", "URL 파서가 맞춘 127.0.0.1");
  assert.equal(plainHttpOfText("http://gitlab.closed.test", false), "blocked");
  assert.equal(plainHttpOfText("http://gitlab.closed.test", true), "allowed");
  assert.equal(plainHttpOfText("ftp://x.test", true), null);
  assert.equal(sendBlockReason("http://10.0.0.5/hook", false)?.includes("평문 http"), true);
  assert.equal(sendBlockReason("http://10.0.0.5/hook", true), null);
  // 막힌 이유 글에는 주소(토큰이 경로에 있을 수 있다)를 넣지 않는다.
  assert.equal(sendBlockReason("http://10.0.0.5/bot123:SECRET/sendMessage", false)?.includes("SECRET"), false);
});

test("reject: webhook - 이 PC 밖 http 주소는 허용 없이 만들 수 없고, 허용하면 경고(목록·감사)와 함께 보내며, 허용을 끈(이미 저장된) 것은 보내지 않고 이유를 남긴다", async () => {
  const m = await mockServer((_h, res) => json(res, 200, { ok: true }));
  const { app, actor } = world();
  throwsCode(() => createChannel(app, { kind: "webhook", name: "막힘", config: { url: `${outside(m.url)}/hook` } }, actor), "BAD_INPUT", "허락 없이 평문 http 알림 채널을 만들었다");
  throwsCode(() => createChannel(app, { kind: "webhook", name: "이상한값", config: { url: `${outside(m.url)}/hook`, allowPlainHttp: "true" } }, actor), "BAD_INPUT", "참·거짓이 아닌 허용 값");
  // loopback http 는 허용 없이 된다(이 PC 안 수신기).
  const local = createChannel(app, { kind: "webhook", name: "이 PC 안", config: { url: `${m.url}/hook` } }, actor);
  assert.equal(channelPlainHttp(app, local), "loopback");
  const ch = createChannel(app, { kind: "webhook", name: "폐쇄망 수신기", config: { url: `${outside(m.url)}/hook`, allowPlainHttp: true } }, actor);
  assert.equal(channelPlainHttp(app, ch), "allowed");
  assert.equal((listAudit(app, { subject: ch.id }).find((e) => e.action === "channel.create")?.detail as { plainHttp?: boolean }).plainHttp, true, "감사에 평문 http 가 남지 않았다");
  const r = await deliverToChannel(app, ch, note(app, "하나"));
  assert.equal(r?.status, "sent", JSON.stringify(r));
  assert.equal(m.hits.length, 1);
  // 허용을 끈다(주소는 그대로) — 이미 저장된 http 항목이 플래그 없는 모양. 고치기는 되지만 보내지 않는다.
  const off = updateChannel(app, ch.id, { config: { allowPlainHttp: false } }, actor);
  assert.equal(off.config.allowPlainHttp, undefined);
  assert.equal(channelPlainHttp(app, off), "blocked");
  const blocked = await deliverToChannel(app, off, note(app, "둘"));
  assert.equal(blocked?.status, "failed");
  assert.match(blocked?.detail ?? "", /평문 http/);
  assert.equal(m.hits.length, 1, "허락 없는 평문 http 로 보냈다");
  const t = await testChannel(app, ch.id, actor);
  assert.equal(t.status, "failed");
  assert.match(getChannel(app, ch.id).testDetail ?? "", /평문 http/, "시험 발송 결과에 막힌 이유가 보이지 않는다");
  // 주소를 새로 적을 때는 다시 막는다(허용 없이 다른 http 주소로 바꾸기).
  throwsCode(() => updateChannel(app, ch.id, { config: { url: `${outside(m.url)}/other` } }, actor), "BAD_INPUT", "허용 없이 새 평문 http 주소로 바꿨다");
});

test("reject: telegram - 이 PC 밖 http API 기준 주소는 허용 없이 만들 수 없고, 허용을 끈 것은 sendMessage·getUpdates 를 보내지 않는다(토큰이 경로에 실린다)", async () => {
  const TOKEN = "123456:PLAIN-http-bot-token-abcdefg";
  const tg = await telegramMock(TOKEN);
  const { app, actor } = world({ ORBIT_TG_TOKEN: TOKEN });
  throwsCode(() => createChannel(app, { kind: "telegram", name: "막힘", config: { chatId: "42", apiBase: outside(tg.url) }, secretEnv: "ORBIT_TG_TOKEN" }, actor), "BAD_INPUT", "허락 없이 평문 http API 주소");
  const ch = createChannel(app, { kind: "telegram", name: "자체 봇 서버", config: { chatId: "42", apiBase: outside(tg.url), allowPlainHttp: true }, secretEnv: "ORBIT_TG_TOKEN" }, actor);
  assert.equal((await deliverToChannel(app, ch, note(app, "보냄")))?.status, "sent");
  assert.equal(tg.sent.length, 1);
  const off = updateChannel(app, ch.id, { config: { allowPlainHttp: false } }, actor);
  const r = await deliverToChannel(app, off, note(app, "막힘"));
  assert.equal(r?.status, "failed");
  assert.match(r?.detail ?? "", /평문 http/);
  assert.equal(tg.sent.length, 1, "허락 없는 평문 http 로 토큰을 실어 보냈다");
  updateChannel(app, ch.id, { enabled: true }, actor); // 받기는 켜진 창구만 — 켜도 허락 없는 평문 http 로는 부르지 않는다
  const { pollTelegramOnce } = await import("../../src/gateway/telegram.ts");
  const p = await pollTelegramOnce(app, off.id, { timeoutSec: 0 });
  assert.equal(p.ok, false);
  assert.equal(tg.offsets.length, 0, "허락 없는 평문 http 로 받기(getUpdates)를 했다");
  assert.match(getChannel(app, off.id).pollError ?? "", /평문 http/, "받기가 막힌 이유가 화면 칸에 남지 않았다");
});

test("reject: Slack - 환경변수의 webhook 주소가 이 PC 밖 http 면 허용 없이는 보내지 않고(주소 값은 이유에 없다), 허용하면 보낸다", async () => {
  const m = await mockServer((_h, res) => {
    res.writeHead(200, { "content-type": "text/plain" }).end("ok");
  });
  const url = `${outside(m.url)}/services/T0/B0/slack-secret-path-xyz`;
  const { app, actor } = world({ ORBIT_SLACK_URL: url });
  const ch = createChannel(app, { kind: "slack", name: "팀", secretEnv: "ORBIT_SLACK_URL" }, actor);
  assert.equal(channelPlainHttp(app, ch), "blocked");
  const r = await deliverToChannel(app, ch, note(app, "막힘"));
  assert.equal(r?.status, "failed");
  assert.match(r?.detail ?? "", /평문 http/);
  assert.ok(!(r?.detail ?? "").includes("slack-secret-path-xyz"), "비밀 주소가 이유 글에 들어갔다");
  assert.equal(m.hits.length, 0);
  const on = updateChannel(app, ch.id, { config: { allowPlainHttp: true } }, actor);
  assert.equal(channelPlainHttp(app, on), "allowed");
  assert.equal((await deliverToChannel(app, on, note(app, "보냄")))?.status, "sent");
  assert.equal(m.hits.length, 1);
});

test("reject: 평문 http 허용은 알림 채널 설정이라 전체 owner 만 켠다 - approver·viewer·다른 프로젝트 owner 는 403 이고 안 바뀐다, 목록에는 누구에게나 plainHttp 가 보인다", async () => {
  const m = await mockServer((_h, res) => json(res, 200, {}));
  const app = memApp();
  const owner = addPerson(app, { name: "주인" }, "test");
  const approver = addPerson(app, { name: "승인자", role: "approver" }, "test");
  const viewer = addPerson(app, { name: "보는이", role: "viewer" }, "test");
  const projOwner = addPerson(app, { name: "프로젝트주인", role: "approver" }, "test");
  setMember(app, createProject(app, { name: "베타" }, "test").id, projOwner.id, "owner", "test");
  const ch = createChannel(app, { kind: "webhook", name: "수신기", config: { url: `${outside(m.url)}/h`, allowPlainHttp: true } }, "test");
  updateChannel(app, ch.id, { config: { allowPlainHttp: false } }, "test");
  const ws = await serve(app);
  const as = async (id: string) => client(ws, await login(app, ws, id));
  const o = await as(owner.id);
  for (const who of [await as(approver.id), await as(viewer.id), await as(projOwner.id)]) {
    const r = await who.patch(`/api/channels/${ch.id}`, { config: { allowPlainHttp: true } });
    assert.equal(r.status, 403, r.text);
    const made = await who.post("/api/channels", { kind: "webhook", name: "새거", config: { url: `${outside(m.url)}/x`, allowPlainHttp: true } });
    assert.equal(made.status, 403, made.text);
  }
  assert.equal(getChannel(app, ch.id).config.allowPlainHttp, undefined, "403 인데 허용이 켜졌다");
  const seen = (await (await as(viewer.id)).get("/api/channels")).json as { channels: { id: string; plainHttp: string | null }[] };
  assert.equal(seen.channels.find((c) => c.id === ch.id)?.plainHttp, "blocked", "막힘이 목록에 보이지 않는다");
  const ok = await o.patch(`/api/channels/${ch.id}`, { config: { allowPlainHttp: true } });
  assert.equal(ok.status, 200, ok.text);
  assert.equal((ok.json as { plainHttp: string }).plainHttp, "allowed");
  const audit = listAudit(app, { subject: ch.id }).filter((e) => e.action === "channel.update");
  assert.ok(audit.some((e) => (e.actor === `person:${owner.id}`) && (e.detail as { plainHttp?: boolean }).plainHttp === true), "켠 사실이 감사에 남지 않았다");
});
