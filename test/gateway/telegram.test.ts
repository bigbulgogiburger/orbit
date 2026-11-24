// Telegram 창구 시험 — 모의 Bot API(로컬 HTTP, 포트 0)로 보내고 받는다.
// 메신저로는 알림과 "보류"만(D-027): 승인 카드 알림에는 "보류" 버튼 하나뿐이고, 누르면 신원 미확인 보류로 **접수만** 된다(적용 아님).
// 막혀야 하는 것(UAT 8·22): 위조한 승인·거절 콜백, 허용 목록 밖 사용자, 같은 버튼 두 번째 탭, 새 버전 카드의 옛 버튼, 기한 지난 버튼,
// 메시지 글을 명령으로 읽기, git 결정 카드에 버튼 붙이기.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { type Approval, type ApprovalOption, getApproval, issueApproval, registerApprovalKind } from "../../src/approvals/approvals.ts";
import { listAudit } from "../../src/core/audit.ts";
import { one } from "../../src/core/db.ts";
import { type Channel, createChannel, getChannel, setPollState, updateChannel } from "../../src/gateway/store.ts";
import { pollTelegramOnce, startTelegramPoll } from "../../src/gateway/telegram.ts";
import { notify } from "../../src/notify/notify.ts";
import { addPerson } from "../../src/org/projects.ts";
import { cleanup, clock, memApp } from "../web/helpers.ts";
import { deliverToChannel } from "../../src/gateway/deliver.ts";
import { type TgMock, closeMocks, dumpDb, json, mockServer, telegramMock, waitFor } from "./helpers.ts";

after(async () => {
  await closeMocks();
  await cleanup();
});

registerApprovalKind("gw-test", { label: "알림 채널 시험 카드", apply: () => "적용됨" });

const TOKEN = "123456:TEST-bot-token-abcdefghijklmn";
let seq = 0;

async function world(o: { enabled?: boolean; onAnswer?: (body: Record<string, unknown>) => void; onUpdates?: () => void } = {}) {
  const tg = await telegramMock(TOKEN, { onAnswer: o.onAnswer, onUpdates: o.onUpdates });
  const c = clock(new Date("2026-10-14T09:00:00.000Z"));
  const app = memApp({ now: c.now });
  app.env = { ORBIT_TG_TOKEN: TOKEN };
  const owner = addPerson(app, { name: "주인" }, "test");
  const viewer = addPerson(app, { name: "구경꾼", role: "viewer" }, "test");
  let ch = createChannel(
    app,
    {
      kind: "telegram",
      name: "내 텔레그램",
      config: { chatId: "-100123", apiBase: tg.url },
      secretEnv: "ORBIT_TG_TOKEN",
      allowList: [
        { telegramUserId: "777", personId: owner.id },
        { telegramUserId: 778, personId: viewer.id },
      ],
    },
    `person:${owner.id}`,
  );
  if (o.enabled !== false) ch = updateChannel(app, ch.id, { enabled: true }, `person:${owner.id}`);
  return { app, c, tg, owner, viewer, ch };
}

type W = Awaited<ReturnType<typeof world>>;

function card(w: W, o: { subject?: string; body?: string; ttlSec?: number; options?: ApprovalOption[] } = {}): Approval {
  // 이 파일의 시험은 알림을 직접 남겨(sendCard) 배송을 본다 — 새 카드 알림(approval.new)은 끈다. 자동 알림은 아래 통합 시험이 본다.
  return issueApproval(w.app, { kind: "gw-test", subjectKey: o.subject ?? `s-${++seq}`, projectId: null, title: "예산을 올릴까요?", body: o.body ?? "한도 10 → 20", ttlSec: o.ttlSec, options: o.options, createdBy: "test", quiet: true });
}

/** 카드 알림을 notify 로 남기면 켜진 창구로 간다 — 보낸 메시지의 보류 버튼 콜백 데이터를 돌려준다. */
async function sendCard(w: W, a: Approval): Promise<string> {
  const before = w.tg.sent.length;
  notify(w.app, { kind: "approval.open", severity: "warn", title: a.title, body: a.body, ref: `#/approvals/${a.id}`, dedupeKey: `apr-open-${a.id}` });
  await waitFor(() => w.tg.sent.length > before, 5000, "sendMessage");
  const msg = w.tg.sent[w.tg.sent.length - 1]!;
  const kb = (msg.reply_markup as { inline_keyboard: { text: string; callback_data?: string; url?: string }[][] }).inline_keyboard;
  return kb[0]![0]!.callback_data!;
}

