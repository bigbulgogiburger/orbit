// orbit channel 시험 — main([...], io) 를 같은 프로세스에서 부른다(임시 ORBIT_HOME, 디스크 DB).
// 확인: 더하기(기본 꺼짐)·목록·켜기·허용 사용자 매핑·시험 발송·지우기. 막혀야 하는 것: 비밀 값을 이름 칸에, 모르는 종류, 없는 사람.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { main } from "../../src/cli/main.ts";
import { openApp } from "../../src/daemon/daemon.ts";
import { addPerson } from "../../src/org/projects.ts";
import { tmp } from "../runner/helpers.ts";
import { cleanup } from "../web/helpers.ts";
import { closeMocks, json, mockServer } from "./helpers.ts";

after(async () => {
  await closeMocks();
  await cleanup();
});

type Run = { code: number; out: string; err: string };
async function orbit(home: string, env: Record<string, string>, ...args: string[]): Promise<Run> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(args, { out: (s) => out.push(s), err: (s) => err.push(s), cwd: home, env: { ...process.env, ...env, ORBIT_HOME: home } });
  return { code, out: out.join(""), err: err.join("") };
}

test("orbit channel: add(꺼짐) → list → enable → test → allow/disallow → remove", async () => {
  const m = await mockServer((_h, res) => json(res, 200, {}));
  const home = tmp("orbit-gw-cli-");
  const app = openApp(home, {});
  const owner = addPerson(app, { name: "주인" }, "test");
  app.db.close();
  const env = { ORBIT_HOOK_SECRET: "cli-hook-secret-value" };

  const add = await orbit(home, env, "channel", "add", "수신기", "--kind", "webhook", "--url", m.url, "--secret-env", "ORBIT_HOOK_SECRET", "--cap", "3", "--json");
  assert.equal(add.code, 0, add.err);
  const ch = (JSON.parse(add.out) as { channel: { id: string; enabled: boolean; config: { dailyCap: number } } }).channel;
  assert.equal(ch.enabled, false);
  assert.equal(ch.config.dailyCap, 3);

  const list = await orbit(home, env, "channel", "list");
  assert.equal(list.code, 0, list.err);
  assert.match(list.out, /수신기/);
  assert.match(list.out, /꺼짐/);
  assert.match(list.out, /오늘 0\/3/);
  assert.match(list.out, /ORBIT_HOOK_SECRET\(있음\)/);
  assert.ok(!list.out.includes("cli-hook-secret-value"));

  assert.equal((await orbit(home, env, "channel", "enable", ch.id)).code, 0);
  assert.match((await orbit(home, env, "channel", "list")).out, /켜짐/);
  const t = await orbit(home, env, "channel", "test", ch.id);
  assert.equal(t.code, 0, t.err);
  assert.equal(m.hits.length, 1);

  const tg = await orbit(home, env, "channel", "add", "텔레", "--kind", "telegram", "--chat", "42", "--secret-env", "ORBIT_TG_TOKEN", "--json");
  assert.equal(tg.code, 0, tg.err);
  const tgId = (JSON.parse(tg.out) as { channel: { id: string } }).channel.id;
  const allow = await orbit(home, env, "channel", "allow", tgId, "--telegram-user", "777", "--person", owner.id);
  assert.equal(allow.code, 0, allow.err);
  assert.match(allow.out, /허용 사용자 1명/);
  // 비밀이 환경에 없으면 시험 발송은 실패(종료 1)이고 아무 데도 보내지 않는다
  const noSecret = await orbit(home, env, "channel", "test", tgId);
  assert.equal(noSecret.code, 1);
  assert.match(noSecret.out, /비밀 환경변수 없음/);
  assert.match((await orbit(home, env, "channel", "disallow", tgId, "--telegram-user", "777")).out, /허용 사용자 0명/);
  assert.equal((await orbit(home, env, "channel", "remove", tgId)).code, 0);
  assert.doesNotMatch((await orbit(home, env, "channel", "list")).out, /텔레/);
});

test("reject: orbit channel — 비밀 값을 이름 칸에(2)·모르는 종류(64)·없는 사람 매핑(2)·모르는 하위 명령(64)", async () => {
  const home = tmp("orbit-gw-cli-");
  const env = {};
  const secretValue = await orbit(home, env, "channel", "add", "t", "--kind", "telegram", "--chat", "1", "--secret-env", "123456:ABCdef");
  assert.equal(secretValue.code, 2, secretValue.err);
  assert.ok(!secretValue.err.includes("123456:ABCdef"), "거절 글에 비밀 값을 되풀이했다");
  assert.equal((await orbit(home, env, "channel", "add", "t", "--kind", "pigeon")).code, 64);
  const tg = await orbit(home, env, "channel", "add", "t", "--kind", "telegram", "--chat", "1", "--secret-env", "ORBIT_TG", "--json");
  assert.equal(tg.code, 0, tg.err);
  const id = (JSON.parse(tg.out) as { channel: { id: string } }).channel.id;
  assert.equal((await orbit(home, env, "channel", "allow", id, "--telegram-user", "1", "--person", "psn-nobody-00000000")).code, 2);
  assert.equal((await orbit(home, env, "channel", "fly")).code, 64);
});

test("reject: orbit channel — 이 PC 밖 평문 http 주소는 --allow-plain-http 없이 더하지 못하고(2), plain-http --off 면 목록에 '막힘', --on 이면 '허용됨' · --on/--off 없으면 64", async () => {
  const m = await mockServer((_h, res) => json(res, 200, {}));
  const outside = `${m.url.replace("://127.0.0.1:", "://[::ffff:127.0.0.1]:")}/hook`;
  const home = tmp("orbit-gw-cli-plain-");
  const no = await orbit(home, {}, "channel", "add", "수신기", "--kind", "webhook", "--url", outside);
  assert.equal(no.code, 2, no.out + no.err);
  assert.match(no.err, /평문 http/);
  const add = await orbit(home, {}, "channel", "add", "수신기", "--kind", "webhook", "--url", outside, "--allow-plain-http", "--json");
  assert.equal(add.code, 0, add.err);
  const id = (JSON.parse(add.out) as { channel: { id: string } }).channel.id;
  assert.match((await orbit(home, {}, "channel", "list")).out, /평문 http\(허용됨/);
  const off = await orbit(home, {}, "channel", "plain-http", id, "--off");
  assert.equal(off.code, 0, off.err);
  assert.match((await orbit(home, {}, "channel", "list")).out, /평문 http 막힘/);
  assert.equal((await orbit(home, {}, "channel", "plain-http", id)).code, 64);
  assert.equal((await orbit(home, {}, "channel", "plain-http", id, "--on", "--off")).code, 64);
  const on = await orbit(home, {}, "channel", "plain-http", id, "--on");
  assert.equal(on.code, 0, on.err);
  assert.match(on.out, /허용/);
});
