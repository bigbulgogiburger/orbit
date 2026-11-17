// Telegram Bot API·Slack incoming webhook 문서 대조로 고친 것 시험(6단 #41 — docs/research/gateway-api-check-2026-10-15.md).
//  · Telegram: 미리보기 끄기는 link_preview_options(옛 disable_web_page_preview 는 문서에서 빠짐), text 1-4096·answerCallbackQuery text 0-200 을
//    대리 문자 쌍을 쪼개지 않고 자름, 429 는 parameters.retry_after 가 짧으면 한 번만 기다렸다 다시(처리 안 된 요청이라 중복 아님) — 길면 failed,
//    그룹이 supergroup 으로 옮겨지면(parameters.migrate_to_chat_id) 새 id 를 알려 줌, getUpdates 429 는 받기 고리가 retry_after 만큼 쉼.
//  · Slack: text 는 4,000자 권장 — 바꾼(&amp; 등) 글 기준으로 자름, 429 + Retry-After 짧으면 한 번 다시·길면 failed, 오류 이름(channel_not_found 등)을 이유에.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { deliverToChannel } from "../../src/gateway/deliver.ts";
import { clipUnits } from "../../src/gateway/http.ts";
import { SLACK_MAX_TEXT, slackText } from "../../src/gateway/slack.ts";
import { createChannel, updateChannel } from "../../src/gateway/store.ts";
import { pollTelegramOnce } from "../../src/gateway/telegram.ts";
import { notify } from "../../src/notify/notify.ts";
import { cleanup, clock, memApp } from "../web/helpers.ts";
import { type Hit, closeMocks, json, mockServer } from "./helpers.ts";

after(async () => {
  await closeMocks();
  await cleanup();
});

const TOKEN = "123456:DOCS-check-bot-token-abcdefg";
let seq = 0;
const isLone = (s: string): boolean => /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(s);

function world(env: Record<string, string> = {}) {
  const app = memApp({ now: clock(new Date("2026-10-15T09:00:00.000Z")).now });
  app.env = { ORBIT_TG_TOKEN: TOKEN, ...env };
  return app;
}
const note = (app: ReturnType<typeof memApp>, title: string, body = "") => notify(app, { kind: "test.note", title, body, dedupeKey: `ac-${++seq}` }).notification;

/** 모의 Bot API — sendMessage 응답을 차례대로 정한다(다 쓰면 마지막 것을 되풀이). */
async function tgSeq(replies: { status: number; body: unknown }[]) {
  const sent: Record<string, unknown>[] = [];
  let i = 0;
  const m = await mockServer((h: Hit, res) => {
    if (!h.path.endsWith("/sendMessage")) return json(res, 404, { ok: false, error_code: 404, description: "Not Found" });
    sent.push(JSON.parse(h.body) as Record<string, unknown>);
    const r = replies[Math.min(i++, replies.length - 1)]!;
    return json(res, r.status, r.body);
  });
  return Object.assign(m, { sent });
}

test("Telegram sendMessage: 미리보기 끄기는 link_preview_options.is_disabled(옛 disable_web_page_preview 아님), 긴 글은 4000(UTF-16) 안에서 대리 문자 쌍을 쪼개지 않고 자른다", async () => {
  const tg = await tgSeq([{ status: 200, body: { ok: true, result: { message_id: 1 } } }]);
  const app = world();
  const ch = createChannel(app, { kind: "telegram", name: "t", config: { chatId: "42", apiBase: tg.url }, secretEnv: "ORBIT_TG_TOKEN" }, "test");
  // "[알림] 제목" + 줄바꿈(8) + 3991 글자 뒤 이모지(2 단위)가 4000 자리에 걸치게 — 그냥 slice 면 짝 없는 대리 문자가 남아 Telegram 이 깨진 UTF-8 로 거절한다.
  const r = await deliverToChannel(app, ch, note(app, "제목", `${"가".repeat(3991)}😀😀😀😀`));
  assert.equal(r?.status, "sent", JSON.stringify(r));
  const p = tg.sent[0]!;
  assert.deepEqual(p.link_preview_options, { is_disabled: true });
  assert.equal("disable_web_page_preview" in p, false, "문서에서 빠진 옛 칸을 보냈다");
  const text = String(p.text);
  assert.ok(text.length <= 4000 && text.length > 3900, `길이 ${text.length}`);
  assert.equal(isLone(text), false, "대리 문자 쌍을 쪼갰다");
  assert.equal(clipUnits("ab😀", 3), "ab…", "자르는 자리의 이모지를 반쪽만 남겼다");
});

test("reject: Telegram 429 - retry_after 가 짧으면 한 번만 기다렸다 다시 보내 sent, 길면 기다리지 않고 failed(몇 초인지 이유에) - 처리 안 된 요청이라 다시 보내도 중복이 아니다", async () => {
  const short = await tgSeq([
    { status: 429, body: { ok: false, error_code: 429, description: "Too Many Requests: retry after 1", parameters: { retry_after: 1 } } },
    { status: 200, body: { ok: true, result: { message_id: 2 } } },
  ]);
  const app = world();
  const ch = createChannel(app, { kind: "telegram", name: "짧게", config: { chatId: "42", apiBase: short.url }, secretEnv: "ORBIT_TG_TOKEN" }, "test");
  const t0 = Date.now();
  const r = await deliverToChannel(app, ch, note(app, "하나"));
  assert.equal(r?.status, "sent", JSON.stringify(r));
  assert.equal(short.sent.length, 2, "429 뒤 한 번 다시 보내지 않았다");
  assert.ok(Date.now() - t0 >= 900, "retry_after 만큼 기다리지 않고 바로 다시 보냈다");
  const long = await tgSeq([{ status: 429, body: { ok: false, error_code: 429, description: "Too Many Requests: retry after 30", parameters: { retry_after: 30 } } }]);
  const ch2 = createChannel(app, { kind: "telegram", name: "길게", config: { chatId: "42", apiBase: long.url }, secretEnv: "ORBIT_TG_TOKEN" }, "test");
  const r2 = await deliverToChannel(app, ch2, note(app, "둘"));
  assert.equal(r2?.status, "failed", JSON.stringify(r2));
  assert.match(r2?.detail ?? "", /429/);
  assert.match(r2?.detail ?? "", /30초/);
  assert.equal(long.sent.length, 1, "오래 기다리라는데 다시 보냈다");
});