let upd = 1000;
async function tap(w: W, from: number, data: string): Promise<{ text: string }> {
  const before = w.tg.answers.length;
  w.tg.updates.push({ update_id: ++upd, callback_query: { id: `cq-${upd}`, from: { id: from, is_bot: false, first_name: "x" }, data, message: { message_id: 1, chat: { id: -100123 } } } });
  const r = await pollTelegramOnce(w.app, w.ch.id, { timeoutSec: 0 });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(w.tg.answers.length, before + 1, "버튼 답 표시(answerCallbackQuery)를 안 했다");
  return { text: String(w.tg.answers[w.tg.answers.length - 1]!.text) };
}

const refusals = (w: W, why: string) => listAudit(w.app, { subject: w.ch.id, limit: 1000 }).filter((e) => e.action === "gateway.callback.refused" && (e.detail as { why: string }).why === why).length;

test("승인 카드 알림: 버튼은 '보류' 하나뿐(승인·거절·URL 버튼 없음), 본문은 '승인·거절은 Orbit 웹에서'", async () => {
  const w = await world();
  const a = card(w);
  const data = await sendCard(w, a);
  const msg = w.tg.sent[0]!;
  assert.equal(msg.chat_id, "-100123");
  assert.deepEqual(msg.reply_markup, { inline_keyboard: [[{ text: "보류", callback_data: data }]] });
  assert.match(data, /^h:[0-9a-f]{32}$/);
  assert.ok(Buffer.byteLength(data) <= 64);
  assert.match(String(msg.text), /승인·거절은 Orbit 웹에서/);
  // 버튼 토큰은 그 카드 버전에 묶여 서버 표에만 있다(보류만)
  const row = one<Record<string, unknown>>(w.app.db, "SELECT * FROM channel_nonces WHERE nonce = ?", data.slice(2));
  assert.equal(row?.approval_id, a.id);
  assert.equal(Number(row?.card_version), a.version);
  assert.equal(row?.answer, "hold");
});

test("보류 버튼 → 신원 미확인 보류로 접수만(적용 아님) - 답한 사람은 허용 목록에 매핑된 사람, 본 화면 해시는 쓰지 않는다", async () => {
  const w = await world();
  const a = card(w);
  const data = await sendCard(w, a);
  const r = await tap(w, 777, data);
  assert.match(r.text, /보류로 접수됨/);
  const got = getApproval(w.app, a.id);
  assert.equal(got.status, "answered", "접수만 - 적용되면 안 된다");
  assert.equal(got.answer, "hold");
  assert.equal(got.channel, "messenger");
  assert.equal(got.identityVerified, false);
  assert.equal(got.answeredBy, w.owner.id);
  assert.equal(got.appliedAt, null);
  // offset 은 처리한 다음 번호로 저장되고 다음 받기에 쓰인다
  assert.equal(getChannel(w.app, w.ch.id).pollOffset, upd + 1);
  await pollTelegramOnce(w.app, w.ch.id, { timeoutSec: 0 });
  assert.equal(w.tg.offsets[w.tg.offsets.length - 1], upd + 1);
});

test("reject: 승인·거절을 뜻하는 위조 콜백은 거절하고 감사에 남긴다(UAT 8) - 카드는 열린 그대로", async () => {
  const w = await world();
  const a = card(w);
  const data = await sendCard(w, a);
  const nonce = data.slice(2);
  for (const forged of [`a:${nonce}`, `approve:${a.id}`, `y:${nonce}`, "reject", `r:${nonce}`, `승인:${a.id}`]) {
    const r = await tap(w, 777, forged);
    assert.match(r.text, /보류만/, forged);
  }
  assert.equal(getApproval(w.app, a.id).status, "open");
  assert.equal(refusals(w, "forged"), 6);
  // 모르는 모양도 거절(접수 없음)
  await tap(w, 777, `h:${"z".repeat(32)}`);
  assert.equal(refusals(w, "unknown-data"), 1);
  assert.equal(getApproval(w.app, a.id).status, "open");
});

