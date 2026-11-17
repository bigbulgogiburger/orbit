// 배송 시험 — 로컬 모의 서버(포트 0)로 webhook·Slack 을 보낸다.
// 확인: webhook 서명(HMAC-SHA256)·본문 모양, 시간 초과 → ambiguous 이고 다시 보내지 않음, 4xx → refused, 5xx·연결 거부 → failed,
// 비밀 환경변수 없음 → failed(보내지 않음), 비밀 값이 DB·감사·로그·보낸 본문에 없음, 주의력 상한을 넘으면 묶음(하루 한 통), 긴급은 상한 밖.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test, { after } from "node:test";
import type { App } from "../../src/core/app.ts";
import { listAudit } from "../../src/core/audit.ts";
import { SWEEP_WINDOW_MS, deliverToChannel, flushDigests, setGatewaySending, sweepUnsent, testChannel } from "../../src/gateway/deliver.ts";
import { type Channel, attentionToday, createChannel, getChannel, updateChannel } from "../../src/gateway/store.ts";
import { type Notification, type Severity, getNotification, notify } from "../../src/notify/notify.ts";
import { addPerson } from "../../src/org/projects.ts";
import { cleanup, clock, memApp } from "../web/helpers.ts";
import { closeMocks, deadUrl, dumpDb, json, mockServer, waitFor } from "./helpers.ts";

after(async () => {
  await closeMocks();
  await cleanup();
});

let seq = 0;
function world(env: Record<string, string> = {}, start = new Date("2026-10-14T09:00:00.000Z")) {
  const c = clock(start);
  const app = memApp({ now: c.now });
  app.env = { ...env };
  const owner = addPerson(app, { name: "주인" }, "test");
  return { app, c, owner };
}

/** 창구가 꺼진 채로 알림을 만든다(자동 배송기가 손대지 않게) — 시험이 deliverToChannel 을 직접 부른다. */
function note(app: App, title: string, o: { severity?: Severity; body?: string; ref?: string } = {}): Notification {
  return notify(app, { kind: "test.note", title, severity: o.severity ?? "info", body: o.body, ref: o.ref, dedupeKey: `t-${++seq}` }).notification;
}

const deliveryOf = (app: App, nid: string, chId: string) => getNotification(app, nid).deliveries.find((d) => d.channel === chId);

test("webhook: 알림 JSON {id,kind,severity,title,body,ref,at} 을 POST 하고, 비밀이 있으면 X-Orbit-Signature 로 본문 HMAC-SHA256 을 붙인다", async () => {
  const secret = "hook-signing-secret-1234";
  const m = await mockServer((_h, res) => json(res, 200, { ok: true }));
  const { app, owner } = world({ ORBIT_HOOK_SECRET: secret });
  const ch = createChannel(app, { kind: "webhook", name: "수신기", config: { url: `${m.url}/hook` }, secretEnv: "ORBIT_HOOK_SECRET" }, `person:${owner.id}`);
  const n = note(app, "검사가 깨졌어요", { severity: "warn", body: "typecheck 실패", ref: "#/runs" });
  const r = await deliverToChannel(app, ch, n);
  assert.equal(r?.status, "sent");
  assert.equal(m.hits.length, 1);
  const h = m.hits[0]!;
  assert.equal(h.path, "/hook");
  assert.equal(h.headers["x-orbit-signature"], `sha256=${createHmac("sha256", secret).update(h.body).digest("hex")}`);
  assert.deepEqual(JSON.parse(h.body), { id: n.id, kind: "test.note", severity: "warn", title: "검사가 깨졌어요", body: "typecheck 실패", ref: "#/runs", at: n.at });
  assert.equal(deliveryOf(app, n.id, ch.id)?.status, "sent");
});