test("Telegram 400 + parameters.migrate_to_chat_id → 거부(refused)이고 이유에 새 대화방 id 를 알려 준다(설정은 자동으로 바꾸지 않는다)", async () => {
  const tg = await tgSeq([{ status: 400, body: { ok: false, error_code: 400, description: "Bad Request: group chat was upgraded to a supergroup chat", parameters: { migrate_to_chat_id: -1001234567890 } } }]);
  const app = world();
  const ch = createChannel(app, { kind: "telegram", name: "옮겨진 그룹", config: { chatId: "-4242", apiBase: tg.url }, secretEnv: "ORBIT_TG_TOKEN" }, "test");
  const r = await deliverToChannel(app, ch, note(app, "하나"));
  assert.equal(r?.status, "refused");
  assert.match(r?.detail ?? "", /-1001234567890/);
});

test("reject: Telegram getUpdates 429 - 받기 결과에 retry_after 를 돌려줘 고리가 그만큼 쉰다(바로 다시 두드리지 않는다)", async () => {
  const m = await mockServer((h, res) => {
    if (h.path.endsWith("/getUpdates")) return json(res, 429, { ok: false, error_code: 429, description: "Too Many Requests: retry after 7", parameters: { retry_after: 7 } });
    return json(res, 404, { ok: false });
  });
  const app = world();
  let ch = createChannel(app, { kind: "telegram", name: "받기", config: { chatId: "42", apiBase: m.url }, secretEnv: "ORBIT_TG_TOKEN" }, "test");
  ch = updateChannel(app, ch.id, { enabled: true }, "test");
  const r = await pollTelegramOnce(app, ch.id, { timeoutSec: 0 });
  assert.equal(r.ok, false);
  assert.equal(r.ok === false ? r.retryAfterSec : undefined, 7);
});

test("Slack: text 는 4,000자 권장 - &·<·> 를 바꾼 뒤 길이로 자르고 바꾼 글(&amp;)·대리 문자 쌍을 쪼개지 않는다", async () => {
  const s = slackText(`${"&".repeat(3000)}<>😀`);
  assert.ok(s.length <= SLACK_MAX_TEXT, `길이 ${s.length}`);
  assert.doesNotMatch(s.replace(/&amp;|&lt;|&gt;/g, ""), /&/, "바꾼 글을 중간에서 잘랐다");
  assert.equal(isLone(slackText(`${"가".repeat(3998)}😀😀`)), false);
  assert.equal(slackText("짧은 <글> & 끝"), "짧은 &lt;글&gt; &amp; 끝");
  const m = await mockServer((_h, res) => {
    res.writeHead(200, { "content-type": "text/plain" }).end("ok");
  });
  const app = world({ ORBIT_SLACK_URL: `${m.url}/services/T0/B0/x` });
  const ch = createChannel(app, { kind: "slack", name: "팀", secretEnv: "ORBIT_SLACK_URL" }, "test");
  assert.equal((await deliverToChannel(app, ch, note(app, "긴 글", "&".repeat(3000))))?.status, "sent");
  assert.ok(String((JSON.parse(m.hits[0]!.body) as { text: string }).text).length <= SLACK_MAX_TEXT);
});

test("reject: Slack 429 + Retry-After - 짧으면 한 번 다시 보내 sent, 길면 failed(다시 안 보냄) · 오류 이름(channel_not_found)은 이유에", async () => {
  let n = 0;
  const m = await mockServer((h, res) => {
    n++;
    const reply = (status: number, body: string, extra: Record<string, string> = {}): void => void res.writeHead(status, { "content-type": "text/plain", ...extra }).end(body);
    if (h.path.endsWith("/short") && n === 1) return reply(429, "rate_limited", { "retry-after": "1" });
    if (h.path.endsWith("/long")) return reply(429, "rate_limited", { "retry-after": "120" });
    if (h.path.endsWith("/gone")) return reply(404, "channel_not_found");
    return reply(200, "ok");
  });
  const app = world({ ORBIT_S1: `${m.url}/short`, ORBIT_S2: `${m.url}/long`, ORBIT_S3: `${m.url}/gone` });
  const s1 = createChannel(app, { kind: "slack", name: "s1", secretEnv: "ORBIT_S1" }, "test");
  assert.equal((await deliverToChannel(app, s1, note(app, "a")))?.status, "sent");
  assert.equal(m.hits.length, 2, "429 뒤 한 번 다시 보내지 않았다");
  const s2 = createChannel(app, { kind: "slack", name: "s2", secretEnv: "ORBIT_S2" }, "test");
  const r2 = await deliverToChannel(app, s2, note(app, "b"));
  assert.equal(r2?.status, "failed");
  assert.match(r2?.detail ?? "", /120초/);
  assert.equal(m.hits.length, 3, "오래 기다리라는데 다시 보냈다");
  const s3 = createChannel(app, { kind: "slack", name: "s3", secretEnv: "ORBIT_S3" }, "test");
  const r3 = await deliverToChannel(app, s3, note(app, "c"));
  assert.equal(r3?.status, "refused");
  assert.match(r3?.detail ?? "", /channel_not_found/);
});