test("reject: 허용 목록 밖 사용자의 버튼은 받지 않는다 - 토큰도 쓰지 않아 허용된 사람은 그 뒤에 누를 수 있다", async () => {
  const w = await world();
  const a = card(w);
  const data = await sendCard(w, a);
  const r = await tap(w, 999, data);
  assert.match(r.text, /허용되지 않은 사용자/);
  assert.equal(getApproval(w.app, a.id).status, "open");
  assert.equal(refusals(w, "not-allowed"), 1);
  // 허용 목록은 콜백 때마다 다시 읽는다 — 목록에서 빼면 다음 탭부터 막힌다
  updateChannel(w.app, w.ch.id, { allowList: [] }, "test");
  assert.match((await tap(w, 777, data)).text, /허용되지 않은 사용자/);
  updateChannel(w.app, w.ch.id, { allowList: [{ telegramUserId: "777", personId: w.owner.id }] }, "test");
  assert.match((await tap(w, 777, data)).text, /보류로 접수됨/);
});

test("reject: 같은 버튼 두 번째 탭은 거절 - 첫 탭이 실패해도(결정 권한 없음) 토큰은 쓴 것으로 남는다", async () => {
  const w = await world();
  const a = card(w);
  const data = await sendCard(w, a);
  const first = await tap(w, 778, data); // viewer 에 매핑 — 결정 권한이 없다
  assert.match(first.text, /접수하지 못했어요/);
  assert.equal(getApproval(w.app, a.id).status, "open");
  const second = await tap(w, 777, data);
  assert.match(second.text, /이미 쓴 버튼/);
  assert.equal(getApproval(w.app, a.id).status, "open", "쓴 토큰으로 접수됐다");
  // 정상 두 번 탭
  const b = card(w);
  const d2 = await sendCard(w, b);
  assert.match((await tap(w, 777, d2)).text, /보류로 접수됨/);
  assert.match((await tap(w, 777, d2)).text, /이미 쓴 버튼/);
});

test("reject: 카드가 새 버전이 되면 옛 버튼은 거절되고 새 버전을 보류하지 않는다 - 새 버튼만 그 버전에 먹는다", async () => {
  const w = await world();
  const v1 = card(w, { subject: "same", body: "한도 10 → 20" });
  const d1 = await sendCard(w, v1);
  const v2 = card(w, { subject: "same", body: "한도 10 → 30" });
  assert.equal(v2.version, 2);
  assert.equal(getApproval(w.app, v1.id).status, "superseded");
  const d2 = await sendCard(w, v2);
  assert.match((await tap(w, 777, d1)).text, /새 버전/);
  assert.equal(getApproval(w.app, v2.id).status, "open", "옛 버튼이 새 버전을 보류했다");
  assert.match((await tap(w, 777, d2)).text, /보류로 접수됨/);
  assert.equal(getApproval(w.app, v2.id).answer, "hold");
});

test("reject: 기한 지난 버튼은 거절 - 버튼 기한은 카드 기한과 24시간 중 이른 쪽", async () => {
  const w = await world();
  const a = card(w);
  const data = await sendCard(w, a);
  w.c.advance(24 * 3600 * 1000 + 1000);
  assert.match((await tap(w, 777, data)).text, /기한이 지난 버튼/);
  assert.equal(getApproval(w.app, a.id).status, "open");
  const short = card(w, { ttlSec: 3600 });
  const ds = await sendCard(w, short);
  const row = one<{ expires_at: string }>(w.app.db, "SELECT expires_at FROM channel_nonces WHERE nonce = ?", ds.slice(2));
  assert.equal(row?.expires_at, short.expiresAt);
});

test("reject: 메시지 글은 명령으로 읽지 않는다 - '/approve' 를 보내도 아무 일 없고 offset 만 넘어간다", async () => {
  const w = await world();
  const a = card(w);
  await sendCard(w, a);
  w.tg.updates.push({ update_id: ++upd, message: { message_id: 9, from: { id: 777 }, chat: { id: -100123 }, text: `/approve ${a.id}` } });
  const r = await pollTelegramOnce(w.app, w.ch.id, { timeoutSec: 0 });
  assert.deepEqual(r, { ok: true, handled: 0 });
  assert.equal(getApproval(w.app, a.id).status, "open");
  assert.equal(getChannel(w.app, w.ch.id).pollOffset, upd + 1);
  assert.equal(w.tg.answers.length, 0);
});