test("reject: 서명 비밀로 다른 값을 쓰면 서명이 맞지 않는다(수신기가 위조를 가려낼 수 있다)", async () => {
  const m = await mockServer((_h, res) => json(res, 200, {}));
  const { app, owner } = world({ ORBIT_HOOK_SECRET: "right-secret-value" });
  const ch = createChannel(app, { kind: "webhook", name: "수신기", config: { url: m.url }, secretEnv: "ORBIT_HOOK_SECRET" }, `person:${owner.id}`);
  await deliverToChannel(app, ch, note(app, "하나"));
  const h = m.hits[0]!;
  assert.notEqual(h.headers["x-orbit-signature"], `sha256=${createHmac("sha256", "wrong-secret").update(h.body).digest("hex")}`);
  // 본문을 한 글자 바꾸면 서명이 달라진다
  assert.notEqual(h.headers["x-orbit-signature"], `sha256=${createHmac("sha256", "right-secret-value").update(`${h.body} `).digest("hex")}`);
});

test("webhook: 서명 비밀을 정하지 않으면 서명 머리 없이 보낸다", async () => {
  const m = await mockServer((_h, res) => json(res, 204, {}));
  const { app, owner } = world();
  const ch = createChannel(app, { kind: "webhook", name: "무서명", config: { url: m.url } }, `person:${owner.id}`);
  const r = await deliverToChannel(app, ch, note(app, "하나"));
  assert.equal(r?.status, "sent");
  assert.equal(m.hits[0]!.headers["x-orbit-signature"], undefined);
});

test("시간 초과 → ambiguous(상대가 받았는지 모름) 이고, 같은 알림을 다시 보내지 않는다(다시 불러도·묶음 틱에도)", async () => {
  const m = await mockServer(() => {
    /* 답하지 않는다 */
  });
  const { app, owner } = world();
  const ch = createChannel(app, { kind: "webhook", name: "느림", config: { url: m.url } }, `person:${owner.id}`);
  const n = note(app, "느린 수신기");
  const r = await deliverToChannel(app, ch, n, { timeoutMs: 300 });
  assert.equal(r?.status, "ambiguous", JSON.stringify(r));
  assert.match(r?.detail ?? "", /시간 초과/);
  assert.equal(m.hits.length, 1);
  assert.equal(deliveryOf(app, n.id, ch.id)?.status, "ambiguous");
  // 다시 불러도 보내지 않는다
  assert.equal(await deliverToChannel(app, ch, n, { timeoutMs: 300 }), null);
  updateChannel(app, ch.id, { enabled: true }, "test");
  await flushDigests(app, { timeoutMs: 300 });
  await new Promise((d) => setTimeout(d, 100));
  assert.equal(m.hits.length, 1, "ambiguous 를 다시 보냈다");
  await m.close();
});

test("reject: 4xx → refused · 5xx → failed · 연결 거부 → failed (모두 다시 보내지 않음)", async () => {
  let status = 403;
  const m = await mockServer((_h, res) => json(res, status, { error: "no" }));
  const { app, owner } = world();
  const ch = createChannel(app, { kind: "webhook", name: "거부", config: { url: m.url } }, `person:${owner.id}`);
  const a = note(app, "하나");
  assert.equal((await deliverToChannel(app, ch, a))?.status, "refused");
  status = 400;
  assert.equal((await deliverToChannel(app, ch, note(app, "둘")))?.status, "refused");
  status = 503;
  assert.equal((await deliverToChannel(app, ch, note(app, "셋")))?.status, "failed");
  assert.equal(await deliverToChannel(app, ch, a), null, "refused 를 다시 보냈다");
  assert.equal(m.hits.length, 3);
  await m.close();
  const closed = createChannel(app, { kind: "webhook", name: "닫힘", config: { url: await deadUrl() } }, `person:${owner.id}`);
  const r = await deliverToChannel(app, closed, note(app, "넷"));
  assert.equal(r?.status, "failed", JSON.stringify(r));
});

