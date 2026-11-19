import assert from "node:assert/strict";
import test, { after } from "node:test";
import { daemonLoginText, daemonStatusText, daemonUpText } from "../../src/cli/daemon.ts";
import { main } from "../../src/cli/main.ts";
import { cleanupAll, tmp } from "../runner/helpers.ts";

after(cleanupAll);

test("데몬 안내는 해요체와 다음 행동을 담고 시간은 PC 시간대로 읽어요", () => {
  const now = new Date(2026, 10, 19, 14, 0);
  const info = { url: "http://127.0.0.1:5432", pid: 123, startedAt: new Date(2026, 10, 19, 12, 26).toISOString() };
  const status = daemonStatusText(info, now);
  assert.match(status, /오늘 12:26부터/); assert.match(status, /orbit open/);
  assert.doesNotMatch(status, /T\d\d:|다\.?$/m);
  assert.match(daemonStatusText({ ...info, startedAt: new Date(2026, 10, 18, 1, 2).toISOString() }, now), /2026.*11.*18.*01:02/);
  assert.match(daemonStatusText({ ...info, startedAt: "invalid" }, now), /시작 시각을 확인하지 못했어요/);
  const link = `${info.url}/login?t=fixture-secret`;
  for (const text of [daemonLoginText(link), daemonUpText(info.url, link, "뒤에서 돌아요", "logs/daemon.log")]) {
    assert.match(text, /브라우저.*붙여 넣으면 로그인돼요/);
    assert.match(text, /한 번만.*10분/); assert.match(text, /orbit down/);
    assert.equal(text.split(link).length - 1, 1);
    assert.doesNotMatch(text, /다\.?$/m);
  }
});

test("꺼진 데몬의 status·open·down은 시작 명령을 안내하고 JSON·종료 코드는 유지해요", async () => {
  const home = tmp();
  for (const [args, want] of [[["status"], 1], [["open", "--print"], 2], [["down"], 0]] as const) {
    let out = ""; let err = "";
    const code = await main(args, { out: (s) => { out += s; }, err: (s) => { err += s; }, cwd: home, env: { ORBIT_HOME: home } });
    assert.equal(code, want); assert.match(out + err, /orbit up/);
    assert.doesNotMatch(out + err, /다\.?$|\/login\?t=/m);
  }
  let out = "";
  const code = await main(["status", "--json"], { out: (s) => { out += s; }, err: () => {}, cwd: home, env: { ORBIT_HOME: home } });
  assert.equal(code, 1); assert.deepEqual(JSON.parse(out), { running: false });
});