test("git 결정 카드·보통 알림에는 버튼이 없다 - 결정 카드는 'Orbit 웹에서 답하세요' 만", async () => {
  const w = await world();
  notify(w.app, { kind: "card.open", severity: "warn", title: "결정 카드가 나왔어요", ref: "#/projects/prj-abc/repos/0123abcd", dedupeKey: "git-card-1" });
  await waitFor(() => w.tg.sent.length === 1);
  assert.equal(w.tg.sent[0]!.reply_markup, undefined);
  assert.match(String(w.tg.sent[0]!.text), /Orbit 웹에서 답하세요/);
  // 이미 답이 접수된(열리지 않은) 승인 카드도 버튼 없이
  const a = card(w);
  const d = await sendCard(w, a);
  await tap(w, 777, d);
  notify(w.app, { kind: "approval.again", severity: "info", title: "다시 알림", ref: `#/approvals/${a.id}`, dedupeKey: "again-1" });
  await waitFor(() => w.tg.sent.length === 3);
  assert.equal(w.tg.sent[2]!.reply_markup, undefined);
});

test("데몬 서비스 telegram-poll: 켜진 알림 채널만 받기 고리를 돌리고, 버튼을 처리하고, 끄면 멈춘다", async () => {
  const w = await world();
  const a = card(w);
  const data = await sendCard(w, a);
  const ids = (): string[] => [getChannel(w.app, w.ch.id)].filter((c) => c.enabled).map((c) => c.id);
  const stop = startTelegramPoll(w.app, { timeoutSec: 0, syncMs: 50, enabledIds: ids });
  try {
    w.tg.updates.push({ update_id: ++upd, callback_query: { id: "svc-1", from: { id: 777 }, data } });
    await waitFor(() => w.tg.answers.length === 1, 8000, "서비스의 버튼 처리");
    assert.equal(getApproval(w.app, a.id).status, "answered");
    updateChannel(w.app, w.ch.id, { enabled: false }, "test");
    await new Promise((d) => setTimeout(d, 1500));
    const n = w.tg.offsets.length;
    await new Promise((d) => setTimeout(d, 1500));
    assert.equal(w.tg.offsets.length, n, "꺼진 알림 채널을 계속 받는다");
  } finally {
    await stop();
  }
});

test("reject: 꺼진 알림 채널은 받기를 하지 않는다(연결 없음)", async () => {
  const w = await world({ enabled: false });
  const r = await pollTelegramOnce(w.app, w.ch.id, { timeoutSec: 0 });
  assert.deepEqual(r, { ok: true, handled: 0 });
  assert.equal(w.tg.hits.length, 0);
  const ch: Channel = getChannel(w.app, w.ch.id);
  assert.equal(ch.enabled, false);
});

test("reject: '보류'가 선택지에 없는 카드에는 버튼을 붙이지 않는다 - 눌러도 접수되지 않을 버튼으로 토큰을 쓰게 하지 않는다", async () => {
  const w = await world();
  const a = card(w, {
    options: [
      { answer: "approve", label: "승인", effect: "효과" },
      { answer: "reject", label: "거절", effect: "없음" },
    ],
  });
  notify(w.app, { kind: "approval.open", severity: "warn", title: a.title, ref: `#/approvals/${a.id}`, dedupeKey: `nohold-${a.id}` });
  await waitFor(() => w.tg.sent.length === 1, 5000, "sendMessage");
  assert.equal(w.tg.sent[0]!.reply_markup, undefined, "보류 없는 카드에 보류 버튼");
  assert.match(String(w.tg.sent[0]!.text), /Orbit 웹에서 답하세요/);
  assert.equal(one<{ n: number }>(w.app.db, "SELECT COUNT(*) AS n FROM channel_nonces")?.n, 0, "쓸 수 없는 버튼 토큰을 만들었다");
});