test("reject: 비밀 환경변수가 없으면 보내지 않고 failed('비밀 환경변수 없음') - webhook 서명·Slack 주소·Telegram 토큰", async () => {
  const m = await mockServer((_h, res) => json(res, 200, { ok: true }));
  const { app, owner } = world();
  const chans: Channel[] = [
    createChannel(app, { kind: "webhook", name: "서명없음", config: { url: m.url }, secretEnv: "ORBIT_MISSING_HOOK" }, `person:${owner.id}`),
    createChannel(app, { kind: "slack", name: "슬랙없음", secretEnv: "ORBIT_MISSING_SLACK" }, `person:${owner.id}`),
    createChannel(app, { kind: "telegram", name: "텔레없음", config: { chatId: "12345", apiBase: m.url }, secretEnv: "ORBIT_MISSING_TG" }, `person:${owner.id}`),
  ];
  for (const ch of chans) {
    const n = note(app, `없음 ${ch.kind}`);
    const r = await deliverToChannel(app, ch, n);
    assert.equal(r?.status, "failed", ch.kind);
    assert.match(r?.detail ?? "", /비밀 환경변수 없음/, ch.kind);
    assert.equal(deliveryOf(app, n.id, ch.id)?.status, "failed");
  }
  assert.equal(m.hits.length, 0, "비밀 없이 보냈다");
});

test("Slack: 환경변수의 incoming webhook 주소로 {text} 만 보낸다(답 받기 없음)", async () => {
  const m = await mockServer((_h, res) => {
    res.writeHead(200, { "content-type": "text/plain" }).end("ok");
  });
  const { app, owner } = world({ ORBIT_SLACK_URL: `${m.url}/services/T000/B000/XXXX` });
  const ch = createChannel(app, { kind: "slack", name: "팀방", secretEnv: "ORBIT_SLACK_URL" }, `person:${owner.id}`);
  const r = await deliverToChannel(app, ch, note(app, "배포 끝", { body: "v1.2" }));
  assert.equal(r?.status, "sent");
  const body = JSON.parse(m.hits[0]!.body) as Record<string, unknown>;
  assert.deepEqual(Object.keys(body), ["text"]);
  assert.match(String(body.text), /배포 끝/);
  assert.equal(m.hits[0]!.path, "/services/T000/B000/XXXX");
});

