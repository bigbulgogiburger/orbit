// ORB-196 두뇌 찾기(GET /api/brains/detect) — 만들기 전에 이 PC 의 Claude Code·Codex CLI 와 로그인 상태만 읽는다.
// 막혀야 하는 것: 구독 토큰·모델 키가 감지 자식에 가는 것, 응답에 경로·계정 정보가 섞이는 것, 저장(두뇌 행·감사)이 남는 것, 여러 번 불러 자식이 불어나는 것.
// 가짜 CLI 는 받은 환경의 비밀 이름을 trace 에 적는다(값은 가짜).
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync } from "node:fs";
import { delimiter, join } from "node:path";
import test, { after } from "node:test";
import { detectBrains } from "../../src/brains/detect.ts";
import { all, openDb } from "../../src/core/db.ts";
import { bootstrap } from "../../src/daemon/daemon.ts";
import { addPerson } from "../../src/org/projects.ts";
import { modelFixture } from "../brains/orb195-helpers.ts";
import { cleanupDirs, tmpDir } from "../brains/helpers.ts";
import { makeApp } from "../helpers/app.ts";
import { withoutPath } from "../helpers/env.ts";
import { childEnv } from "../../src/runner/secrets.ts";
import { cleanup, client, login, serve } from "./helpers.ts";

const opened: { close: () => void }[] = [];
after(async () => {
  await cleanup();
  for (const d of opened.splice(0)) try { d.close(); } catch { /* 닫힘 */ }
  cleanupDirs();
});

const SECRETS = { CLAUDE_CODE_OAUTH_TOKEN: "orb196-fake-oauth-0000", ANTHROPIC_API_KEY: "orb196-fake-anthropic-0000", OPENAI_API_KEY: "orb196-fake-openai-0000", CODEX_API_KEY: "orb196-fake-codex-0000" };

/** PATH 에 놓을 이름(claude·codex)으로 가짜 CLI 를 복사한다. */
function onPath(kind: "claude-code" | "codex", login: "in" | "out") {
  const f = modelFixture(kind, login);
  const dir = tmpDir("orbit-196-path-");
  const name = kind === "codex" ? "codex" : "claude";
  copyFileSync(f.cli, join(dir, process.platform === "win32" ? `${name}.cmd` : name));
  return { dir, traces: f.traces };
}

/** 이 PC 에 깔린 진짜 CLI 가 끼지 않게 PATH 를 가짜 폴더 + 시스템 폴더로만 둔다. */
function appWith(dirs: string[]) {
  const sys = process.platform === "win32" ? join(process.env.SystemRoot ?? "C:\\Windows", "System32") : "/usr/bin" + delimiter + "/bin";
  const home = tmpDir("orbit-196-home-");
  mkdirSync(home, { recursive: true });
  const db = openDb(":memory:");
  opened.push(db);
  // Windows 는 환경변수 이름의 대소문자를 가리지 않는다 - PowerShell 에서 띄운 시험은 이름이 'Path' 라, 그대로 두면 아래 PATH 와 둘 다 남고
  // 제품은 먼저 나온 'Path'(이 PC 의 진짜 PATH)를 읽어 진짜 CLI 를 찾는다. withoutPath 가 이름이 PATH 인 것을 대소문자 상관없이 지운다.
  const app = makeApp({ home, db, env: { ...withoutPath(childEnv(process.env)), ...SECRETS, PATH: [...dirs, sys].join(delimiter) } });
  bootstrap(app);
  return app;
}

test("ORB-196-detect: 찾음·로그인 상태만 돌려주고, 감지 자식에는 구독 토큰·모델 키가 가지 않으며, 저장·감사가 남지 않는다", async () => {
  const claude = onPath("claude-code", "in");
  const codex = onPath("codex", "out");
  const app = appWith([claude.dir, codex.dir]);
  const owner = addPerson(app, { name: "주인" }, "test");
  const ws = await serve(app);
  const o = client(ws, await login(app, ws, owner.id));
  const brainsBefore = all(app.db, "SELECT name FROM brains").length;
  const auditBefore = all(app.db, "SELECT id FROM audit").length;
  const r = await o.get("/api/brains/detect");
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json, { brains: [
    { kind: "claude-code", found: true, login: { status: "logged-in", authMethod: "claude.ai" } },
    { kind: "codex", found: true, login: { status: "logged-out", authMethod: null } },
  ] });
  for (const leak of [claude.dir, codex.dir, "private-person@example.invalid", "private-fixture-org", ...Object.values(SECRETS)]) assert.ok(!r.text.includes(leak), `응답에 ${leak}`);
  const calls = [...claude.traces(), ...codex.traces()];
  assert.ok(calls.length >= 2, "두 CLI 의 로그인 상태를 읽었다");
  for (const c of calls) {
    assert.deepEqual(c.keys, [], `감지 자식 환경에 비밀 이름이 갔다: ${c.args.join(" ")}`);
    assert.ok(c.args.includes("status"), `로그인 상태 확인 말고 다른 명령을 띄웠다: ${c.args.join(" ")}`);
  }
  assert.equal(all(app.db, "SELECT name FROM brains").length, brainsBefore, "감지가 모델을 저장했다");
  assert.equal(all(app.db, "SELECT id FROM audit").length, auditBefore, "감지가 감사 기록을 남겼다");
});

test("ORB-196-detect: PATH 에 없으면 found:false·login:null - 로그인 확인 자식을 띄우지 않는다", async () => {
  const app = appWith([]);
  const owner = addPerson(app, { name: "주인" }, "test");
  const ws = await serve(app);
  const o = client(ws, await login(app, ws, owner.id));
  const r = await o.get("/api/brains/detect");
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json, { brains: [{ kind: "claude-code", found: false, login: null }, { kind: "codex", found: false, login: null }] });
});

test("ORB-196-detect: 진행 중인 감지는 하나로 합친다 - 동시에 불러도 같은 Promise, 끝나면 새로 돈다", async () => {
  const claude = onPath("claude-code", "in");
  const app = appWith([claude.dir]);
  const p1 = detectBrains(app);
  const p2 = detectBrains(app);
  assert.equal(p1, p2, "동시 호출이 자식을 따로 띄웠다");
  await p1;
  const first = claude.traces().length;
  assert.equal(first, 1, "동시 두 번에 로그인 확인은 한 번");
  const p3 = detectBrains(app);
  assert.notEqual(p3, p1, "끝난 감지를 계속 돌려주면 다시 찾기가 안 된다");
  await p3;
  assert.equal(claude.traces().length, 2);
});