test("reject: 다른 알림 채널의 버튼 토큰은 이 알림 채널에서 받지 않는다 - 원래 알림 채널에서는 그대로 쓸 수 있다", async () => {
  const w = await world();
  const a = card(w);
  const data = await sendCard(w, a);
  const other = updateChannel(
    w.app,
    createChannel(w.app, { kind: "telegram", name: "둘째", config: { chatId: "-100999", apiBase: w.tg.url }, secretEnv: "ORBIT_TG_TOKEN", allowList: [{ telegramUserId: "777", personId: w.owner.id }] }, "test").id,
    { enabled: true },
    "test",
  );
  w.tg.updates.push({ update_id: ++upd, callback_query: { id: `cq-${upd}`, from: { id: 777 }, data } });
  const r = await pollTelegramOnce(w.app, other.id, { timeoutSec: 0 });
  assert.deepEqual(r, { ok: true, handled: 1 });
  assert.match(String(w.tg.answers[w.tg.answers.length - 1]!.text), /모르는 버튼/);
  assert.equal(getApproval(w.app, a.id).status, "open", "다른 알림 채널 토큰으로 접수됐다");
  // 원래 창구는 같은 업데이트를 자기 offset 으로 받아 처리한다 — 토큰은 쓰이지 않았다
  await pollTelegramOnce(w.app, w.ch.id, { timeoutSec: 0 });
  assert.match(String(w.tg.answers[w.tg.answers.length - 1]!.text), /보류로 접수됨/);
  assert.equal(getApproval(w.app, a.id).answer, "hold");
});

test("reject: sendMessage 가 2xx 인데 본문을 못 읽으면 '실패'가 아니라 '모름'(ambiguous) - 사람이 다시 보내 중복이 나지 않게", async () => {
  const m = await mockServer((_h, res) => {
    res.writeHead(200, { "content-type": "text/html" }).end("<html>portal</html>");
  });
  const c = clock(new Date("2026-10-14T09:00:00.000Z"));
  const app = memApp({ now: c.now });
  app.env = { ORBIT_TG_TOKEN: TOKEN };
  const ch = createChannel(app, { kind: "telegram", name: "중간장비", config: { chatId: "42", apiBase: m.url }, secretEnv: "ORBIT_TG_TOKEN" }, "test");
  const n = notify(app, { kind: "test.note", title: "읽을 수 없는 답", dedupeKey: "tg-html" }).notification;
  const r = await deliverToChannel(app, ch, n);
  assert.equal(r?.status, "ambiguous", JSON.stringify(r));
  assert.equal(m.hits.length, 1);
  assert.equal(await deliverToChannel(app, ch, n), null, "모름을 다시 보냈다");
  // ok:false 를 분명히 받으면 실패
  const m2 = await mockServer((_h, res) => json(res, 200, { ok: false, description: "chat not found" }));
  const ch2 = createChannel(app, { kind: "telegram", name: "분명한거절", config: { chatId: "42", apiBase: m2.url }, secretEnv: "ORBIT_TG_TOKEN" }, "test");
  const r2 = await deliverToChannel(app, ch2, n);
  assert.equal(r2?.status, "failed", JSON.stringify(r2));
});

test("reject: 받기를 멈추라는 신호가 오면 묶음의 남은 버튼은 처리하지 않는다(새 고리가 같은 묶음을 겹쳐 처리하지 않게)", async () => {
  const ctl = new AbortController();
  const w = await world({ onAnswer: () => ctl.abort() });
  const a = card(w);
  const b = card(w);
  const da = await sendCard(w, a);
  const db = await sendCard(w, b);
  const first = ++upd;
  w.tg.updates.push({ update_id: first, callback_query: { id: "cq-a", from: { id: 777 }, data: da } });
  w.tg.updates.push({ update_id: ++upd, callback_query: { id: "cq-b", from: { id: 777 }, data: db } });
  await pollTelegramOnce(w.app, w.ch.id, { timeoutSec: 0, signal: ctl.signal });
  assert.equal(getApproval(w.app, a.id).answer, "hold", "첫 버튼은 처리됐어야 한다");
  assert.equal(getApproval(w.app, b.id).status, "open", "멈춘 뒤 남은 버튼을 처리했다");
  assert.equal(getChannel(w.app, w.ch.id).pollOffset, first + 1, "처리하지 않은 업데이트까지 넘어갔다");
  // 다음 받기가 남은 버튼을 처리한다
  await pollTelegramOnce(w.app, w.ch.id, { timeoutSec: 0 });
  assert.equal(getApproval(w.app, b.id).answer, "hold");
});

test("reject: 받기 offset 은 뒤로 가지 않는다(늦게 끝난 옛 고리가 되돌리면 같은 버튼을 다시 처리한다)", async () => {
  const w = await world();
  setPollState(w.app, w.ch.id, { offset: 50, error: null });
  setPollState(w.app, w.ch.id, { offset: 10, error: null });
  assert.equal(getChannel(w.app, w.ch.id).pollOffset, 50);
});