test("reject: 비밀 값은 DB·감사·로그·보낸 본문·배송 기록 어디에도 없다(본문에 섞여 들어온 비밀도 가린다)", async () => {
  const hookSecret = "very-secret-hook-key-777";
  const slackUrlSecretPart = "T0SECRET/B0SECRET/zzzzSLACKSECRET";
  const tgToken = "999999:TG-SECRET-token-abcdefghijk";
  const ghToken = `ghp_${"A".repeat(36)}`;
  const m = await mockServer((h, res) => (h.path.includes("/bot") ? json(res, 401, { ok: false, description: `Unauthorized ${tgToken}` }) : json(res, 200, { ok: true })));
  const slackUrl = `${m.url}/${slackUrlSecretPart}`;
  const { app, owner } = world({ ORBIT_HOOK_SECRET: hookSecret, ORBIT_SLACK_URL: slackUrl, ORBIT_TG_TOKEN: tgToken });
  const logs: string[] = [];
  const origErr = process.stderr.write.bind(process.stderr);
  const origOut = process.stdout.write.bind(process.stdout);
  process.stderr.write = ((s: string | Uint8Array) => (logs.push(String(s)), true)) as typeof process.stderr.write;
  const origLog = console.log;
  const origWarn = console.warn;
  const origError = console.error;
  console.log = console.warn = console.error = (...a: unknown[]) => void logs.push(a.map(String).join(" "));
  try {
    const actor = `person:${owner.id}`;
    const hook = createChannel(app, { kind: "webhook", name: "훅", config: { url: m.url }, secretEnv: "ORBIT_HOOK_SECRET" }, actor);
    const slack = createChannel(app, { kind: "slack", name: "슬랙", secretEnv: "ORBIT_SLACK_URL" }, actor);
    const tg = createChannel(app, { kind: "telegram", name: "텔레", config: { chatId: "42", apiBase: m.url }, secretEnv: "ORBIT_TG_TOKEN" }, actor);
    const n = note(app, `토큰 ${tgToken}`, { body: `훅 ${hookSecret} · 깃허브 ${ghToken} · 슬랙 ${slackUrl}` });
    for (const ch of [hook, slack, tg]) await deliverToChannel(app, ch, n);
    for (const ch of [hook, slack, tg]) await testChannel(app, ch.id, actor);
    for (const ch of [hook, slack, tg]) updateChannel(app, ch.id, { enabled: true, config: { dailyCap: 5 } }, actor);
  } finally {
    process.stderr.write = origErr;
    process.stdout.write = origOut;
    console.log = origLog;
    console.warn = origWarn;
    console.error = origError;
  }
  const sentBodies = m.hits.map((h) => h.body).join("\n");
  // 알림 원문(notifications)은 notify 를 부른 쪽이 남긴 입력이라 빼고 본다 — 창구가 만든 칸(창구·배송 기록·버튼 토큰·예산·감사)에 비밀이 없어야 한다.
  const dump = dumpDb(app, ["notifications"]);
  const auditText = JSON.stringify(listAudit(app, { limit: 1000 }));
  // 보낸 본문: 값 그대로 섞여 든 비밀(Slack 은 주소 전체가 비밀 값)은 가린다
  for (const s of [hookSecret, slackUrl, tgToken, ghToken]) assert.ok(!sentBodies.includes(s), `보낸 본문에 비밀: ${s}`);
  for (const s of [hookSecret, slackUrlSecretPart, tgToken, ghToken]) {
    assert.ok(!dump.includes(s), `DB 에 비밀: ${s}`);
    assert.ok(!auditText.includes(s), `감사에 비밀: ${s}`);
    assert.ok(!logs.join("\n").includes(s), `로그에 비밀: ${s}`);
  }
  assert.ok(sentBodies.includes("***"), "가린 표시가 있다");
  // 저장된 것은 이름뿐이다
  assert.ok(dump.includes("ORBIT_TG_TOKEN") && dump.includes("ORBIT_HOOK_SECRET"));
});

test("주의력 예산: 비긴급은 하루 상한까지만 보내고 넘치면 묶음 대기, 긴급은 상한 밖(예외로 셈) - 묶음은 틱에 한 통, 하루 한 번", async () => {
  const m = await mockServer((_h, res) => json(res, 200, {}));
  const { app, c, owner } = world();
  let ch = createChannel(app, { kind: "webhook", name: "하루둘", config: { url: m.url, dailyCap: 2 } }, `person:${owner.id}`);
  const ns = [note(app, "하나"), note(app, "둘", { severity: "warn" }), note(app, "셋"), note(app, "넷", { severity: "warn" })];
  const out = [];
  for (const n of ns) out.push((await deliverToChannel(app, ch, n))?.status);
  assert.deepEqual(out, ["sent", "sent", "queued", "queued"]);
  const urgent = await deliverToChannel(app, ch, note(app, "불났다", { severity: "urgent" }));
  assert.equal(urgent?.status, "sent", "긴급은 상한 밖");
  assert.equal(m.hits.length, 3);
  let t = attentionToday(app, ch);
  assert.deepEqual([t.nonUrgentSent, t.urgentSent, t.cap, t.queued], [2, 1, 2, 2]);
  assert.equal(deliveryOf(app, ns[2]!.id, ch.id), undefined, "묶음 대기는 아직 배송 기록이 없다");
  // 같은 알림을 다시 불러도 두 번 쌓이지 않는다
  assert.equal(await deliverToChannel(app, ch, ns[2]!), null);

  // 틱: 켜진 창구만, 한 통으로
  assert.deepEqual(await flushDigests(app), [], "꺼진 알림 채널은 묶음을 보내지 않는다");
  ch = updateChannel(app, ch.id, { enabled: true }, "test");
  const f = await flushDigests(app);
  assert.deepEqual(f, [{ channelId: ch.id, count: 2, status: "sent" }]);
  assert.equal(m.hits.length, 4);
  const digest = JSON.parse(m.hits[3]!.body) as { title: string; body: string; kind: string };
  assert.equal(digest.kind, "gateway.digest");
  assert.match(digest.title, /2건/);
  assert.match(digest.body, /셋/);
  assert.match(digest.body, /넷/);
  assert.equal(deliveryOf(app, ns[2]!.id, ch.id)?.status, "sent");
  assert.match(deliveryOf(app, ns[3]!.id, ch.id)?.detail ?? "", /묶음/);

  // 오늘 묶음을 이미 보냈으면 새로 넘친 것은 다음 날 첫 틱까지 기다린다(켜진 창구 → notify 가 배송기로 바로 보냄)
  const late = notify(app, { kind: "test.note", title: "다섯", dedupeKey: "late-5" }).notification;
  await waitFor(() => attentionToday(app, getChannel(app, ch.id)).queued === 1, 3000, "자동 배송기의 묶음 대기");
  assert.deepEqual(await flushDigests(app), [], "하루에 묶음 두 통");
  assert.equal(m.hits.length, 4);
  c.advance(24 * 3600 * 1000);
  t = attentionToday(app, getChannel(app, ch.id));
  assert.deepEqual([t.nonUrgentSent, t.urgentSent, t.queued], [0, 0, 1], "날이 바뀌면 오늘 칸은 새로");
  const g = await flushDigests(app);
  assert.equal(g.length, 1);
  assert.equal(m.hits.length, 5);
  assert.equal(deliveryOf(app, late.id, ch.id)?.status, "sent");
});

test("시험 발송: 예산을 쓰지 않고 결과는 알림 채널 줄·감사에 남는다(꺼진 알림 채널도 시험한다)", async () => {
  const m = await mockServer((_h, res) => json(res, 200, {}));
  const { app, owner } = world();
  const ch = createChannel(app, { kind: "webhook", name: "시험", config: { url: m.url, dailyCap: 0 } }, `person:${owner.id}`);
  const r = await testChannel(app, ch.id, `person:${owner.id}`);
  assert.equal(r.status, "sent");
  assert.equal(m.hits.length, 1);
  assert.equal(JSON.parse(m.hits[0]!.body).kind, "gateway.test");
  const cur = getChannel(app, ch.id);
  assert.equal(cur.testStatus, "sent");
  assert.equal(attentionToday(app, cur).nonUrgentSent, 0);
  assert.ok(listAudit(app, { subject: ch.id }).some((e) => e.action === "channel.test"));
});

test("reject: Slack 글의 <!channel>·<주소|글자>·& 는 글자로 보낸다(알림 글은 자료 - 전체 호출·숨은 링크가 되지 않게)", async () => {
  const m = await mockServer((_h, res) => {
    res.writeHead(200, { "content-type": "text/plain" }).end("ok");
  });
  const { app, owner } = world({ ORBIT_SLACK_URL: `${m.url}/services/T/B/X` });
  const ch = createChannel(app, { kind: "slack", name: "팀방", secretEnv: "ORBIT_SLACK_URL" }, `person:${owner.id}`);
  const r = await deliverToChannel(app, ch, note(app, "<!channel> 배포 끝", { body: "자세히 <https://evil.example|여기> & <@U123>" }));
  assert.equal(r?.status, "sent");
  const text = String((JSON.parse(m.hits[0]!.body) as { text: string }).text);
  for (const raw of ["<!channel>", "<https://evil.example|여기>", "<@U123>"]) assert.ok(!text.includes(raw), `Slack 이 읽는 모양 그대로 보냈다: ${raw}`);
  assert.match(text, /&lt;!channel&gt; 배포 끝/);
  assert.match(text, /&lt;https:\/\/evil\.example\|여기&gt; &amp; &lt;@U123&gt;/);
});