test("토큰을 다른 봇 것으로 바꾸면 받기 offset 은 0 부터 - 옛 봇의 큰 번호가 새 봇의 버튼을 영영 가리지 않는다", async () => {
  const w = await world();
  const a = card(w);
  await tap(w, 777, await sendCard(w, a));
  assert.ok(getChannel(w.app, w.ch.id).pollOffset > 1000);
  const token2 = "654321:OTHER-bot-token-abcdefghijk";
  const tg2 = await telegramMock(token2);
  w.app.env = { ...w.app.env, ORBIT_TG_TOKEN2: token2 };
  updateChannel(w.app, w.ch.id, { secretEnv: "ORBIT_TG_TOKEN2", config: { apiBase: tg2.url } }, "test");
  const b = card(w);
  notify(w.app, { kind: "approval.open", severity: "warn", title: b.title, ref: `#/approvals/${b.id}`, dedupeKey: `bot2-${b.id}` });
  await waitFor(() => tg2.sent.length === 1, 5000, "새 봇 sendMessage");
  const data = (tg2.sent[0]!.reply_markup as { inline_keyboard: { callback_data: string }[][] }).inline_keyboard[0]![0]!.callback_data;
  tg2.updates.push({ update_id: 5, callback_query: { id: "cq-new-bot", from: { id: 777 }, data } });
  const r = await pollTelegramOnce(w.app, w.ch.id, { timeoutSec: 0 });
  assert.deepEqual(r, { ok: true, handled: 1 });
  assert.equal(tg2.offsets[0], 0, "새 봇에 옛 봇의 offset 을 보냈다");
  assert.equal(getApproval(w.app, b.id).answer, "hold");
  assert.equal(getChannel(w.app, w.ch.id).pollOffset, 6);
  // offset 을 봇마다 나누려고 남긴 것은 봇 번호(토큰 ":" 앞, 공개 값)뿐 — 토큰의 비밀 부분은 DB 어디에도 없다
  const dump = dumpDb(w.app);
  for (const t of [TOKEN, token2]) assert.ok(!dump.includes(t.split(":")[1]!), "토큰 비밀 부분이 DB 에");
});

test("통합: 승인 카드를 내면 새 카드 알림(approval.new)이 저절로 알림 채널로 가고 보류 버튼이 붙는다 - 카드 본문은 메신저로 내보내지 않는다", async () => {
  const w = await world();
  const before = w.tg.sent.length;
  const a = issueApproval(w.app, { kind: "gw-test", subjectKey: `auto-${++seq}`, projectId: null, title: "자동 알림 카드", body: "저장소 자료가 섞일 수 있는 본문 SECRET-BODY", createdBy: "test" });
  await waitFor(() => w.tg.sent.length > before, 5000, "새 카드 sendMessage");
  const msg = w.tg.sent[w.tg.sent.length - 1]!;
  const kb = (msg.reply_markup as { inline_keyboard: { text: string; callback_data?: string }[][] }).inline_keyboard;
  assert.equal(kb[0]![0]!.text, "보류");
  assert.match(String(msg.text), /자동 알림 카드/);
  assert.match(String(msg.text), /승인 카드에서 내용을 보고 정해 주세요\./);
  assert.doesNotMatch(String(msg.text), /SECRET-BODY/, "카드 본문이 메신저로 나갔다");
  const r = await tap(w, 777, kb[0]![0]!.callback_data!);
  assert.match(r.text, /보류로 접수됨/);
  assert.equal(getApproval(w.app, a.id).answer, "hold");
});

test("reject: 받기 응답을 기다리는 사이 알림 채널을 끄면 그 응답의 버튼 답은 받지 않는다 - 끄기가 끝난 뒤 접수되지 않는다", async () => {
  let off: (() => void) | null = null;
  const w = await world({ onUpdates: () => off?.() });
  const a = card(w);
  const data = await sendCard(w, a);
  w.tg.updates.push({ update_id: ++upd, callback_query: { id: "cq-off", from: { id: 777 }, data } });
  off = () => {
    off = null;
    updateChannel(w.app, w.ch.id, { enabled: false }, `person:${w.owner.id}`);
  };
  const r = await pollTelegramOnce(w.app, w.ch.id, { timeoutSec: 0 });
  assert.equal(r.ok && r.handled, 0, "끈 알림 채널의 버튼 답을 처리했다");
  assert.equal(getApproval(w.app, a.id).status, "open", "끈 알림 채널로 버튼 답이 접수됐다");
});