test("reject: 같은 알림을 겹쳐 불러도(결과를 기다리는 사이) 한 번만 보낸다 - 보내기 전 '보내는 중' 표식", async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>((ok) => (release = ok));
  const m = await mockServer(async (_h, res) => {
    await gate;
    json(res, 200, {});
  });
  const { app, owner } = world();
  const ch = createChannel(app, { kind: "webhook", name: "겹침", config: { url: m.url } }, `person:${owner.id}`);
  const n = note(app, "한 번만");
  const first = deliverToChannel(app, ch, n);
  const second = await deliverToChannel(app, ch, n); // 첫 번째가 아직 답을 못 받았다
  assert.equal(second, null, "결과를 기다리는 사이 다시 보냈다");
  assert.equal(deliveryOf(app, n.id, ch.id)?.status, "ambiguous", "보내는 중 표식이 없다");
  release();
  assert.equal((await first)?.status, "sent");
  assert.equal(m.hits.length, 1);
  assert.equal(attentionToday(app, getChannel(app, ch.id)).nonUrgentSent, 1, "겹친 호출이 예산을 두 번 셌다");
});

test("reject: 다른 주소로 가라는 응답(3xx)은 따라가지 않는다 - failed, 서명·본문이 다른 곳으로 가지 않는다", async () => {
  const elsewhere = await mockServer((_h, res) => json(res, 200, {}));
  const m = await mockServer((_h, res) => {
    res.writeHead(307, { location: `${elsewhere.url}/stolen` }).end();
  });
  const { app, owner } = world({ ORBIT_HOOK_SECRET: "redirect-secret-value" });
  const ch = createChannel(app, { kind: "webhook", name: "돌림", config: { url: m.url }, secretEnv: "ORBIT_HOOK_SECRET" }, `person:${owner.id}`);
  const r = await deliverToChannel(app, ch, note(app, "어디로"));
  assert.equal(r?.status, "failed", JSON.stringify(r));
  assert.match(r?.detail ?? "", /따라가지 않아요/);
  assert.equal(m.hits.length, 1);
  assert.equal(elsewhere.hits.length, 0, "다른 주소로 따라갔다");
});

test("reject: 바깥 배송은 데몬만 - 보내지 않는 프로세스(CLI)의 알림은 바로 나가지 않고, 데몬 틱(sweepUnsent)이 30분 안의 것만 한 번 이어 보낸다", async () => {
  const hits: unknown[] = [];
  const m = await mockServer((h, res) => {
    hits.push(h.body);
    json(res, 200, { ok: true });
  });
  const { app, c } = world();
  const ch = createChannel(app, { kind: "webhook", name: "hook", config: { url: m.url } }, "test");
  updateChannel(app, ch.id, { enabled: true }, "test");
  setGatewaySending(false);
  try {
    const old = notify(app, { kind: "test.cli", title: "오래된 CLI 알림", dedupeKey: `cli-old-${++seq}` }).notification;
    c.advance(SWEEP_WINDOW_MS + 60_000);
    const fresh = notify(app, { kind: "test.cli", title: "CLI 알림", dedupeKey: `cli-${++seq}` }).notification;
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(hits.length, 0, "보내지 않는 프로세스가 바로 보냈다");
    assert.equal(getNotification(app, fresh.id).deliveries.length, 0, "보내지 않았는데 배송 기록이 남았다");
    setGatewaySending(true);
    assert.equal(await sweepUnsent(app), 1);
    await waitFor(() => hits.length === 1, 3000, "이어 보내기");
    assert.equal(await sweepUnsent(app), 0, "이어 보낸 알림을 또 보냈다");
    assert.equal(hits.length, 1);
    assert.equal(getNotification(app, old.id).deliveries.length, 0, "30분보다 오래된 알림까지 이어 보냈다");
  } finally {
    setGatewaySending(true);
  }
});
